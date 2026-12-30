import { Euler, Quaternion } from "three";
import type { Robot } from "../robot";
import type { Fields } from "./adapters";
import { AmbiguousJoint, seriesKeys } from "./fields";
import {
	type Clip,
	convert,
	inspect,
	mapping,
	matrix,
	type Options,
	recordedRate,
} from "./index";

const properties = [
	"fps",
	"unit",
	"scale",
	"order",
	"up",
	"left",
	"packedOrder",
] as const;
export type Preferences = Partial<Pick<Options, (typeof properties)[number]>>;
export type Folders = Map<string, Preferences>;
export type MotionInput = {
	name: string;
	data: Fields;
	base: Options;
	applied: Options;
	columns: Map<string, number>;
	overrides: Preferences;
	rateSource: string;
	unused: string[];
};

// The file picker exposes relative paths only for directory imports.
export function foldersOf(name: string) {
	const parts = name.split("/").slice(0, -1);
	return parts.length
		? parts.map((_, i) => parts.slice(0, i + 1).join("/"))
		: [""];
}
function defaults(
	name: string,
	data: Fields,
	base: Options,
	folders: Folders,
	overrides: Preferences,
) {
	const rate = recordedRate(data);
	const lafan =
		base.packed &&
		/\.csv$/i.test(name) &&
		(/(^|\/)LAFAN1\//i.test(name) ||
			/(^|\/)(dance1_subject1|fight1_subject2|jumps1_subject1|walk1_subject1)\.csv$/i.test(
				name,
			));
	const folder: Preferences = {};
	for (const key of foldersOf(name)) Object.assign(folder, folders.get(key));
	const applied: Options = {
		...base,
		fps:
			rate?.fps ??
			folder.fps ??
			(data.bones_seed ? 120 : lafan ? 30 : base.fps),
		unit: /^(deg|rad)/i.test(String(data.angle_unit ?? data.units ?? data.unit))
			? base.unit
			: (folder.unit ?? base.unit),
		scale: data.length_unit ? base.scale : (folder.scale ?? base.scale),
		up: data.up_axis ? base.up : (folder.up ?? base.up),
		order:
			data.quat_order || base.order === "rpy" || base.order === "rotvec"
				? base.order
				: (folder.order ?? base.order),
		left:
			data.handedness || data.coordinates
				? base.left
				: (folder.left ?? base.left),
		packedOrder: data.packed_order
			? base.packedOrder
			: (folder.packedOrder ?? base.packedOrder),
		...overrides,
	};
	if (overrides.fps !== undefined) applied.time = "";
	const rateSource =
		overrides.fps !== undefined
			? "File override"
			: applied.time
				? "Timestamps"
				: rate
					? `File · ${rate.key}`
					: folder.fps
						? "Folder"
						: data.bones_seed
							? "BONES-SEED"
							: lafan
								? "LAFAN1"
								: "Default";
	return { applied, rateSource };
}
export function sourceOptions(
	name: string,
	data: Fields,
	robot: Robot,
	folders: Folders,
) {
	return defaults(name, data, inspect(data, robot), folders, {}).applied;
}
// Native MuJoCo qpos stores each ball rotation as wxyz. The editor uses
// three adjacent ZYX channels so all rotation tools can operate on it.
function mjcfPositions(data: Fields, robot: Robot): Fields {
	if (robot.format !== "mjcf" || !Array.isArray(data.qpos) || !data.qpos.length)
		return data;
	const offsets: number[] = [];
	for (const j of robot.joints)
		if (j.eulerAxis === "z") offsets.push(j.index - 7 + offsets.length);
	if (!offsets.length) return data;
	const width = robot.joints.length + offsets.length;
	const prefix = data.qpos[0]?.length - width;
	if (prefix !== 0 && prefix !== 7) return data;
	const q = new Quaternion(),
		e = new Euler();
	const qpos = data.qpos.map((row) => {
		if (
			!Array.isArray(row) ||
			row.length !== width + prefix ||
			!row.every(Number.isFinite)
		)
			throw Error("Invalid MJCF qpos");
		const out: number[] = [];
		let start = 0;
		for (const offset of offsets) {
			const k = prefix + offset;
			out.push(...row.slice(start, k));
			q.set(row[k + 1], row[k + 2], row[k + 3], row[k]);
			if (!q.lengthSq()) throw Error("Zero MJCF ball quaternion");
			e.setFromQuaternion(q.normalize(), "ZYX");
			out.push(e.z, e.y, e.x);
			start = k + 4;
		}
		return out.concat(row.slice(start));
	});
	return { ...data, qpos };
}

// PHC / H2O / ASAP robot exports occasionally store only 3D axis-angle poses
// (root + per-joint angle*axis) without a separate 1D dof array.
function poseAaPositions(data: Fields, robot: Robot): Fields {
	if (
		!robot.joints.length ||
		!robot.joints.every((j) => j.axis) ||
		data.pose_aa === undefined ||
		seriesKeys.joint.some((k) => Array.isArray(data[k]) && data[k].length)
	)
		return data;
	const rows = matrix(data.pose_aa);
	if (!rows.length) return data;
	const cols = rows[0].length;
	const jointCount = robot.joints.length;
	const hasRoot = cols === (jointCount + 1) * 3;
	if (!hasRoot && cols !== jointCount * 3) return data;
	const baseOffset = hasRoot ? 3 : 0;
	const dofPos = rows.map((r) =>
		robot.joints.map((j, k) => {
			const off = baseOffset + k * 3;
			return r[off] * j.axis.x + r[off + 1] * j.axis.y + r[off + 2] * j.axis.z;
		}),
	);
	const hasRot = seriesKeys.rot.some(
		(k) => Array.isArray(data[k]) && data[k].length,
	);
	const derived = Array.isArray(data.__derived)
		? [...(data.__derived as string[])]
		: [];
	derived.push("dof_pos");
	const next: Fields = { ...data, dof_pos: dofPos, __derived: derived };
	if (hasRoot && !hasRot) {
		next.root_rot_aa = rows.map((r) => r.slice(0, 3));
		derived.push("root_rot_aa");
	}
	return next;
}

