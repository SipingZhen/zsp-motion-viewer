import type { Clip } from "../motion";
import type { Robot } from "../robot";

// The ordered channel list is separate from its signature: URDF traversal order may change.
export function channels(robot: {
	joints: Pick<Robot["joints"][number], "joint" | "type">[];
}) {
	return robot.joints.map((j) => JSON.stringify([j.joint, j.type]));
}
export function signature(keys: string[]) {
	return JSON.stringify([...keys].sort());
}
export function remapper(from: string[], to: string[]) {
	const indices = to.map((key) => from.indexOf(key));
	if (from.length !== to.length || indices.includes(-1))
		throw Error("Incompatible joint channels");
	const cache = new Map<Clip, Clip>();
	return (clip: Clip) => {
		if (indices.every((k, i) => k === i)) return clip;
		const previous = cache.get(clip);
		if (previous) return previous;
		const reorder = (row: number[]) => indices.map((i) => row[i]);
		const result = {
			...clip,
			order: to,
			rows: clip.rows.map((r) => [
				...r.slice(0, 7),
				...indices.map((i) => r[7 + i]),
				...r.slice(7 + indices.length),
			]),
			effort: clip.effort?.map(reorder),
			velocity: clip.velocity?.map(reorder),
		};
		cache.set(clip, result);
		return result;
	};
}
