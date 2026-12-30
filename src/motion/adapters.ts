import { InvalidSeries, isMotionSeries, seriesKeys } from "./fields";
import { maxMotionBytes, numpy } from "./numpy";
import { decodeTorchZip } from "./pickle";

export type Fields = Record<string, unknown>;
const rootKeys = ["root_x", "root_y", "root_z"],
	rotKeys = ["root_qx", "root_qy", "root_qz", "root_qw"];
export const rootHeader = [...rootKeys, ...rotKeys];
const jointPrefix = "__zsp_joint__";
const timeHeaders = [
	"time",
	"timestamp",
	"time_s",
	"timestamp_s",
	"time_ms",
	"timestamp_ms",
];
const vec = (prefix: string, axes = "xyz") =>
	[...axes].map((ch) => prefix + ch);
const positionPrefixes = [
	"pos_",
	"root_pos_",
	"root_position_",
	"base_pos_",
	"base_",
	"pelvis_",
	"root_translation_",
];
const quatPrefixes = [
	"q",
	"base_q",
	"base_quat_",
	"base_rot_",
	"root_quat_",
	"root_rot_",
	"root_orientation_",
	"pelvis_q",
];
const rpyHeaders = ["roll", "pitch", "yaw"];

const rateHeaders = ["fps", "FPS", "frame_rate", "dt", "frame_time"];
const reserved = new Set([
	...timeHeaders,
	...rateHeaders,
	...rootHeader,
	...positionPrefixes.flatMap((p) => vec(p)),
	...quatPrefixes.flatMap((p) => vec(p, "xyzw")),
	...rpyHeaders,
	...rpyHeaders.map((s) => `root_${s}`),
	"frame",
	"Frame",
	"frame_id",
	"frame_index",
	"pos_x",
	"pos_y",
	"pos_z",
	"qx",
	"qy",
	"qz",
	"qw",
]);