export function prepare(
	name: string,
	data: Fields,
	robot: Robot,
	folders: Folders,
	manual?: { options: Options; map: number[] },
	configuredOrder?: string[],
) {
	data = poseAaPositions(mjcfPositions(data, robot), robot);
	// A leading timestamp/frame index is common in headerless qpos tables.
	// Require an exact layout and a plausible quaternion before dropping a column.
	const raw = data.motion;
	if (
		Array.isArray(raw) &&
		raw.length >= 2 &&
		!data.__ampFrames &&
		!data.time &&
		!data.joint_names &&
		Array.isArray(raw[0]) &&
		raw[0].length === robot.joints.length + 8 &&
		raw.every(
			(r, i) =>
				Array.isArray(r) &&
				r.length === raw[0].length &&
				Number.isFinite(r[0]) &&
				(!i || r[0] > raw[i - 1][0]),
		)
	) {
		const motion = raw.map((r) => r.slice(1));
		if (
			[0, 3].some((k) =>
				motion.every(
					(r) =>
						Math.abs(Math.hypot(r[k], r[k + 1], r[k + 2], r[k + 3]) - 1) < 0.02,
				),
			)
		) {
			const index =
				Number.isInteger(raw[0][0]) &&
				raw.every((r, i) => r[0] === raw[0][0] + i);
			data = {
				...data,
				motion,
				__derived: index ? ["motion"] : ["motion", "time"],
				...(index ? {} : { time: raw.map((r) => r[0]) }),
			};
		}
	}
	const base = inspect(data, robot);
	const overrides: Preferences = {};
	if (manual) {
		const { options } = manual;
		const detected = defaults(name, data, base, folders, {}).applied;
		for (const key of properties)
			if (options[key] !== detected[key] && !(key === "fps" && options.time))
				Object.assign(overrides, { [key]: options[key] });
		const { joint, pos, rot, obj, objRot, time, packed } = options;
		Object.assign(base, { joint, pos, rot, obj, objRot, time, packed });
	}
	const config = defaults(name, data, base, folders, overrides);
	const detected = mapping(data, robot, config.applied, configuredOrder);
	if (!manual && detected.duplicate !== undefined)
		throw new AmbiguousJoint(detected.duplicate);
	const map = manual?.map ?? detected.map;
	const unused = detected.labels.filter((_, i) => !map.includes(i));
	const columns = new Map(
		robot.joints.map((joint, i) => [joint.joint, map[i]]),
	);
	const input: MotionInput = {
		name,
		data,
		base,
		overrides,
		columns,
		unused,
		...config,
	};
	return { input, clip: convert(name, data, robot, config.applied, map) };
}
export function sourceMap(input: MotionInput, robot: Robot) {
	return robot.joints.map((j) => input.columns.get(j.joint) ?? -1);
}

type History = {
	original: Clip;
	clip: Clip;
	past: Clip[];
	future: Clip[];
	input?: MotionInput;
};
export function reconfigure<T extends History>(
	take: T,
	robot: Robot,
	folders: Folders,
	overrides = take.input?.overrides,
): T {
	const source = take.input;
	if (!source || !overrides) return take;
	const { name, data, base } = source;
	const input = {
		...source,
		overrides,
		...defaults(name, data, base, folders, overrides),
	};
	const next = input.applied;
	if (!Number.isFinite(next.fps) || next.fps <= 0 || next.fps > 10000)
		throw Error("Invalid FPS");
	const previous = source.applied;
	const spatial = properties.some(
		(k) => k !== "fps" && previous[k] !== next[k],
	);
	const timing = next.fps !== previous.fps || next.time !== previous.time;
	if (!spatial && !timing) return { ...take, input };
	const old = take.original;
	// FPS changes need only a new clock. Preserve row references across undo/redo.
	const original =
		spatial || next.time
			? convert(old.name, data, robot, next, sourceMap(source, robot))
			: {
					...old,
					fps: next.fps,
					times: old.rows.map((_, i) => i / next.fps),
					source: old.source
						.split(" · ")
						.filter((s) => s !== previous.time)
						.join(" · "),
				};
	const cache = new Map([[old, original]]);
	function revise(clip: Clip): Clip {
		const known = cache.get(clip);
		if (known) return known;
		// Keep absolute edits in viewer units, including all four quaternion components.
		const rows = !spatial
			? clip.rows
			: clip.rows.map((row, i) => {
					const before = old.rows[i],
						after = original.rows[i];
					if (row === before) return after;
					const result = row.map((v, k) => (v === before[k] ? after[k] : v));
					for (const start of [3, ...clip.tracks.map((t) => t.index + 3)]) {
						const q = row.slice(start, start + 4);
						if (q.some((v, k) => v !== before[start + k]))
							result.splice(start, 4, ...q);
					}
					return result;
				});
		const updated = {
			...clip,
			rows,
			fps: original.fps,
			times: original.times,
			source: original.source,
		};
		cache.set(clip, updated);
		return updated;
	}
	return {
		...take,
		input,
		original,
		clip: revise(take.clip),
		past: take.past.map(revise),
		future: take.future.map(revise),
	};
}
