import type { Library, Take } from "./library";

export const maxMotionMemoryBytes = 768 * 1024 * 1024;
export const maxLoadedMotions = 2500;
const heapRatioLimit = 0.72;
const minHeapHeadroomBytes = 512 * 1024 * 1024;

export type HeapMemory = {
	usedJSHeapSize: number;
	jsHeapSizeLimit: number;
};

export type MemoryCheck = {
	exceeded: boolean;
	reason: "heap" | "budget" | "count" | null;
	usedMB: number;
	limitMB: number;
};

function matrixBytes(rows?: number[][]) {
	if (!rows?.length) return 0;
	const cols = rows[0]?.length ?? 0;
	// JS number arrays carry object headers and boxed/double slots.
	return rows.length * (64 + cols * 16);
}

export function estimateTakeBytes(item: Take): number {
	let bytes =
		matrixBytes(item.clip.rows) +
		matrixBytes(item.clip.velocity) +
		matrixBytes(item.clip.effort) +
		item.clip.times.length * 16;
	const data = item.input?.data;
	if (data) {
		const shapes =
			typeof data.__shapes === "object" && data.__shapes !== null
				? (data.__shapes as Record<string, number[]>)
				: undefined;
		for (const [key, val] of Object.entries(data)) {
			if (key.startsWith("__") || val == null) continue;
			const shape = shapes?.[key];
			if (Array.isArray(shape) && shape.length) {
				const count = shape.reduce((a, b) => a * Math.max(0, b), 1);
				bytes += count * 12;
			} else if (Array.isArray(val)) {
				const cols = Array.isArray(val[0]) ? val[0].length : 1;
				bytes += val.length * (32 + cols * 12);
			}
		}
	}
	return bytes;
}

export function estimateGroupsUsage(groups: Map<string, Library>) {
	let bytes = 0;
	let motions = 0;
	for (const group of groups.values()) {
		for (let i = 1; i < group.takes.length; i++) {
			bytes += estimateTakeBytes(group.takes[i]);
			motions++;
		}
	}
	return { bytes, motions };
}

export function readHeapMemory(): HeapMemory | undefined {
	const perf = performance as Performance & { memory?: HeapMemory };
	const m = perf?.memory;
	if (
		m &&
		Number.isFinite(m.usedJSHeapSize) &&
		Number.isFinite(m.jsHeapSizeLimit) &&
		m.jsHeapSizeLimit > 0
	)
		return m;
	return undefined;
}

export function checkMemoryLimit(
	estimatedBytes: number,
	totalMotions: number,
	heap: HeapMemory | undefined = readHeapMemory(),
): MemoryCheck {
	const mb = (b: number) => Math.round(b / (1024 * 1024));
	if (
		heap &&
		(heap.usedJSHeapSize / heap.jsHeapSizeLimit >= heapRatioLimit ||
			heap.jsHeapSizeLimit - heap.usedJSHeapSize < minHeapHeadroomBytes)
	) {
		return {
			exceeded: true,
			reason: "heap",
			usedMB: mb(heap.usedJSHeapSize),
			limitMB: mb(heap.jsHeapSizeLimit),
		};
	}
	if (estimatedBytes >= maxMotionMemoryBytes) {
		return {
			exceeded: true,
			reason: "budget",
			usedMB: mb(estimatedBytes),
			limitMB: mb(maxMotionMemoryBytes),
		};
	}
	if (totalMotions >= maxLoadedMotions) {
		return {
			exceeded: true,
			reason: "count",
			usedMB: mb(heap?.usedJSHeapSize ?? estimatedBytes),
			limitMB: mb(heap?.jsHeapSizeLimit ?? maxMotionMemoryBytes),
		};
	}
	return {
		exceeded: false,
		reason: null,
		usedMB: mb(heap?.usedJSHeapSize ?? estimatedBytes),
		limitMB: mb(heap?.jsHeapSizeLimit ?? maxMotionMemoryBytes),
	};
}

export function memoryLimitNotice(
	loadedCount: number,
	skippedCount: number,
	check: MemoryCheck,
	zh: boolean,
) {
	if (check.reason === "count") {
		return zh
			? `已达到单工作区安全动作上限（${maxLoadedMotions} 个），为防止页面卡顿或崩溃，已停止导入剩余 ${skippedCount} 个动作。建议分批导入。`
			: `Reached the safe motion limit (${maxLoadedMotions}). Stopped importing the remaining ${skippedCount} motions to prevent lag or crashes. Import in smaller batches.`;
	}
	return zh
		? `内存占用接近浏览器上限（约 ${check.usedMB} MB），为防止页面崩溃，已停止导入剩余 ${skippedCount} 个动作（已保留 ${loadedCount} 个）。建议分批导入或清理部分动作。`
		: `Memory usage is approaching the browser limit (~${check.usedMB} MB). Stopped importing the remaining ${skippedCount} motions (${loadedCount} kept) to prevent a crash. Import in smaller batches or clear unused motions.`;
}
