import { Euler, Quaternion, Vector3 } from "three";
import { applyMimicRow, type Robot } from "../robot";
import {
	csvJointHeader,
	type Fields,
	objectQuatFirst,
	rootHeader,
} from "./adapters";
import { InvalidSeries, isMotionSeries, seriesKeys } from "./fields";
import { ampColumns, jointOrder } from "./jointOrder";
import { archive, encodeNpy } from "./numpy";
import { channels } from "./swap";
import { viewerUnits } from "./units";
export type Track = { name: string; index: number };
export type ContactTrack = {
	edited?: boolean[];
	names: string[];
	values: number[][];
};
export type Clip = {
	name: string;
	rows: number[][];
	fps: number;
	times: number[];
	tracks: Track[];
	source: string;
	order?: string[];
	effort?: number[][];
	velocity?: number[][];
	contacts?: ContactTrack;
};
export const identity = [0, 0, 0, 0, 0, 0, 1];
export function still(robot?: Robot): Clip {
	return {
		name: "Rest pose",
		rows: [[...(robot?.rest || identity)]],
		fps: 60,
		times: [0],
		tracks: [],
		source: "Static pose",
		order: robot && channels(robot),
	};
}
// Unrecognised metadata can be probed permissively. A declared motion channel
// must never silently become a missing channel and receive the rest pose.
export function matrix(value: unknown, field?: string): number[][] {
	if (!Array.isArray(value) || !value.length) {
		if (field) throw new InvalidSeries(field, 0, 1, 1);
		return [];
	}
	const first = value[0] ?? value.find((x) => x != null);
	const rows = Array.isArray(first) ? value : value.map((x) => [x]);
	const width = Array.isArray(first) ? first.length : 1;
	let count = 0,
		firstFrame = 0,
		firstColumn = 0;
	function invalid(i: number, j: number) {
		if (count === 0) {
			firstFrame = i;
			firstColumn = j + 1;
		}
		count++;
	}
	for (let i = 0; i < rows.length; i++) {
		const row = rows[i];
		if (!Array.isArray(row) || row.length !== width || !width) {
			invalid(i, Array.isArray(row) ? Math.min(width, row.length) : 0);
		} else {
			for (let j = 0; j < width; j++) {
				if (!Number.isFinite(row[j])) invalid(i, j);
			}
		}
		if (count && !field) return [];
	}
	if (count && field)
		throw new InvalidSeries(field, firstFrame, firstColumn, count);
	return rows;
}
export function recordedRate(d: Fields) {
	for (const key of [
		"fps",
		"FPS",
		"frequency",
		"freq",
		"frame_rate",
		"framerate",
		"frameRate",
		"mocap_framerate",
		"mocap_frame_rate",
		"sample_rate",
		"sampling_rate",
		"dt",
		"frame_time",
		"timestep",
		"time_step",
	]) {
		const raw = d[key];
		if (
			typeof raw !== "number" &&
			typeof raw !== "string" &&
			!Array.isArray(raw)
		)
			continue;
		const value = Number(raw);
		const fps = ["dt", "frame_time", "timestep", "time_step"].includes(key)
			? 1 / value
			: value;
		if (Number.isFinite(fps) && fps > 0 && fps <= 10000) return { fps, key };
	}
}
function unitQuatScore(rows: number[][], start: number) {
	const step = Math.max(1, Math.floor(rows.length / 24));
	let ok = 0,
		error = 0,
		total = 0;
	for (let i = 0; i < rows.length; i += step) {
		const r = rows[i];
		const n = Math.hypot(r[start], r[start + 1], r[start + 2], r[start + 3]);
		error += Math.abs(n - 1);
		if (Math.abs(n - 1) < 0.08) ok++;
		total++;
	}
	return { valid: ok / total >= 0.9, error: error / total };
}
// Mean world-Z of the body up-axis. A yaw stored in the other quaternion
// order becomes a large roll, so this separates wxyz (Isaac / MuJoCo AMP)
// from xyzw (GMR) when the clip is mostly upright.
function uprightScore(rows: number[][], wxyz: boolean) {
	const step = Math.max(1, Math.floor(rows.length / 24));
	const up = new Vector3();
	const q = new Quaternion();
	let sum = 0,
		n = 0;
	for (let i = 0; i < rows.length; i += step) {
		const r = rows[i];
		if (!r || r.length < 4) continue;
		if (wxyz) q.set(r[1], r[2], r[3], r[0]);
		else q.set(r[0], r[1], r[2], r[3]);
		if (q.lengthSq() < 1e-8) continue;
		sum += up.set(0, 0, 1).applyQuaternion(q.normalize()).z;
		n++;
	}
	return n ? sum / n : 0;
}
function packedRootWidth(order?: string) {
	return order === "rotvec" || order === "rpy" ? 6 : 7;
}
function isCompactRot3(rows: number[][], start: number, deg: boolean) {
	if (!rows.length || rows[0].length < start + 3) return false;
	const limit = deg ? 361 : 2 * Math.PI + 0.1;
	const step = Math.max(1, Math.floor(rows.length / 24));
	let ok = 0,
		total = 0;
	for (let i = 0; i < rows.length; i += step) {
		const r = rows[i];
		const mag = Math.hypot(r[start], r[start + 1], r[start + 2]);
		if (Number.isFinite(mag) && mag <= limit) ok++;
		total++;
	}
	return total > 0 && ok / total >= 0.9;
}
function rootQuatOrder(rot: string, rows: number[][]) {
	if (
		rot === "root_rpy" ||
		rot === "root_euler" ||
		rot === "body_quat_w" ||
		rot === "base_quat_w" ||
		rot === "root_quat_w" ||
		!rows[0] ||
		rows[0].length < 4 ||
		rows[0].length % 4 !== 0
	)
		return "";
	const wxyz = uprightScore(rows, true);
	const xyzw = uprightScore(rows, false);
	return wxyz > xyzw + 0.2 && wxyz > 0.75 ? "wxyz" : "";
}

