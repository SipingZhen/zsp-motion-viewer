import { expect, it } from "vitest";
import type { Take } from "./library";
import {
	checkMemoryLimit,
	estimateTakeBytes,
	maxLoadedMotions,
	maxMotionMemoryBytes,
	memoryLimitNotice,
} from "./memoryBudget";

it("estimates take memory including clip rows and raw input shapes", () => {
	const item = {
		id: 1,
		clip: {
			name: "walk.npz",
			rows: Array.from({ length: 100 }, () => new Array(28).fill(0)),
			fps: 50,
			times: Array.from({ length: 100 }, (_, i) => i / 50),
			tracks: [],
			source: "walk.npz",
		},
		original: {} as Take["original"],
		past: [],
		future: [],
		objects: [],
		input: {
			name: "walk.npz",
			data: {
				qpos: [],
				targets: [],
				__shapes: { qpos: [100, 28], targets: [100, 16, 3] },
			},
		},
	} as unknown as Take;
	const bytes = estimateTakeBytes(item);
	expect(bytes).toBeGreaterThan(100_000);
});

it("triggers memory limit on heap ratio, estimated budget, or motion count", () => {
	expect(
		checkMemoryLimit(10 * 1024 * 1024, 50, {
			usedJSHeapSize: 400 * 1024 * 1024,
			jsHeapSizeLimit: 4096 * 1024 * 1024,
		}).exceeded,
	).toBe(false);

	const heapHit = checkMemoryLimit(10 * 1024 * 1024, 50, {
		usedJSHeapSize: 3100 * 1024 * 1024,
		jsHeapSizeLimit: 4096 * 1024 * 1024,
	});
	expect(heapHit.exceeded).toBe(true);
	expect(heapHit.reason).toBe("heap");

	const budgetHit = checkMemoryLimit(maxMotionMemoryBytes, 50, undefined);
	expect(budgetHit.exceeded).toBe(true);
	expect(budgetHit.reason).toBe("budget");

	const countHit = checkMemoryLimit(
		10 * 1024 * 1024,
		maxLoadedMotions,
		undefined,
	);
	expect(countHit.exceeded).toBe(true);
	expect(countHit.reason).toBe("count");

	expect(memoryLimitNotice(120, 800, heapHit, true)).toContain(
		"内存占用接近浏览器上限",
	);
	expect(memoryLimitNotice(2500, 500, countHit, false)).toContain(
		String(maxLoadedMotions),
	);
});
