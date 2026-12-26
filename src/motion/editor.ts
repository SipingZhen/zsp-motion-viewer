import { Quaternion } from "three";
import type { Clip } from "../motion";
export type Change = {
	index: number;
	value: number | Quaternion;
	min?: number;
	max?: number;
	continuous?: boolean;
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
export function edit(
	c: Clip,
	frame: number,
	ops: Change[],
	blend: Blend,
): Clip {
	const rows = c.rows.slice();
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
		} of ops) {
			if (typeof value === "number") {
				const center = c.rows[frame][k];
				let delta = Math.min(max, Math.max(min, value)) - center;
				// An angle within the principal interval describes a pose. Larger
				// targets explicitly specify a turn count and must stay unwrapped.
				if (
					continuous &&
					Math.abs(value) <= Math.PI &&
					Math.abs(delta) > Math.PI
				)
					delta = Math.atan2(Math.sin(delta), Math.cos(delta));
				if (!delta) continue;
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
		rows[i] = r;
	}
	return { ...c, rows, velocity: undefined, effort: undefined };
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
export function derivative(values: number[], times: number[]) {
	return values.map((_, i) => {
		const l = Math.max(0, i - 1),
			h = Math.min(values.length - 1, i + 1);
		return (values[h] - values[l]) / (times[h] - times[l] || 1);
	});
}
