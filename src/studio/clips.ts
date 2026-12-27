import { Quaternion, Vector3 } from "three";
import type { Clip } from "../motion";
import { locate } from "../motion/editor";
import type { Robot } from "../robot";
import { delta, duration, preservePose } from "./quality";
import { bvhReflection, readRotation, writeRotation } from "./rotation";
import { pose } from "../robot";

export function interpolate(
	a: number[],
	b: number[],
	t: number,
	clip: Clip,
	robot: Robot,
) {
	const out = a.map((v, k) => v + (b[k] - v) * t);
	for (const offset of [3, ...clip.tracks.map((track) => track.index + 3)])
		new Quaternion()
			.fromArray(a, offset)
			.slerp(new Quaternion().fromArray(b, offset), t)
			.normalize()
			.toArray(out, offset);
	for (const j of robot.joints)
		if (j.eulerAxis === "z")
			writeRotation(
				out,
				j.index,
				readRotation(a, j.index).slerp(readRotation(b, j.index), t),
			);
		else if (j.type === "continuous")
			out[j.index] = a[j.index] + delta(a[j.index], b[j.index], true) * t;
	return out;
}
export function sample(c: Clip, time: number, robot: Robot) {
	const i = locate(c.times, time),
		next = c.times[i + 1];
	if (time <= c.times[i] || next === undefined) return c.rows[i];
	return interpolate(
		c.rows[i],
		c.rows[i + 1],
		(time - c.times[i]) / (next - c.times[i]),
		c,
		robot,
	);
}
export function referenceRow(
	a: Clip,
	b: Clip,
	robot: Robot,
	i: number,
	offset: number,
	align: boolean,
) {
	const seconds = a.times[i] + offset;
	if (seconds < 0 || seconds >= duration(b)) return;
	const row = sample(b, seconds, robot).slice();
	if (align) for (let k = 0; k < 3; k++) row[k] += a.rows[0][k] - b.rows[0][k];
	return row;
}
export function errors(
	a: Clip,
	b: Clip,
	robot: Robot,
	channel: string,
	offset: number,
	align: boolean,
) {
	const joint = robot.joints.find((j) => j.joint === channel);
	const scale = joint && joint.type !== "prismatic" ? 180 / Math.PI : 1;
	let count = 0,
		sum = 0,
		max = 0,
		peak = 0;
	const values = a.rows.map((row, i) => {
		const ref = referenceRow(a, b, robot, i, offset, align);
		if (!ref) return NaN;
		const v = joint
			? delta(
					ref[joint.index],
					row[joint.index],
					!!joint.eulerAxis || joint.type === "continuous",
				) * scale
			: Math.hypot(row[0] - ref[0], row[1] - ref[1], row[2] - ref[2]);
		if (!count || Math.abs(v) > max) {
			peak = i;
			max = Math.abs(v);
		}
		sum += v * v;
		count++;
		return v;
	});
	return {
		values,
		max,
		peak,
		count,
		rmse: Math.sqrt(sum / count),
		unit: scale === 1 ? "m" : "°",
	};
}