// Unnamed AMP frames may end in key positions, root velocities,
// joint velocities and an optional height. Reserve these before mapping DOFs.
function matchesAmpWidth(d: Fields, width: number, joints: number) {
	const declared = d.NumDofs ?? d.NumJoints ?? d.dof;
	if (typeof declared === "number" && declared !== joints) return false;
	const keys = Array.isArray(d.KeyPosNames) ? d.KeyPosNames.length : undefined;
	const extra = width - 7 - joints;
	// Without a declared count, accepting just six velocity columns can
	// hide a shorter joint block followed by a complete velocity block.
	const widths = declared === joints ? [0, 6, 6 + joints] : [0, 6 + joints];
	return widths.some((velocityWidth) => {
		const remaining = extra - velocityWidth;
		if (remaining < 0) return false;
		const tail = keys === undefined ? remaining % 3 : remaining - 3 * keys;
		return tail === 0 || tail === 1;
	});
}

export function inspect(d: Fields, robot: Robot) {
	const keys = Object.keys(d).filter((k) => {
		if (k === "__jointStarts") return false;
		// Scalar counts such as "dof" are metadata, not arrays of samples.
		if (["dof", "frames"].includes(k) && typeof d[k] === "number") return false;
		if (
			!robot.joints.length &&
			k === "joint_pos" &&
			Array.isArray(d[k]) &&
			d[k].every((r) => Array.isArray(r) && !r.length)
		)
			return false;
		return matrix(d[k], isMotionSeries(k) ? k : undefined).length;
	});
	const pick = (...list: string[]) => list.find((k) => keys.includes(k)) || "";
	const fps = recordedRate(d)?.fps ?? 60;
	const pos = pick(...seriesKeys.pos);
	const rot = pick(...seriesKeys.rot);
	// An observation tensor or actions may coexist with the actual joint series.
	// Prefer the field matching the declared joint list and root frame count.
	const names = d.joint_names ?? d.dof_names ?? d.jointNames;
	const width = Array.isArray(names) ? names.length : robot.joints.length;
	const root = d[pos] ?? d[rot];
	const joint =
		seriesKeys.joint.find((k) => {
			const rows = d[k];
			if (
				!keys.includes(k) ||
				!Array.isArray(rows) ||
				(Array.isArray(root) && rows.length !== root.length)
			)
				return false;
			const n = Array.isArray(rows[0]) ? rows[0].length : 1;
			return (
				n === width ||
				(!pos &&
					(n === width + 7 ||
						(!rot && !Array.isArray(names) && n === width + 6)))
			);
		}) ?? pick(...seriesKeys.joint);
	const time = pick(...seriesKeys.time);
	const obj = pick(...seriesKeys.obj);
	const objRot = pick(...seriesKeys.objRot);
	const length = String(d.length_unit ?? "m").toLowerCase();
	const unit = String(d.angle_unit ?? d.units ?? d.unit ?? "")
		.toLowerCase()
		.startsWith("deg")
		? "deg"
		: "rad";
	const jointRows = joint ? matrix(d[joint]) : [];
	const jointCols = jointRows[0]?.length || 0;
	const extraCols = jointCols - (robot.joints.length + 7);
	const ampPacked =
		Boolean(d.__ampFrames) &&
		joint === "motion" &&
		!pos &&
		!rot &&
		!Array.isArray(names);
	const ampCount = ampPacked ? ampColumns(jointRows, robot, d) : undefined;
	if (ampCount !== undefined && !matchesAmpWidth(d, jointCols, ampCount))
		throw Error(
			"AMP frame width does not match this robot. Check the robot or provide JointNames.",
		);
	const packed7 =
		!ampPacked &&
		!!joint &&
		!pos &&
		(!Array.isArray(names) || names.length !== jointCols) &&
		extraCols >= 0 &&
		extraCols % 7 === 0 &&
		extraCols <= 7 * 16;
	// MimicKit / DeepMimic exp-map clips pack [root_pos(3), root_exp_map(3), dof(D)].
	const packed6 =
		!ampPacked &&
		!packed7 &&
		!!joint &&
		!pos &&
		!rot &&
		!Array.isArray(names) &&
		jointCols === robot.joints.length + 6 &&
		isCompactRot3(jointRows, 3, unit === "deg");
	const packed = packed7 || packed6 || ampPacked;
	// Some OmniRetarget positions also have near-unit length. Compare
	// residuals across frames, retaining position-first for genuine ties.
	let quatFirst = false;
	if (packed7) {
		const prefix = unitQuatScore(jointRows, 0),
			suffix = unitQuatScore(jointRows, 3);
		quatFirst =
			prefix.valid &&
			(!suffix.valid ||
				(prefix.error < 0.001 &&
					suffix.error > Math.max(0.00001, 10 * prefix.error)));
	}
	const packedOrder: "pos-quat" | "quat-pos" =
		String(d.packed_order) === "quat-pos" || (!d.packed_order && quatFirst)
			? "quat-pos"
			: "pos-quat";
	const rotCols = matrix(d[rot])[0]?.length ?? 0;
	const isRotvec =
		rotCols >= 3 &&
		rotCols % 3 === 0 &&
		[
			"root_rot_aa",
			"root_aa",
			"root_axis_angle",
			"global_orient",
			"root_orient",
		].includes(rot);
	return {
		keys,
		joint,
		time,
		pos,
		rot,
		obj,
		objRot,
		fps,
		unit,
		scale: length === "cm" ? 0.01 : length === "mm" ? 0.001 : 1,
		up: String(d.up_axis || "Z").toUpperCase(),
		order: String(
			rot === "root_rpy" || rot === "root_euler"
				? "rpy"
				: isRotvec
					? "rotvec"
					: d.quat_order ||
						(packed6
							? "rotvec"
							: rootQuatOrder(rot, matrix(d[rot])) ||
								(packedOrder === "quat-pos" ||
								joint === "qpos" ||
								rot === "body_quat_w" ||
								rot === "base_quat_w" ||
								rot === "root_quat_w"
									? "wxyz"
									: "xyzw")),
		).toLowerCase(),
		left: /^left/i.test(String(d.handedness ?? d.coordinates ?? "")),
		packed,
		packedOrder,
		ampCount,
	};
}
export type Options = ReturnType<typeof inspect>;
function isRootJointName(name: unknown) {
	if (name == null) return true;
	if (typeof name !== "string") return false;
	const s = name.trim().toLowerCase();
	return (
		!s ||
		/^(?:floating_?base(?:_?joint)?|free_?joint|root(?:_?joint)?|pelvis_?free|base_?free)$/i.test(
			s,
		)
	);
}
export function sourceJointNames(
	d: Fields,
	packed: boolean,
	jointCols: number,
) {
	const raw = d.joint_names ?? d.dof_names ?? d.jointNames;
	if (!Array.isArray(raw)) return undefined;
	if (packed && raw.length === jointCols + 1 && isRootJointName(raw[0]))
		return raw.slice(1);
	return raw;
}
export function mapping(
	d: Fields,
	robot: Robot,
	opt: Options,
	configuredOrder?: string[],
) {
	const rows = matrix(d[opt.joint]);
	const rawCols = rows[0]?.length || 0;
	const rootW = opt.packed ? packedRootWidth(opt.order) : 0;
	const ampPacked =
		Boolean(d.__ampFrames) &&
		opt.joint === "motion" &&
		opt.packed &&
		rootW === 7 &&
		rawCols >= robot.joints.length + 7;
	const extraObjCols =
		!ampPacked &&
		opt.packed &&
		rootW === 7 &&
		rawCols >= robot.joints.length + 7 &&
		(rawCols - robot.joints.length - 7) % 7 === 0
			? rawCols - robot.joints.length - 7
			: 0;
	const count = ampPacked
		? (opt.ampCount ?? robot.joints.length)
		: rawCols - (opt.packed ? rootW + extraObjCols : 0);
	const src = sourceJointNames(d, opt.packed, count);
	const labels = Array.from(
		{ length: Math.min(1024, Math.max(0, count)) },
		(_, i) => (Array.isArray(src) ? String(src[i]) : `Column ${i + 1}`),
	);
	if (
		!Array.isArray(src) &&
		(count === robot.joints.length || ampPacked) &&
		count > 1
	) {
		const order = jointOrder(
			robot,
			rows,
			rootW,
			opt,
			d,
			count,
			configuredOrder,
		);
		return { map: order.selected.map, labels, duplicate: undefined, order };
	}
	const normalize = (v: string) => {
		const s = v
			.toLowerCase()
			.replace(/^.*[:/]/, "")
			.replace(/\./g, "_")
			.replace(/_dof$/, "")
			.replace(/_joint$/, "");
		const side = s.match(/^(.+)_(l|r)$/);
		return side ? `${side[2]}_${side[1]}` : s;
	};
	const map = robot.joints.map((j, i) => {
		if (!Array.isArray(src)) return count === robot.joints.length ? i : -1;
		const exact = labels.indexOf(j.joint);
		if (exact !== -1) return exact;
		return labels.findIndex((n) => normalize(n) === normalize(j.joint));
	});
	const seen = new Map<string, number>();
	const duplicate = labels.find((label, i) => {
		const key = normalize(label);
		const previous = seen.get(key);
		seen.set(key, i);
		// Distinct exact URDF names may differ by case or the _joint suffix.
		return (
			previous !== undefined &&
			(label === labels[previous] ||
				!map.includes(i) ||
				!map.includes(previous))
		);
	});
	return { map, labels, duplicate };
}
export function convert(
	name: string,
	d: Fields,
	robot: Robot,
	o: Options,
	map: number[],
): Clip {
	const joint = matrix(d[o.joint], o.joint),
		positions = matrix(d[o.pos], o.pos),
		rotations = matrix(d[o.rot], o.rot),
		time = matrix(d[o.time], o.time);
	if (
		!["xyzw", "wxyz", "rpy", "rotvec"].includes(o.order) ||
		!["Z", "Y"].includes(o.up)
	)
		throw Error("Choose a supported orientation and up axis.");
	const rootW = o.packed ? packedRootWidth(o.order) : 0;
	if (o.packed && (!joint.length || joint[0].length < rootW))
		throw Error(
			rootW === 6
				? "Packed motion needs a joint field with XYZ and three rotation values."
				: "Packed motion needs a joint field with XYZ and four quaternion values.",
		);
	if (time.length && time[0].length !== 1)
		throw Error("Time requires exactly one column");
	if (positions.length && positions[0].length % 3)
		throw Error("Expected XYZ root positions");
	const rotStride = o.order === "rpy" || o.order === "rotvec" ? 3 : 4;
	if (rotations.length && rotations[0].length % rotStride)
		throw Error("Check root rotation size and quaternion order");
	if (joint[0]?.length > 1024)
		throw Error("At most 1024 joint columns are supported");
	const ampPacked =
		Boolean(d.__ampFrames) &&
		o.joint === "motion" &&
		o.packed &&
		rootW === 7 &&
		joint.length > 0 &&
		joint[0].length >= robot.joints.length + 7;
	const packedObjCount =
		!ampPacked &&
		o.packed &&
		rootW === 7 &&
		joint.length &&
		joint[0].length > robot.joints.length + 7 &&
		(joint[0].length - robot.joints.length - 7) % 7 === 0
			? (joint[0].length - robot.joints.length - 7) / 7
			: 0;
	const packedJointCols = ampPacked
		? (o.ampCount ?? robot.joints.length)
		: joint[0]?.length - (o.packed ? rootW + packedObjCount * 7 : 0);
	const sourceNames = sourceJointNames(d, o.packed, packedJointCols);
	if (
		Array.isArray(sourceNames) &&
		joint.length &&
		sourceNames.length !== packedJointCols
	)
		throw Error("joint_names and joint positions have different lengths");
	if (o.objRot && !o.obj)
		throw Error("Choose object positions alongside rotations");
	const n = joint.length || positions.length || rotations.length;
	if (!n || n > 250000)
		throw Error("Select a numeric joint or root field (1–250,000 frames).");
	if (!Number.isFinite(o.fps) || o.fps <= 0 || o.fps > 10000)
		throw Error("Invalid FPS");
	const used = map.filter((i) => i >= 0);
	if (
		joint.length &&
		((!used.length &&
			!(o.packed && robot.joints.length === 0 && packedJointCols === 0)) ||
			new Set(used).size !== used.length ||
			used.some((i) => i >= packedJointCols))
	)
		throw Error(
			`Map one or more unique joint columns. · ${o.joint} · ${packedJointCols} / ${robot.joints.length}`,
		);
	const times = Array.from({ length: n }, (_, i) =>
		time.length ? time[i]?.[0] - time[0][0] : i / o.fps,
	);
	const bad = times.findIndex(
		(x, i) => !Number.isFinite(x) || (i > 0 && x <= times[i - 1]),
	);
	if (bad >= 0 || (time.length && time.length !== n)) {
		throw Error(
			`Time must increase strictly in seconds, one value per frame. · ${o.time} · #${bad >= 0 ? bad : n} · ${time.length} / ${n}`,
		);
	}
	const fps =
		time.length && n > 1 && String(d.viewer_format) !== "zsp-motion-v1"
			? (n - 1) / times[n - 1]
			: o.fps;
	const objects: {
		pos: number[][];
		rot: number[][];
		name: string;
		order?: string;
	}[] = [];
	function add(key: string, q: string) {
		const p = matrix(d[key]),
			r = matrix(d[q]);
		if (!p.length) return;
		if (p[0].length % 3)
			throw Error("Object position must have 3 coordinates per object");
		const count = p[0].length / 3;
		// Viewer exports combine separately imported tracks in one field.
		// Require the complete named layout before accepting a wider matrix.
		const viewerTracks =
			key === "object_pos" &&
			q === "object_quat" &&
			String(d.viewer_format) === "zsp-motion-v1" &&
			Array.isArray(d.object_names) &&
			d.object_names.length === count &&
			d.object_names.every((name) => typeof name === "string") &&
			p.length === n &&
			r.length === n &&
			r[0].length === count * 4;
		if (count > 32 && !viewerTracks)
			throw Error("At most 32 objects per field");
		const objectOrder = d[`${q}_order`] ?? d.object_quat_order;
		const order = q.endsWith("_rot_aa")
			? "rotvec"
			: q.endsWith("_quat_w")
				? "wxyz"
				: objectOrder
					? String(objectOrder).toLowerCase()
					: o.order === "rpy" || o.order === "rotvec"
						? String(d.quat_order ?? "xyzw").toLowerCase()
						: o.order;
		if (!["xyzw", "wxyz", "rotvec"].includes(order))
			throw Error("Invalid object quaternion order");
		const stride = order === "rotvec" ? 3 : 4;
		if (r.length && r[0].length !== count * stride)
			throw Error(`${q} requires ${stride} rotation components per object`);
		for (let j = 0; j < count; j++) {
			const i = objects.length;
			objects.push({
				pos: p.map((a) => a.slice(j * 3, j * 3 + 3)),
				order,
				rot: r.map((a) => a.slice(j * stride, (j + 1) * stride)),
				name: String(
					(d.object_names as string[])?.[i] ??
						(d.objects as { name: string }[])?.[i]?.name ??
						`Object ${i + 1}`,
				),
			});
		}
	}
	add(o.obj, o.objRot);
	for (const k of Object.keys(d))
		if (/^object\d+_pos$/.test(k) && k !== o.obj)
			add(k, k.replace("_pos", "_quat"));
	// Extract trailing 7D object poses packed into qpos (e.g. OmniRetarget 43D).
	if (packedObjCount > 0) {
		const baseOffset = 7 + robot.joints.length;
		const order = String(d.object_quat_order ?? o.order).toLowerCase();
		if (order !== "xyzw" && order !== "wxyz")
			throw Error("Invalid object quaternion order");
		for (let j = 0; j < packedObjCount; j++) {
			const off = baseOffset + j * 7;
			const prefix = unitQuatScore(joint, off).valid;
			const suffix = unitQuatScore(joint, off + 3).valid;
			const quatFirst = objectQuatFirst(
				d,
				prefix === suffix ? o.packedOrder === "quat-pos" : prefix,
			);
			const pOff = quatFirst ? off + 4 : off;
			const qOff = quatFirst ? off : off + 3;
			const i = objects.length;
			const singleName =
				packedObjCount === 1 && typeof d.object_name === "string"
					? d.object_name
					: undefined;
			objects.push({
				pos: joint.map((r) => r.slice(pOff, pOff + 3)),
				rot: joint.map((r) => r.slice(qOff, qOff + 4)),
				order,
				name: String(
					(d.object_names as string[])?.[i] ?? singleName ?? `Object ${i + 1}`,
				),
			});
		}
	}
	for (const arr of [
		positions,
		rotations,
		...objects.flatMap((t) => [t.pos, t.rot]),
	])
		if (arr.length && arr.length !== n)
			throw Error("Root and object arrays need one sample per frame");
	function transform(
		p: number[] | undefined,
		q: number[] | undefined,
		base: number[],
		order = o.order,
	) {
		const out = base.slice(0, 7);
		if (p) {
			if (p.length < 3) throw Error("Position needs XYZ");
			const v = new Vector3().fromArray(p).multiplyScalar(o.scale);
			if (o.left) v.x *= -1;
			if (o.up === "Y") v.set(v.x, -v.z, v.y);
			v.toArray(out);
		}
		if (q) {
			if (order === "rpy" && q.length >= 3) {
				const scale = o.unit === "deg" ? Math.PI / 180 : 1;
				q = new Quaternion()
					.setFromEuler(
						new Euler(q[0] * scale, q[1] * scale, q[2] * scale, "ZYX"),
					)
					.toArray();
			} else if (order === "rotvec" && q.length >= 3) {
				const scale = o.unit === "deg" ? Math.PI / 180 : 1;
				const ax = new Vector3(q[0] * scale, q[1] * scale, q[2] * scale);
				const angle = ax.length();
				q = (
					angle > 1e-10
						? new Quaternion().setFromAxisAngle(ax.divideScalar(angle), angle)
						: new Quaternion()
				).toArray();
			}
			if (q.length < 4) throw Error("Rotation needs a quaternion");
			const [a, b, c, w] = q;
			const rot =
				order === "wxyz"
					? new Quaternion(b, c, w, a)
					: new Quaternion(a, b, c, w);
			if (!rot.lengthSq()) throw Error("Zero quaternion");
			if (o.left) {
				rot.y *= -1;
				rot.z *= -1;
			}
			if (o.up === "Y") rot.set(rot.x, -rot.z, rot.y, rot.w);
			rot.normalize().toArray(out, 3);
		}
		return out;
	}
	const firstSample =
		o.joint === "joint_pos" && Array.isArray(d.__jointStarts)
			? d.__jointStarts
			: undefined;
	const quatFirst = o.packed && rootW === 7 && o.packedOrder === "quat-pos";
	const hasMimic = robot.joints.some((j) => j.mimic);
	const rows = times.map((_, i) => {
		const a = joint[i];
		const row = transform(
			o.packed ? (quatFirst ? a?.slice(4, 7) : a?.slice(0, 3)) : positions[i],
			o.packed
				? quatFirst
					? a?.slice(0, 4)
					: a?.slice(3, rootW)
				: rotations[i],
			robot.rest,
		);
		const mapped = hasMimic ? new Set<number>() : undefined;
		robot.joints.forEach((j, k) => {
			const hasValue = a && map[k] >= 0 && i >= (firstSample?.[map[k]] ?? 0);
			if (hasValue) mapped?.add(j.index);
			row.push(
				hasValue
					? a[map[k] + (o.packed ? rootW : 0)] *
							(j.type === "prismatic"
								? o.scale
								: o.unit === "deg"
									? Math.PI / 180
									: 1)
					: robot.rest[j.index],
			);
		});
		if (hasMimic) applyMimicRow(robot, row, mapped);
		for (const t of objects)
			row.push(...transform(t.pos[i], t.rot[i], identity, t.order));
		return row;
	});
	function aux(v: unknown, velocity = false) {
		const a = matrix(v);
		if (a.length !== n || !map.some((i) => i >= 0 && i < a[0].length)) return;
		return a.map((r) =>
			map.map(
				(k, i) =>
					(r[k] ?? Number.NaN) *
					(!velocity
						? 1
						: robot.joints[i].type === "prismatic"
							? o.scale
							: o.unit === "deg"
								? Math.PI / 180
								: 1),
			),
		);
	}
	return {
		name,
		rows,
		fps,
		times,
		order: channels(robot),
		source: [
			o.joint,
			...(o.packed
				? [rootW === 6 ? `XYZ + ${o.order}` : "XYZ + quaternion"]
				: [o.pos || "No root translation", o.rot]),
			o.time,
			o.obj,
		]
			.filter(Boolean)
			.join(" · "),
		tracks: objects.map(({ name }, i) => ({
			name,
			index: robot.rest.length + 7 * i,
		})),
		velocity: aux(d.joint_vel ?? d.dof_vel, true),
		effort: aux(d.joint_effort ?? d.torques),
		contacts: extractContacts(d, n),
	};
}
export function extractContacts(
	d: Fields,
	n: number,
): ContactTrack | undefined {
	for (const key of [
		"contacts",
		"foot_contact",
		"foot_contacts",
		"contact_states",
		"contact_mask",
		"body_contacts",
		"rigid_body_contacts",
		"contact",
	]) {
		const arr = matrix(d[key]);
		if (arr.length === n && arr[0].length > 0 && arr[0].length <= 64) {
			const rawNames = d.contact_names ?? d.contact_bodies;
			const cols = arr[0].length;
			const names = Array.from({ length: cols }, (_, i) => {
				if (Array.isArray(rawNames) && rawNames[i]) return String(rawNames[i]);
				if (cols === 2 && /foot/i.test(key))
					return i === 0 ? "Left foot" : "Right foot";
				return `Contact ${i + 1}`;
			});
			const mask = matrix(d.contact_edited);
			return {
				names,
				values: arr,
				edited: mask.length === n ? mask.map((r) => !!r[0]) : undefined,
			};
		}
	}
	return undefined;
}
export type ExportModel = Pick<Robot, "path" | "bvhHierarchy"> &
	Parameters<typeof channels>[0];