// Preserve ordinary CSV names. Escape collisions and delimiters reversibly.
export function csvJointHeader(name: string) {
	return reserved.has(name) ||
		name.startsWith(jointPrefix) ||
		/^object.*_q?[xyzw]$/.test(name) ||
		/[",\r\n]/.test(name) ||
		name.trim() !== name
		? jointPrefix + encodeURIComponent(name)
		: name;
}

function isNumericRow(v: unknown): v is number[] {
	return (
		Array.isArray(v) &&
		v.length > 0 &&
		v.every((x) => typeof x === "number" && Number.isFinite(x))
	);
}

function isUnitNorm4(rows: number[][], start: number) {
	if (!rows.length || rows[0].length < start + 4) return false;
	const step = Math.max(1, Math.floor(rows.length / 20));
	let ok = 0,
		total = 0;
	for (let i = 0; i < rows.length; i += step) {
		const r = rows[i];
		const n = Math.hypot(r[start], r[start + 1], r[start + 2], r[start + 3]);
		if (Math.abs(n - 1) < 0.08) ok++;
		total++;
	}
	return total > 0 && ok / total >= 0.9;
}

// Terrain names can also describe a motion (e.g. jump_height.npy).
// Prefer a matching floating base + joint matrix over a filename hint.
export function isHeightfield(path: string, data: Fields, joints: number) {
	if (!/(?:^|\/)[^/]*(?:height|terrain|elevation)[^/]*\.npy$/i.test(path))
		return false;
	const rows = data.motion;
	if (!Array.isArray(rows) || !Array.isArray(rows[0])) return true;
	const offset = rows[0].length - joints - 7;
	if (offset !== 0 && offset !== 1) return true;
	return !isUnitNorm4(rows, offset) && !isUnitNorm4(rows, offset + 3);
}

export function objectQuatFirst(d: Fields, fallback: boolean) {
	const layout = d.object_packed_order;
	if (layout == null) return fallback;
	if (!["pos-quat", "quat-pos"].includes(String(layout)))
		throw Error("Invalid object pose layout");
	return String(layout) === "quat-pos";
}

function unpackPose7(d: Fields) {
	for (const key of ["object_pose", "obj_pose", "object_qpos", "obj_qpos"]) {
		const raw = d[key];
		if (
			!Array.isArray(raw) ||
			!raw.length ||
			!isNumericRow(raw[0]) ||
			raw[0].length % 7 !== 0
		)
			continue;
		const rows = raw as number[][];
		const count = rows[0].length / 7;
		if (!rows.every((row) => isNumericRow(row) && row.length === count * 7))
			throw Error("Invalid packed object pose");
		const quatFirst = objectQuatFirst(
			d,
			isUnitNorm4(rows, 0) && !isUnitNorm4(rows, 3),
		);
		for (let j = 0; j < count; j++) {
			const off = j * 7;
			const pOff = quatFirst ? off + 4 : off;
			const qOff = quatFirst ? off : off + 3;
			const prefix = `object${j}`;
			d[`${prefix}_pos`] ??= rows.map((r) => r.slice(pOff, pOff + 3));
			const qKey = `${prefix}_quat`;
			if (!d[qKey]) {
				d[qKey] = rows.map((r) => r.slice(qOff, qOff + 4));
				// Inference from an object's packed layout applies to that track alone.
				if (quatFirst && !d.quat_order && !d.object_quat_order)
					d[`${qKey}_order`] ??= "wxyz";
			}
		}
	}
}

export type MotionEntry = { label?: string; fields: Fields; error?: string };

function record(v: unknown): v is Fields {
	return !!v && typeof v === "object" && !Array.isArray(v);
}

function containsSeries(value: Fields) {
	return Object.entries(value).some(
		([key, v]) =>
			Array.isArray(v) &&
			v.length &&
			(Array.isArray(v[0]) ||
				/^(frames|joint_pos|dof_pos|poses|motion|qpos|root_pos)$/i.test(key)),
	);
}

function splitByPoints(d: Fields): MotionEntry[] | undefined {
	const raw = d.split_points;
	if (!Array.isArray(raw) || raw.length < 3 || raw.length > 201)
		return undefined;
	const points = raw.map((v) =>
		Array.isArray(v) && v.length === 1 ? Number(v[0]) : Number(v),
	);
	if (
		points[0] !== 0 ||
		points.some((p, i) => !Number.isInteger(p) || (i > 0 && p <= points[i - 1]))
	)
		return undefined;
	const total = points[points.length - 1];
	const hasMatchingSeries = Object.entries(d).some(
		([k, v]) =>
			k !== "split_points" &&
			isMotionSeries(k) &&
			Array.isArray(v) &&
			v.length === total,
	);
	if (!hasMatchingSeries) return undefined;
	const skip = new Set([
		"split_points",
		"joint_names",
		"dof_names",
		"jointNames",
		"object_names",
		"objects",
		"contact_names",
		"contact_bodies",
		"__derived",
		"__jointStarts",
	]);
	const shapes = record(d.__shapes)
		? (d.__shapes as Record<string, number[]>)
		: undefined;
	const entries: MotionEntry[] = [];
	for (let s = 0; s < points.length - 1; s++) {
		const start = points[s];
		const end = points[s + 1];
		const slice: Fields = {};
		const sliceShapes: Record<string, number[]> | undefined = shapes
			? { ...shapes }
			: undefined;
		for (const [k, v] of Object.entries(d)) {
			if (k === "split_points" || k === "__shapes") continue;
			if (!skip.has(k) && Array.isArray(v) && v.length === total) {
				slice[k] = v.slice(start, end);
				if (sliceShapes?.[k]?.length)
					sliceShapes[k] = [end - start, ...sliceShapes[k].slice(1)];
			} else slice[k] = v;
		}
		if (sliceShapes) slice.__shapes = sliceShapes;
		entries.push({ label: String(s + 1), fields: slice });
	}
	return entries;
}

// Separate a clip container before normalizing individual frame arrays. Metadata
// on the container is a default, and each child can provide its own values.
export function motionEntries(raw: unknown): MotionEntry[] {
	const parent = record(raw) ? raw : {};
	const container =
		parent.clips ?? parent.motions ?? parent.sequences ?? parent.animations;
	const source = container ?? raw;
	const children: [string, Fields][] = [];
	if (Array.isArray(source)) {
		if (
			container ||
			source.some(
				(v) =>
					record(v) &&
					Object.entries(v).some(
						([key, a]) =>
							key !== "objects" &&
							Array.isArray(a) &&
							(Array.isArray(a[0]) || (/^frames$/i.test(key) && record(a[0]))),
					),
			)
		) {
			source.forEach((v, i) => {
				if (record(v)) children.push([String(v.name ?? v.id ?? i + 1), v]);
				else if (Array.isArray(v))
					children.push([String(i + 1), { frames: v }]);
			});
		}
	} else if (record(source) && (container || !containsSeries(parent))) {
		for (const [key, v] of Object.entries(source)) {
			if (
				record(v) &&
				(container || containsSeries(v)) &&
				!["metadata", "__shapes", "traj_info"].includes(key)
			)
				children.push([key, v]);
			else if (container && Array.isArray(v))
				children.push([key, { frames: v }]);
		}
	}
	if (
		!children.length ||
		(children.length === 1 && children[0][0] === "traj_data")
	) {
		const normalized = normalizeFields(raw);
		return splitByPoints(normalized) ?? [{ fields: normalized }];
	}
	const shared = Object.fromEntries(
		Object.entries(parent).filter(
			([, value]) => value !== container && !record(value),
		),
	);
	const seen = new Set<string>();
	return children.map(([key, child], i) => {
		const name = key.trim() || String(i + 1);
		let label = name;
		for (let suffix = 2; seen.has(label); suffix++)
			label = `${name} (${suffix})`;
		seen.add(label);
		const fields = { ...shared, ...child };
		try {
			return {
				label: children.length > 1 ? label : undefined,
				fields: normalizeFields(fields),
			};
		} catch (error) {
			return { label, fields, error: String(error) };
		}
	});
}

export function normalizeFields(raw: unknown): Fields {
	if (!raw || typeof raw !== "object")
		throw Error("Expected a motion object or numeric frame array");
	let d: Fields = Array.isArray(raw) ? { frames: raw } : { ...(raw as Fields) };
	if (record(d.traj_info)) {
		for (const [k, v] of Object.entries(d.traj_info))
			if (d[k] === undefined && !record(v)) d[k] = v;
	}
	if (!containsSeries(d)) {
		const nested = Object.entries(d).filter(
			([k, v]) =>
				k !== "traj_info" && k !== "__shapes" && record(v) && containsSeries(v),
		);
		if (nested.length > 1)
			throw Error("Multiple motions require motionEntries");
		if (nested.length === 1) {
			const [wrapKey, inner] = nested[0];
			delete d[wrapKey];
			if (record(d.__shapes) && wrapKey in d.__shapes) {
				const shapes = { ...(d.__shapes as Record<string, number[]>) };
				delete shapes[wrapKey];
				d.__shapes = shapes;
			}
			d = { ...d, ...(inner as Fields) };
		}
	}

	const original = new Set(Object.keys(d));
	// Normalize DeepMimic / AMP capitalized metadata and "Frames" key.
	if (d.FrameDuration !== undefined && d.dt === undefined)
		d.dt = d.FrameDuration;
	if (!d.joint_names && Array.isArray(d.JointNames))
		d.joint_names = d.JointNames;
	if (!d.joint_names && Array.isArray(d.DofNames)) d.joint_names = d.DofNames;
	if (!d.quat_order && typeof d.QuaternionOrder === "string")
		d.quat_order = d.QuaternionOrder;
	const hasAmpFrames = Array.isArray(d.Frames) && !d.frames;
	if (hasAmpFrames) {
		d.frames = d.Frames;
		delete d.Frames;
	}
	// Detect DeepMimic / AMP [dt, root..., joints...] frames array.
	if (
		Array.isArray(d.frames) &&
		d.frames.length > 1 &&
		isNumericRow(d.frames[0])
	) {
		const rows = d.frames as number[][];
		const looksLikeDt =
			("Loop" in d || "loop" in d || "LoopMode" in d) &&
			d.dt === undefined &&
			d.fps === undefined &&
			d.FPS === undefined &&
			rows.every((r) => r[0] > 0 && r[0] <= 0.5);
		// A small positive X coordinate also looks like a duration. When both
		// quaternions fit, require constant dt and an exact named layout to shift.
		const shiftedMatchesNames =
			looksLikeDt &&
			hasAmpFrames &&
			Array.isArray(d.joint_names) &&
			rows[0].length ===
				8 +
					d.joint_names.length +
					(Array.isArray(d.KeyPosNames) ? 3 * d.KeyPosNames.length : 0) &&
			isUnitNorm4(rows, 4) &&
			rows.every((r) => r[0] === rows[0][0]);
		const ampPositionFirst =
			looksLikeDt &&
			hasAmpFrames &&
			("LoopMode" in d || Array.isArray(d.joint_names) || "KeyPosNames" in d) &&
			!shiftedMatchesNames &&
			isUnitNorm4(rows, 3);
		if (looksLikeDt && !d.time && !ampPositionFirst) {
			let acc = 0;
			d.time = rows.map((_, i) => {
				if (i) acc += rows[i - 1][0];
				return acc;
			});
			d.frames = rows.map((r) => r.slice(1));
		}
	}
	// Unpack AMP / DeepMimic Frames: [root_pos(3), root_quat(4), joint_pos(N), key_pos(3*K), root_vel(6), joint_vel(N), ...].
	if (
		hasAmpFrames &&
		Array.isArray(d.frames) &&
		d.frames.length > 0 &&
		isNumericRow(d.frames[0]) &&
		!seriesKeys.pos.some((k) => d[k]) &&
		!seriesKeys.rot.some((k) => d[k]) &&
		!d.joint_pos
	) {
		const rows = d.frames as number[][];
		const width = rows[0].length;
		const jointNames = Array.isArray(d.joint_names) ? d.joint_names : undefined;
		if (
			jointNames?.length &&
			width >= 7 + jointNames.length &&
			rows.every((r) => isNumericRow(r) && r.length === width) &&
			isUnitNorm4(rows, 3)
		) {
			const n = jointNames.length;
			d.root_pos = rows.map((r) => r.slice(0, 3));
			d.root_quat = rows.map((r) => r.slice(3, 7));
			d.joint_pos = rows.map((r) => r.slice(7, 7 + n));
			if (Array.isArray(d.KeyPosNames)) {
				const velStart = 7 + n + d.KeyPosNames.length * 3 + 6;
				if (!d.joint_vel && width >= velStart + n)
					d.joint_vel = rows.map((r) => r.slice(velStart, velStart + n));
			}
			delete d.frames;
		} else if (
			!jointNames &&
			width > 7 &&
			("FrameDuration" in d ||
				"LoopMode" in d ||
				"KeyPosNames" in d ||
				"MotionWeight" in d ||
				"EnableCycleOffsetPosition" in d ||
				"KeyPositionFrame" in d) &&
			rows.every((r) => isNumericRow(r) && r.length === width) &&
			isUnitNorm4(rows, 3)
		) {
			d.__ampFrames = true;
		}
	}

	if (Array.isArray(d.frames)) {
		const rows = d.frames;
		delete d.frames;
		if (Array.isArray(rows[0])) d.motion = rows;
		else {
			const first = rows[0] as Fields;
			const keys = new Set(Object.keys(first ?? {}));
			const namedJoints = rows.some((r) => record(r?.joints));
			// Only named joints support sparse frames. A late channel must not
			// silently disappear just because the first frame omitted it.
			for (const [i, row] of rows.entries()) {
				if (!record(row)) throw new InvalidSeries("frames", i, 1, 1);
				for (const key of Object.keys(row)) {
					if (keys.has(key)) continue;
					if (key === "joints" && namedJoints) keys.add(key);
					else if (key === "root" || key === "objects" || isMotionSeries(key))
						throw new InvalidSeries(key, 0, 1, i);
				}
			}
			for (const key of keys) {
				if (key === "joints" && namedJoints) {
					const starts = new Map<string, number>();
					for (const [i, row] of rows.entries()) {
						if (row.joints === undefined) continue;
						if (!record(row.joints))
							throw Error(`Expected named joints at frame ${i}`);
						for (const k of Object.keys(row.joints))
							if (!starts.has(k)) starts.set(k, i);
					}
					const names = [...starts.keys()];
					if (names.length > 1024)
						throw Error("At most 1024 joint columns are supported");
					d.joint_names = names;
					d.__jointStarts = [...starts.values()];
					// Sparse frames hold the last sample. The converter supplies rest
					// values in viewer units up to the first actual sample per joint.
					const previous: unknown[] = names.map(() => 0);
					d.joint_pos = rows.map(({ joints }) =>
						names.map((k, i) => {
							if (joints && Object.hasOwn(joints, k)) {
								const v = joints[k];
								previous[i] = typeof v === "string" && v.trim() ? Number(v) : v;
							}
							return previous[i];
						}),
					);
				} else if (key === "root" && rows.some((r) => record(r.root))) {
					const roots = rows.map((r) => r.root as Fields);
					d.root_pos = roots.map(
						(r) => r?.position ?? r?.pos ?? r?.translation,
					);
					const rotation = roots.map(
						(r) => r?.quaternion ?? r?.quat ?? r?.rotation,
					);
					if (rotation.some((q) => q !== undefined)) d.root_quat = rotation;
				} else if (key === "objects") {
					if (!Array.isArray(first.objects))
						throw new InvalidSeries(key, 0, 1, 1);
					const objects = first.objects;
					const bad = rows.findIndex(
						(r) =>
							!Array.isArray(r.objects) || r.objects.length !== objects.length,
					);
					if (bad >= 0)
						throw Error(
							`Inconsistent object count in frames · frame ${bad}, column 1`,
						);
					const names = new Set<string>();
					d.objects = objects.map((obj, i) => {
						if (!record(obj)) throw Error("Expected objects with positions");
						const label = String(obj.name ?? i);
						if (names.has(label)) throw Error("Duplicate object track");
						names.add(label);
						const tracks = rows.map((r) =>
							obj.name === undefined
								? r.objects[i]
								: r.objects.find(
										(o: unknown) => record(o) && o.name === obj.name,
									),
						);
						const positions = tracks.map(
							(o) => o?.position ?? o?.pos ?? o?.translation,
						);
						const rotations = tracks.map(
							(o) => o?.quaternion ?? o?.quat ?? o?.rotation,
						);
						return {
							name: obj.name,
							positions,
							rotations: rotations.some((q) => q !== undefined)
								? rotations
								: undefined,
						};
					});
				} else if (
					rateHeaders.includes(key) &&
					rows.every((r) => r[key] === first[key])
				) {
					d[key] = first[key];
				} else d[key] = rows.map((r) => (r as Fields)[key]);
			}
		}
	}

	// Numeric JSON tensors follow NumPy's layout: keep time, flatten the
	// remaining axes, and retain shape for 3D keypoint/rotation detection.
	const shapes = { ...(d.__shapes as Record<string, number[]> | undefined) };
	for (const [key, value] of Object.entries(d)) {
		if (!isMotionSeries(key) && key !== "positions") continue;
		if (!Array.isArray(value) || !Array.isArray(value[0])) continue;
		const shape = shapes[key];
		if (
			shape?.length === 3 &&
			shape[0] === 1 &&
			shape[1] > 1 &&
			value.length === 1 &&
			[
				...seriesKeys.joint,
				...seriesKeys.pos,
				...seriesKeys.rot,
				"body_pose",
				"pose_body",
			].includes(key) &&
			!["body_pos_w", "body_quat_w", "joints", "motion", "poses"].includes(
				key,
			) &&
			shape[2] >= 3
		) {
			d[key] = Array.from({ length: shape[1] }, (_, i) =>
				value[0].slice(i * shape[2], (i + 1) * shape[2]),
			);
			shapes[key] = shape.slice(1);
		} else if (Array.isArray(value[0][0])) {
			const dims: number[] = [];
			let v: unknown = value;
			while (Array.isArray(v)) {
				dims.push(v.length);
				v = v[0];
			}
			const flatten = (v: unknown, axis: number, out: unknown[]) => {
				if (axis === dims.length) {
					out.push(v);
					return;
				}
				if (!Array.isArray(v) || v.length !== dims[axis])
					throw Error(`Inconsistent tensor shape · ${key}`);
				for (const child of v) flatten(child, axis + 1, out);
			};
			d[key] = value.map((row) => {
				const out: unknown[] = [];
				flatten(row, 1, out);
				return out;
			});
			shapes[key] = dims;
		}
	}
	if (Object.keys(shapes).length) d.__shapes = shapes;
	if (!d.joint_names && Array.isArray(d.dofNames)) d.joint_names = d.dofNames;
	if (!d.time) {
		const ms = d.time_ms ?? d.timestamps_ms ?? d.timestamp_ms;
		if (Array.isArray(ms))
			d.time = ms.map((x) =>
				typeof x === "number"
					? x / 1000
					: Array.isArray(x) && x.length === 1 && typeof x[0] === "number"
						? x[0] / 1000
						: NaN,
			);
	}
	// Isaac root states contain XYZ, quaternion, and optionally six velocities.
	for (const key of [
		"root_state",
		"root_states",
		"base_state",
		"base_pose",
		"root_pose",
	]) {
		const rows = d[key];
		if (!Array.isArray(rows) || !rows.length) continue;
		if (!rows.every((r) => Array.isArray(r) && [7, 13].includes(r.length)))
			throw Error(`Expected 7 or 13 root values · ${key}`);
		if (!seriesKeys.pos.some((key) => d[key]))
			d.root_pos = rows.map((r) => r.slice(0, 3));
		if (!seriesKeys.rot.some((key) => d[key]))
			d.root_quat = rows.map((r) => r.slice(3, 7));
		break;
	}
	if (Array.isArray(d.objects))
		for (const [i, o] of d.objects.entries()) {
			if (!o || typeof o !== "object") continue;
			const obj = o as Fields;
			d[`object${i}_pos`] = obj.positions || obj.position || obj.pos;
			const rotation = obj.rotations ?? obj.quaternions ?? obj.quat;
			if (rotation !== undefined) d[`object${i}_quat`] = rotation;
		}

	unpackPose7(d);
	const derived = Object.keys(d).filter(
		(k) => isMotionSeries(k) && !original.has(k),
	);
	if (derived.length) d.__derived = derived;
	return d;
}

export function csvData(text: string): Fields {
	const lines = text
		.trim()
		.split(/\r?\n/)
		.filter((line) => line.trim() && !/^\s*#/.test(line));
	if (!lines.length) throw Error("Empty CSV");
	const delimiter = lines[0].includes(",")
		? ","
		: lines[0].includes(";")
			? ";"
			: lines[0].includes("\t")
				? "\t"
				: /\s+/;
	const split = (line: string) =>
		line
			.trim()
			.split(delimiter)
			.map((s) => s.trim().replace(/^"|"$/g, ""));
	const first = split(lines[0]);
	const named = first.some((s) => Number.isNaN(Number(s)));
	if (named) lines.shift();
	const rows = lines.map((l, i) => {
		const a = split(l);
		if (
			a.length !== first.length ||
			a.some((x) => !x || !Number.isFinite(Number(x)))
		)
			throw Error(`Invalid CSV row ${i + 1 + Number(named)}`);
		return a.map(Number);
	});
	if (!named) return { motion: rows };
	if (new Set(first).size !== first.length)
		throw Error("Duplicate CSV columns");
	// BONES-SEED G1 stores centimetres and degrees, not a packed
	// floating-base quaternion. Frame is an index, not a joint or seconds.
	const bones =
		first.slice(0, 7).join(",") ===
			"Frame,root_translateX,root_translateY,root_translateZ,root_rotateX,root_rotateY,root_rotateZ" &&
		first.length === 36 &&
		first.slice(7).every((k) => k.endsWith("_joint_dof"));
	if (bones)
		return {
			root_pos: rows.map((r) => r.slice(1, 4)),
			root_rpy: rows.map((r) => r.slice(4, 7)),
			joint_names: first.slice(7).map((k) => k.slice(0, -4)),
			joint_pos: rows.map((r) => r.slice(7)),
			length_unit: "cm",
			angle_unit: "deg",
			up_axis: "Z",
			bones_seed: true,
		};
	const data: Fields = {};
	const taken = new Set<number>();
	const origins: Record<string, string> = {};
	function extract(key: string, labels: string[]) {
		const ids = labels.map((x) => first.indexOf(x));
		if (ids.includes(-1)) return;
		// Named quaternion columns have already been reordered into XYZW.
		if (key.endsWith("_quat")) data.quat_order = "xyzw";
		origins[key] = labels.join(", ");
		data[key] = rows.map((row) => ids.map((i) => row[i]));
		for (const i of ids) taken.add(i);
	}
	for (const t of timeHeaders) {
		const k = first.indexOf(t);
		if (k >= 0) {
			taken.add(k);
			origins.time = t;
			data.time = rows.map((r) => [r[k] / (t.endsWith("_ms") ? 1000 : 1)]);
		}
	}
	for (const label of ["frame", "Frame", "frame_id", "frame_index"]) {
		const k = first.indexOf(label);
		if (k >= 0 && rows.every((r, i) => r[k] === rows[0][k] + i)) taken.add(k);
	}
	for (const key of rateHeaders) {
		const i = first.indexOf(key);
		if (i >= 0 && rows.length && rows.every((row) => row[i] === rows[0][i])) {
			data[key] = rows[0][i];
			taken.add(i);
		}
	}
	extract("root_pos", rootKeys);
	extract("root_quat", rotKeys);
	for (const prefix of positionPrefixes)
		if (!data.root_pos) extract("root_pos", vec(prefix));
	for (const prefix of quatPrefixes)
		if (!data.root_quat) extract("root_quat", vec(prefix, "xyzw"));
	if (!data.root_quat) {
		extract(
			"root_rpy",
			rpyHeaders.map((s) => `root_${s}`),
		);
		if (!data.root_rpy) extract("root_rpy", rpyHeaders);
	}
	for (const k of first)
		if (k.startsWith("object") && k.endsWith("_x")) {
			const id = k.slice(0, -2);
			extract(
				`${id}_pos`,
				["x", "y", "z"].map((a) => `${id}_${a}`),
			);
			extract(
				`${id}_quat`,
				["qx", "qy", "qz", "qw"].map((a) => `${id}_${a}`),
			);
		}
	const ids = first.map((_, i) => i).filter((i) => !taken.has(i));
	if (ids.length) {
		data.joint_names = ids.map((i) => {
			const name = first[i];
			return name.startsWith(jointPrefix)
				? decodeURIComponent(name.slice(jointPrefix.length))
				: name;
		});
		data.joint_pos = rows.map((r) => ids.map((i) => r[i]));
		origins.joint_pos = String(data.joint_names);
	}
	data.__headers = origins;
	return data;
}

export function jsonData(raw: unknown): Fields {
	if (!raw || typeof raw !== "object")
		throw Error("Expected a JSON object or frames");
	const d: Fields = Array.isArray(raw)
		? { frames: raw }
		: { ...(raw as Fields) };
	return normalizeFields(d);
}

export async function decode(file: File): Promise<MotionEntry[]> {
	if (file.size > maxMotionBytes) throw Error("Motion file exceeds 128 MB");
	if (/\.(csv|tsv)$/i.test(file.name))
		return [{ fields: csvData(await file.text()) }];
	if (/\.(jsonl|ndjson)$/i.test(file.name)) {
		const records = (await file.text())
			.trim()
			.split(/\r?\n/)
			.filter((l) => l.trim())
			.map((line, i) => {
				try {
					return JSON.parse(line);
				} catch {
					throw Error(`Invalid JSON line ${i + 1}`);
				}
			});
		return motionEntries(records);
	}
	if (/\.(json|txt)$/i.test(file.name))
		return motionEntries(JSON.parse(await file.text()));
	const bytes = new Uint8Array(await file.arrayBuffer());
	if (/\.(pkl|joblib|pt|pth|motion)$/i.test(file.name))
		return motionEntries(decodeTorchZip(bytes));
	const isZip = /\.npz$/i.test(file.name);
	const decoded = numpy(bytes, isZip);
	if (
		!isZip &&
		(record(decoded.motion) ||
			(Array.isArray(decoded.motion) && decoded.motion.some((v) => record(v))))
	)
		return motionEntries(decoded.motion);
	return motionEntries(decoded);
}