export function trim(clip: Clip, start: number, end: number): Clip {
	if (start < 0 || end >= clip.rows.length || end < start)
		throw Error("Invalid frame range");
	const range = <T>(a: T[]) => a.slice(start, end + 1);
	return {
		...clip,
		name: `${clip.name} [${start}–${end}]`,
		rows: range(clip.rows),
		times: range(clip.times).map((t) => t - clip.times[start]),
		velocity: clip.velocity && range(clip.velocity),
		effort: clip.effort && range(clip.effort),
		contacts: clip.contacts && {
			...clip.contacts,
			values: range(clip.contacts.values),
			edited: clip.contacts.edited && range(clip.contacts.edited),
		},
	};
}
export function join(
	a: Clip,
	b: Clip,
	robot: Robot,
	bridge: number,
	align: boolean,
): Clip {
	if (
		a.tracks.length !== b.tracks.length ||
		a.tracks.some((t, i) => t.name !== b.tracks[i].name)
	)
		throw Error("Object tracks must match");
	if (
		!Number.isInteger(bridge) ||
		bridge < 0 ||
		a.rows.length + b.rows.length + bridge > 250000
	)
		throw Error("Invalid transition or more than 250000 frames");
	const last = a.rows[a.rows.length - 1],
		first = b.rows[0];
	const poses = [0, ...a.tracks.map((t) => t.index)];
	const shifts = robot.joints.map((j) =>
		j.type === "continuous"
			? Math.round((last[j.index] - first[j.index]) / (2 * Math.PI)) *
				2 *
				Math.PI
			: 0,
	);
	const appended = b.rows.map((row) => {
		const out = row.slice();
		if (align)
			for (const index of poses)
				for (let k = 0; k < 2; k++) out[index + k] += last[k] - first[k];
		robot.joints.forEach((j, i) => {
			out[j.index] += shifts[i];
		});
		return out;
	});
	const times = a.times.slice(),
		rows = a.rows.slice();
	const begin = duration(a);
	for (let k = 0; k < bridge; k++) {
		const t = (k + 1) / (bridge + 1);
		rows.push(interpolate(last, appended[0], t * t * (3 - 2 * t), a, robot));
		times.push(begin + k / a.fps);
	}
	for (let i = 0; i < b.rows.length; i++) {
		rows.push(appended[i]);
		times.push(begin + bridge / a.fps + b.times[i]);
	}
	return {
		...a,
		name: `${a.name} + ${b.name}`,
		rows,
		times,
		fps: b.fps,
		source: "Joined",
		velocity: undefined,
		effort: undefined,
		contacts: undefined,
	};
}
function opposite(name: string) {
	return name.replace(
		/left|right|(?:^|[_-])(?:l|r)(?=[_.-]|$)|^(?:fl|fr|rl|rr)(?=_)/i,
		(s) => {
			const lower = s.toLowerCase(),
				mirror =
					lower === "left"
						? "right"
						: lower === "right"
							? "left"
							: lower.slice(0, -1) + (lower.endsWith("l") ? "r" : "l");
			return s === s.toUpperCase()
				? mirror.toUpperCase()
				: s[0] !== lower[0]
					? mirror[0].toUpperCase() + mirror.slice(1)
					: mirror;
		},
	);
}
// Mirror about the sagittal XZ plane. Revolute axes are axial vectors,
// prismatic axes are polar vectors. Match them in the robot's zero pose.
export function mirror(c: Clip, robot: Robot): Clip {
	const restore = preservePose(robot);
	try {
		pose(robot, [0, 0, 0, 0, 0, 0, 1, ...robot.joints.map(() => 0)]);
		// SMPL and many BVH rigs have local X pointing sideways, unlike G1.
		const spread = new Vector3();
		const byName = new Map(robot.joints.map((j) => [j.joint, j]));
		for (const j of robot.joints) {
			const other = byName.get(opposite(j.joint));
			if (!other || j === other) continue;
			const gap = new Vector3()
				.setFromMatrixPosition(j.node.matrixWorld)
				.sub(new Vector3().setFromMatrixPosition(other.node.matrixWorld));
			spread.add(gap.multiply(gap));
		}
		const side =
			spread.x > spread.y && spread.x > spread.z
				? 0
				: spread.z > spread.y
					? 2
					: 1;
		const reflection = new Vector3(1, 1, 1).setComponent(side, -1);
		// Compose the world Y reflection with the local reflection to keep the root rotation proper.
		const correction =
			side === 0
				? new Quaternion(0, 0, 1, 0)
				: side === 2
					? new Quaternion(1, 0, 0, 0)
					: undefined;
		const q = new Quaternion();
		const reflect = robot.bvhHierarchy
			? bvhReflection(robot, opposite)
			: undefined;
		const pairs = reflect
			? []
			: robot.joints.map((j) => {
					const name = opposite(j.joint);
					const other = byName.get(name);
					if (!other || other.type !== j.type)
						throw Error(`Missing mirror joint · ${name}`);
					const reflected = other.axis
						.clone()
						.transformDirection(other.node.matrixWorld)
						.multiply(reflection)
						.multiplyScalar(j.type === "prismatic" ? 1 : -1);
					const dot = j.axis
						.clone()
						.transformDirection(j.node.matrixWorld)
						.dot(reflected);
					if (Math.abs(dot) < 0.95)
						throw Error(`Incompatible mirror axis · ${j.joint}`);
					return { target: j.index, source: other.index, sign: Math.sign(dot) };
				});
		const rows = c.rows.map((row) => {
			const out = row.slice();
			for (const k of [0, ...c.tracks.map((t) => t.index)]) {
				out[k + 1] *= -1;
				out[k + 3] *= -1;
				out[k + 5] *= -1;
			}
			if (reflect) reflect(row, out);
			else if (correction)
				q.fromArray(out, 3).multiply(correction).toArray(out, 3);
			for (const { target, source, sign } of pairs)
				out[target] = sign * row[source];
			return out;
		});
		const ct = c.contacts;
		const order = ct?.names.map((n, i) => {
			const k = ct.names.indexOf(opposite(n));
			return k >= 0 ? k : i;
		});
		return {
			...c,
			name: `${c.name} · Mirror`,
			rows,
			source: "Mirror XZ",
			velocity: undefined,
			effort: undefined,
			contacts:
				ct && order
					? {
							...ct,
							// Paired columns trade samples; an unpaired label trades sides.
							names: ct.names.map((name, i) =>
								order[i] === i ? opposite(name) : name,
							),
							values: ct.values.map((r) => order.map((k) => r[k])),
						}
					: undefined,
		};
	} finally {
		restore();
	}
}
