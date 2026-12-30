import { validateBounds, type RobotLimitConfig } from "../limits";
import { Quaternion } from "three";
import { type Clip, still, validateClip } from "./index";
import type { Robot } from "../robot";
import { object, primitive, type Item } from "../scene";

import { channels, signature, remapper } from "./swap";
import { reconfigure, type Folders, type MotionInput } from "./settings";

type History = {
	clip: Clip;
	original: Clip;
	past: Clip[];
	future: Clip[];
	input?: MotionInput;
};
export type Take = History & {
	id: number;
	// null means the source was moved or deleted. Never substitute an unrelated clip.
	sourceId?: number | null;
	favorite?: boolean;
	tag?: "pass" | "review" | "reject";
	objects: Item[];
	alternate?: History;
	projectedFrom?: Clip;
};
export type Library = {
	limits?: RobotLimitConfig;
	// BVH skeleton and projected skin have distinct joint names.
	alternateLimits?: RobotLimitConfig;
	robot: Robot;
	// A skinned BVH stays in its original library, separate from native SMPL.
	skeleton?: Robot;
	takes: Take[];
	index: number;
	frame: number;
};

let nextId = 0;

export function sourceReference(t: Take, ids: Map<number, number>) {
	return t.sourceId == null ? t.sourceId : (ids.get(t.sourceId) ?? null);
}

// A fork of a built-in library gets new IDs, including the links between derived clips and their sources.
export function forkMotions(
	takes: Take[],
	clone: (item: Item, index: number) => Item,
) {
	const copies = takes.map((t) => ({
		...t,
		id: ++nextId,
		objects: t.objects.map((item) => clone(item, item.index)),
	}));
	const ids = new Map(takes.map((t, i) => [t.id, copies[i].id]));
	for (const copy of copies) copy.sourceId = sourceReference(copy, ids);
	return copies;
}

export function take(c: Clip, input?: MotionInput): Take {
	return {
		id: ++nextId,
		input,
		clip: c,
		original: c,
		past: [],
		future: [],
		objects: c.tracks.map((t) => object(t.name, primitive(), t.index)),
	};
}

export function rigKey(robot: Robot) {
	if (robot.bvhHierarchy) return `bvh:${robot.bvhHierarchy}`;
	if (robot.path === "builtin://smpl-human") return robot.path;
	return signature(channels(robot));
}

// Two models with identical channels may still have different geometry and motions.
export function modelKey(robot: Robot) {
	return robot.importOrder !== undefined
		? `${robot.format ?? "urdf"}:${robot.importOrder}`
		: (robot.builtin ?? rigKey(robot));
}

export function libraryKey(group: Library) {
	return modelKey(group.skeleton ?? group.robot);
}

export function mapHistory(h: History, map: (c: Clip) => Clip): History {
	return {
		clip: map(h.clip),
		original: map(h.original),
		past: h.past.map(map),
		future: h.future.map(map),
		input: h.input,
	};
}

export function bindRobot(
	robot: Robot,
	saved: Library | undefined,
	folders: Folders,
): Library {
	const sourceRobot = saved?.skeleton ?? saved?.robot;
	const sourceLimits = saved?.skeleton ? saved.alternateLimits : saved?.limits;
	if (sourceRobot && rigKey(sourceRobot) !== rigKey(robot))
		throw Error("Incompatible motion library");
	validateBounds(robot, sourceLimits);
	const order = channels(robot);
	const restore = remapper(sourceRobot ? channels(sourceRobot) : order, order);
	const motions =
		saved?.takes.slice(1).map((t) => {
			const base = saved.skeleton && t.alternate ? t.alternate : t;
			return reconfigure(
				{
					...t,
					...mapHistory(base, restore),
					alternate: undefined,
					projectedFrom: undefined,
				},
				robot,
				folders,
			);
		}) ?? [];
	return {
		robot,
		limits: sourceLimits,
		takes: [take(still(robot)), ...motions],
		index: saved?.index ?? 0,
		frame: saved?.frame ?? 0,
	};
}

// Keep skin-only edits and their undo history when a later BVH edit changes
// the projected pose. Unchanged rows share the new projection.
function rebaseSkin(history: History, next: Clip): History {
	const old = history.original;
	const cache = new Map<Clip, Clip>([[old, next]]);
	return mapHistory(history, (clip) => {
		const cached = cache.get(clip);
		if (cached) return cached;
		const rows = clip.rows.map((row, i) => {
			const before = old.rows[i],
				after = next.rows[i];
			if (row === before) return after;
			const result = after.map((x, k) => x + (row[k] - before[k]));
			for (const start of [3, ...clip.tracks.map((t) => t.index + 3)]) {
				new Quaternion()
					.fromArray(row, start)
					.multiply(new Quaternion().fromArray(before, start).invert())
					.multiply(new Quaternion().fromArray(after, start))
					.normalize()
					.toArray(result, start);
			}
			return result;
		});
		const updated = { ...next, rows };
		cache.set(clip, updated);
		return updated;
	});
}

async function project(
	skeleton: Robot,
	clip: Clip,
	skin: Robot,
	signal: AbortSignal,
) {
	// Long sequences must yield to the browser so Cancel can run mid-clip.
	const { retargetBvhToSmpl } = await import("./bvh");
	const chunk = 256;
	if (clip.rows.length <= chunk) return retargetBvhToSmpl(skeleton, clip, skin);
	const rows: number[][] = [];
	let result: Clip = clip;
	for (let i = 0; i < clip.rows.length; i += chunk) {
		if (i) await new Promise((r) => setTimeout(r, 0));
		signal.throwIfAborted();
		result = retargetBvhToSmpl(
			skeleton,
			{ ...clip, rows: clip.rows.slice(i, i + chunk) },
			skin,
		);
		rows.push(...result.rows);
	}
	return { ...result, rows };
}

export async function bvhView(
	t: Take,
	skeleton: Robot,
	skin: Robot | undefined,
	signal: AbortSignal,
	cachedProjection?: Clip,
): Promise<Take> {
	signal.throwIfAborted();
	const { clip, original, past, future, input } = t;
	const alternate = { clip, original, past, future, input };
	let target = t.alternate;
	if (skin && (!target || t.projectedFrom !== clip)) {
		const projection =
			cachedProjection ?? (await project(skeleton, clip, skin, signal));
		signal.throwIfAborted();
		target = target
			? rebaseSkin(target, projection)
			: { clip: projection, original: projection, past: [], future: [] };
	}
	if (!target) throw Error("Missing BVH source");
	validateClip(target.clip, skin ?? skeleton);
	return {
		...t,
		...target,
		input: target.input,
		alternate,
		projectedFrom: skin ? clip : t.projectedFrom,
		objects: t.objects.map((o, i) => ({
			...o,
			index: target.clip.tracks[i].index,
		})),
	};
}