export function validateClip(clip: Clip, robot: ExportModel) {
	const { rows, tracks, times, fps, order, contacts } = clip;
	if (
		contacts &&
		(!contacts.names.length ||
			contacts.values.length !== rows.length ||
			contacts.values.some(
				(r) => r.length !== contacts.names.length || !r.every(Number.isFinite),
			) ||
			(contacts.edited &&
				(contacts.edited.length !== rows.length ||
					!contacts.edited.every((v) => typeof v === "boolean"))))
	)
		throw Error("Invalid contact tracks");

	const actual = channels(robot);
	const offset = 7 + actual.length;
	if (
		order &&
		(order.length !== actual.length ||
			order.some((key, i) => key !== actual[i]))
	)
		throw Error("Motion joint order does not match the current model");
	if (
		!rows.length ||
		rows.length !== times.length ||
		!Number.isFinite(fps) ||
		fps <= 0 ||
		times.some((t, i) => !Number.isFinite(t) || (i && t <= times[i - 1]))
	)
		throw Error("Invalid motion timestamps");
	if (
		tracks.some((track, i) => track.index !== offset + i * 7) ||
		rows.some(
			(row) =>
				row.length !== offset + tracks.length * 7 ||
				!row.every(Number.isFinite),
		)
	)
		throw Error("Invalid motion data or joint count for the current model");
	const offsets = [3, ...tracks.map((t) => t.index + 3)];
	for (let i = 0; i < rows.length; i++)
		for (const k of offsets) {
			const r = rows[i];
			if (Math.abs(Math.hypot(r[k], r[k + 1], r[k + 2], r[k + 3]) - 1) > 1e-4)
				throw Error(`Invalid quaternion · frame ${i}, column ${k + 1}`);
		}
}

