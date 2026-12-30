import { Quaternion } from "three";
import { jointBounds, type RobotLimitConfig } from "../limits";
import { mimicDependents, type Robot } from "../robot";
import type { Clip } from "./index";
export type Change = {
	index: number;
	value: number | Quaternion;
	min?: number;
	max?: number;
	continuous?: boolean;
	periodic?: boolean;
};
export type Blend = {
	hold?: number;
	before: number;
	after: number;
	mode: string;
};
export const defaultBlend: Blend = { before: 6, after: 6, mode: "Cubic" };
export function transitionRange(count: number, frame: number, blend: Blend) {
	const end = Math.min(count - 1, frame + (blend.hold ?? 0));
	return {
		start: Math.min(frame, Math.max(1, frame - blend.before)),
		end,
		stop: Math.max(end, Math.min(count - 2, end + blend.after)),
	};
}
export function editedContacts(c: Clip, start: number, stop: number) {
	if (!c.contacts) return;
	const edited =
		c.contacts.edited?.slice() ?? Array<boolean>(c.rows.length).fill(false);
	edited.fill(true, start, stop + 1);
	return { ...c.contacts, edited };
}
export function edit(
	c: Clip,
	frame: number,
	ops: Change[],
	blend: Blend,
	robot?: Robot,
	limits?: RobotLimitConfig,
): Clip {
	const rows = c.rows.slice();
	const edited = robot?.joints.some((j) => j.mimic)
		? ops.filter((op) => op.index >= 7 && typeof op.value === "number")
		: [];
	const { start, end, stop } = transitionRange(rows.length, frame, blend);
	// The untouched boundary samples anchor both fades, even for short clips.
	const at = (i: number) => (c.times.length === rows.length ? c.times[i] : i);
	const left = at(Math.max(0, start - 1)),
		right = at(Math.min(rows.length - 1, stop + 1));
	for (let i = start; i <= stop; i++) {
		const raw =
			i < frame
				? (at(i) - left) / (at(frame) - left || 1)
				: i > end
					? (right - at(i)) / (right - at(end) || 1)
					: 1;
		const t = Math.max(0, Math.min(1, raw));
		const w = blend.mode === "Linear" ? t : t * t * (3 - 2 * t);
		const r = rows[i].slice();
		for (const {
			index: k,
			value,
			min = -Infinity,
			max = Infinity,
			continuous,
			periodic,
		} of ops) {
			if (typeof value === "number") {
				const center = c.rows[frame][k];
				let delta = Math.min(max, Math.max(min, value)) - center;
				// A narrower configured range can exclude the wrap-around path.
				const wrap = periodic && min <= -Math.PI && max >= Math.PI;
				// An angle within the principal interval describes a pose. Larger
				// targets explicitly specify a turn count and must stay unwrapped.
				if (
					continuous &&
					Math.abs(value) <= Math.PI &&
					Math.abs(delta) > Math.PI
				) {
					const arc = Math.atan2(Math.sin(delta), Math.cos(delta));
					if (wrap || (center + arc >= min && center + arc <= max)) delta = arc;
				}
				if (!delta) continue;
				if (wrap) {
					const v = r[k] + delta * w;
					r[k] = Math.atan2(Math.sin(v), Math.cos(v));
					continue;
				}
				// Do not snap already out-of-range neighbors to a limit.
				r[k] = Math.max(
					Math.min(min, r[k]),
					Math.min(Math.max(max, r[k]), r[k] + delta * w),
				);
			} else {
				const delta = value
					.clone()
					.multiply(new Quaternion().fromArray(c.rows[frame], k).invert());
				const original = new Quaternion().fromArray(r, k);
				original.slerp(delta.multiply(original), w).normalize().toArray(r, k);
			}
		}
		// Derive followers from this frame's blended, clamped master values.
		if (robot && edited.length) {
			const values = new Map(edited.map(({ index }) => [index, r[index]]));
			const derived = mimicDependents(robot, values, (j) =>
				jointBounds(robot, j, limits),
			);
			for (const { joint, value } of derived) r[joint.index] = value;
		}
		rows[i] = r;
	}
	const touchesPose = ops.some(
		(op) => op.index < (c.tracks[0]?.index ?? c.rows[0].length),
	);
	return {
		...c,
		rows,
		contacts: touchesPose ? editedContacts(c, start, stop) : c.contacts,
		velocity: undefined,
		effort: undefined,
	};
}
export function playbackWindow(
	c: Pick<Clip, "times" | "fps">,
	start: number,
	end: number,
	frame: number,
	speed: number,
) {
	// Each sample owns [t[i], t[i+1]). Only the last sample needs an estimated duration.
	const low = c.times[start];
	const high = c.times[end + 1] ?? c.times[end] + 1 / c.fps;
	const right = c.times[frame + 1] ?? high;
	const initial =
		speed > 0
			? c.times[frame]
			: right - Math.min(1e-8, (right - c.times[frame]) / 2);
	return { low, high, initial };
}
export function locate(times: number[], t: number) {
	let a = 0,
		b = times.length;
	while (a + 1 < b) {
		const i = (a + b) >> 1;
		if (times[i] <= t) a = i;
		else b = i;
	}
	return a;
}
// Local quadratic through the three nearest time samples. Differentiating
// twice using a secant on each side would bias both estimates on uneven clocks.
export function derivative(
	values: number[],
	times: number[],
	order: 1 | 2 = 1,
) {
	return values.map((v, i) => {
		const last = values.length - 1;
		if (last < 1) return 0;
		if (last === 1)
			return order === 2 ? 0 : (values[1] - values[0]) / (times[1] - times[0]);
		const k = Math.max(1, Math.min(last - 1, i));
		const left = times[k] - times[k - 1],
			right = times[k + 1] - times[k];
		const a = (values[k] - values[k - 1]) / left;
		const b = (values[k + 1] - values[k]) / right;
		if (!Number.isFinite(a) || !Number.isFinite(b)) {
			if (!Number.isFinite(v) || order === 2) return Number.NaN;
			if (i > 0 && Number.isFinite(values[i - 1]))
				return (v - values[i - 1]) / (times[i] - times[i - 1]);
			if (i < last && Number.isFinite(values[i + 1]))
				return (values[i + 1] - v) / (times[i + 1] - times[i]);
			return Number.NaN;
		}
		const curvature = (b - a) / (left + right);
		if (order === 2) return 2 * curvature;
		return a + (left + 2 * (times[i] - times[k])) * curvature;
	});
}

// Only neighbouring orientations resolve the direction of a turn that spans
// more than half a revolution over two sample intervals.
export function rootSpin(clip: Pick<Clip, "rows" | "times">) {
	const { rows, times } = clip;
	const prev = new Quaternion(),
		next = new Quaternion();
	const rates = rows.map((row, i) => {
		next.fromArray(row, 3);
		const rate = i ? prev.angleTo(next) / (times[i] - times[i - 1]) : 0;
		prev.copy(next);
		return rate;
	});
	return rates.map((rate, i) => {
		if (!i) return rates[1] ?? 0;
		if (i === rates.length - 1) return rate;
		const a = times[i] - times[i - 1],
			b = times[i + 1] - times[i];
		return (rate * b + rates[i + 1] * a) / (a + b);
	});
}
