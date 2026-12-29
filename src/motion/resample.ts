import { Quaternion } from "three";
import type { Clip } from "../motion";
import type { Link } from "../robot";
import { readRotation, writeRotation } from "../studio/rotation";
import { locate } from "./editor";
export type Rig = {
	joints: Pick<Link, "index" | "eulerAxis" | "type" | "joint">[];
};
export const delta = (a: number, b: number, continuous: boolean) =>
	continuous ? Math.atan2(Math.sin(b - a), Math.cos(b - a)) : b - a;
export function interpolate(
	a: number[],
	b: number[],
	t: number,
	clip: Clip,
	robot: Rig,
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
		else if (j.type === "continuous") {
			const k = j.index;
			// Outside the principal interval the values encode explicit turns.
			// Keep short-arc samples wrapped so resampling twice is stable.
			if (
				Math.abs(a[k]) <= Math.PI &&
				Math.abs(b[k]) <= Math.PI &&
				Math.abs(b[k] - a[k]) > Math.PI
			) {
				const angle = a[k] + delta(a[k], b[k], true) * t;
				out[k] = Math.atan2(Math.sin(angle), Math.cos(angle));
			}
		}
	return out;
}
export function sample(c: Clip, time: number, robot: Rig) {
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
export function frameCount(c: Clip, fps: number) {
	const span = c.times[c.times.length - 1] - c.times[0];
	return span > 0 ? Math.max(1, Math.round(span * fps)) + 1 : 1;
}
export function resample(c: Clip, robot: Rig, fps: number): Clip {
	const count = frameCount(c, fps);
	if (
		!Number.isFinite(fps) ||
		fps <= 0 ||
		!Number.isSafeInteger(count) ||
		count > 250000
	)
		throw Error("Invalid FPS or more than 250,000 frames");
	const times = Array.from({ length: count }, (_, i) => i / fps);
	// Stretch by at most half a sample interval to retain both endpoint poses.
	const first = c.times[0],
		last = c.times[c.times.length - 1];
	const source = times.map((_, i) => {
		if (i === count - 1) return last;
		const time = first + ((last - first) * i) / (count - 1);
		// A rounded-down boundary must not hold the previous contact for one more frame.
		const k = locate(c.times, time);
		const tolerance =
			8 * Number.EPSILON * Math.max(1, Math.abs(first), Math.abs(time));
		for (const key of [c.times[k], c.times[k + 1]])
			if (Math.abs(key - time) <= tolerance) return key;
		return time;
	});
	const rows = source.map((time) => sample(c, time, robot));
	const indices = source.map((time) => locate(c.times, time));
	function numeric(values?: number[][]) {
		return (
			values &&
			indices.map((k, i) => {
				const next = c.times[k + 1];
				if (next === undefined) return values[k];
				const t = (source[i] - c.times[k]) / (next - c.times[k]);
				return values[k].map((v, j) => v + (values[k + 1][j] - v) * t);
			})
		);
	}
	const contacts = c.contacts;
	return {
		...c,
		name: `${c.name.replace(/\.[^./]+$/, "")}_${fps}fps`,
		fps,
		rows,
		times,
		velocity: numeric(c.velocity),
		effort: numeric(c.effort),
		contacts: contacts && {
			...contacts,
			values: indices.map((k) => contacts.values[k]),
			edited: contacts.edited && indices.map((k) => !!contacts.edited?.[k]),
		},
	};
}