export function output(
	clip: Clip,
	robot: ExportModel,
	ext: string,
	upAxis = "Z",
) {
	validateClip(clip, robot);
	const { rows, tracks, times, fps } = clip;
	const names = robot.joints.map((j) => j.joint);
	if (ext === "npy") return encodeNpy(rows);
	if (ext === "csv") {
		const headers = [
			"time",
			...rootHeader,
			...names.map(csvJointHeader),
			...tracks.flatMap((_, i) =>
				rootHeader.map((s) => s.replace("root", `object${i}`)),
			),
		];
		return [
			headers.join(","),
			...rows.map((r, i) => `${times[i]},${r.join(",")}`),
		].join("\n");
	}
	const fields: Record<string, number[][] | string[]> = {
		root_pos: rows.map((r) => r.slice(0, 3)),
		root_quat: rows.map((r) => r.slice(3, 7)),
		joint_pos: rows.map((r) => r.slice(7, 7 + names.length)),
		joint_names: names,
		time: times.map((t) => [t]),
		fps: [[fps]],
	};
	if (clip.contacts) {
		fields.contacts = clip.contacts.values;
		fields.contact_names = clip.contacts.names;
		if (clip.contacts.edited)
			fields.contact_edited = clip.contacts.edited.map((v) => [Number(v)]);
	}
	for (const [key, values] of [
		["joint_vel", clip.velocity],
		["joint_effort", clip.effort],
	] as const)
		if (
			values &&
			values.length === rows.length &&
			values.every(
				(row) => row.length === names.length && row.every(Number.isFinite),
			)
		)
			fields[key] = values;
	if (tracks.length) {
		fields.object_names = tracks.map((t) => t.name);
		fields.object_pos = rows.map((r) =>
			tracks.flatMap((t) => r.slice(t.index, t.index + 3)),
		);
		fields.object_quat = rows.map((r) =>
			tracks.flatMap((t) => r.slice(t.index + 3, t.index + 7)),
		);
	}
	const metadata: Record<string, string> = {
		...viewerUnits,
		up_axis: upAxis,
		viewer_format: "zsp-motion-v1",
	};
	if (robot.bvhHierarchy) metadata.bvh_hierarchy = robot.bvhHierarchy;
	else if (robot.path === "builtin://smpl-human")
		metadata.viewer_model = "smpl";
	if (ext === "npz") {
		for (const [key, value] of Object.entries(metadata)) fields[key] = [value];
		return archive(fields);
	}
	return JSON.stringify({
		...fields,
		fps,
		time: times,
		...metadata,
	});
}
export function rpy(row: number[], i: number) {
	const e = new Euler().setFromQuaternion(
		new Quaternion().fromArray(row, i + 3),
		"ZYX",
	);
	return [e.x, e.y, e.z];
}
