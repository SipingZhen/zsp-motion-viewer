import { dispose, urdf, type Robot } from "./robot";
import { BuiltinAssets } from "./builtinMeshes";
import type { Clip } from "./motion";
import type { MotionInput } from "./motion/settings";

export type Demo = "g1" | "bumi" | "human";
type Clips = { clip: Clip; input?: MotionInput }[];
type Progress = (status: string) => void;

const names = { g1: "Unitree G1", bumi: "Noetix Bumi", human: "BVH" };

// Until the first foreground consumer takes ownership, keep demos out of
// the session's editable libraries, project exports and rig matching.
function createDemo(key: Demo) {
	let pending: ReturnType<typeof start> | undefined;
	let started = false;
	function start() {
		started = true;
		const controller = new AbortController();
		const { signal } = controller;
		let status = "Building robot";
		const listeners = new Set<Progress>();
		function report(value: string) {
			status = value;
			for (const listener of listeners) listener(value);
		}
		const assets = new BuiltinAssets();
		let preparation: ReturnType<BuiltinAssets["prepare"]> | undefined;
		let model: Promise<Robot> | undefined;
		let samples: Promise<Clips> | undefined;

		function prepare() {
			if (key === "human")
				return Promise.resolve({ path: "walk_demo.bvh", deferred: false });
			preparation ??= assets.prepare(key, signal, report).catch((error) => {
				// Retain the successful meshes, but let the next request fill gaps.
				preparation = undefined;
				throw error;
			});
			return preparation;
		}
		async function build(path: string) {
			signal.throwIfAborted();
			report("Building robot");
			if (key === "human") {
				const { parseBvh, buildBvhDemoText } = await import("./motion/bvh");
				signal.throwIfAborted();
				const { robot, clip } = parseBvh(path, buildBvhDemoText());
				samples = Promise.resolve([{ clip }]);
				return robot;
			}
			await assets.extractArchive(signal);
			signal.throwIfAborted();
			const robot = await urdf(assets.files, path, assets.geometries);
			robot.builtin = key;
			if (key === "g1") robot.name = names.g1;
			return robot;
		}
		function getModel(path: string) {
			model ??= build(path).catch((error) => {
				if (pending?.controller === controller) pending = undefined;
				throw error;
			});
			return model;
		}
		function clips(robot: Robot) {
			if (!samples) {
				report("Loading example motions");
				samples = import("./demo")
					.then(({ demoClips }) => demoClips(robot, signal, new Map()))
					.catch((error) => {
						samples = undefined;
						throw error;
					});
			}
			return samples;
		}
		return {
			controller,
			prepare,
			getModel,
			clips,
			listeners,
			get status() {
				return status;
			},
			clear() {
				controller.abort();
				void model?.then(
					(robot) => dispose(robot.root),
					() => {},
				);
			},
		};
	}
	async function warm() {
		if (started && !pending) return;
		pending ??= start();
		const task = pending;
		try {
			const { path, deferred } = await task.prepare();
			if (pending !== task) return;
			if (deferred) {
				performance.mark(`${key}-downloaded`);
				return;
			}
			const model = await task.getModel(path);
			if (pending !== task) return;
			await task.clips(model);
			if (pending === task) performance.mark(`${key}-ready`);
		} catch {
			// A failed background request is retried on demand, without a dialog.
		}
	}
	// A cancelled consumer must stop waiting immediately. The shared download
	// keeps running and owns the model until the whole operation succeeds.
	async function borrow(signal: AbortSignal, progress: Progress, demo = true) {
		signal.throwIfAborted();
		pending ??= start();
		const task = pending;
		const report = (status: string) => {
			if (!signal.aborted) progress(`${names[key]} · ${status}`);
		};
		report(task.status);
		task.listeners.add(report);
		let cancel: (() => void) | undefined;
		const cancelled = new Promise<never>((_, reject) => {
			cancel = () => reject(signal.reason);
			signal.addEventListener("abort", cancel, { once: true });
		});
		try {
			const { path } = await Promise.race([task.prepare(), cancelled]);
			signal.throwIfAborted();
			const model = await Promise.race([task.getModel(path), cancelled]);
			signal.throwIfAborted();
			const clips = demo
				? await Promise.race([task.clips(model), cancelled])
				: [];
			signal.throwIfAborted();
			task.controller.signal.throwIfAborted();
			return {
				model,
				clips,
				commit() {
					if (pending === task) pending = undefined;
				},
			};
		} finally {
			if (cancel) signal.removeEventListener("abort", cancel);
			task.listeners.delete(report);
		}
	}
	// Independent file/project imports already manage their own staged models.
	async function takeModel(signal: AbortSignal, progress: Progress) {
		const result = await borrow(signal, progress, false);
		result.commit();
		return result.model;
	}
	function clear() {
		pending?.clear();
		pending = undefined;
	}
	return { warm, borrow, takeModel, clear };
}

// Wait for each job to settle, then give the browser another idle period.
// The two queues keep small tool modules independent of large downloads.
function idleQueue(jobs: (() => Promise<unknown>)[]) {
	let stopped = false;
	let cancel: (() => void) | undefined;
	function next() {
		const job = jobs.shift();
		if (!job || stopped) return;
		cancel = whenIdle(() => {
			void job()
				.catch(() => {})
				.then(next);
		});
	}
	next();
	return () => {
		stopped = true;
		cancel?.();
	};
}

export function createPreload() {
	const g1 = createDemo("g1");
	const bumi = createDemo("bumi");
	const human = createDemo("human");
	let cancelModels: (() => void) | undefined;
	let cancelTools: (() => void) | undefined;
	function clear() {
		cancelModels?.();
		cancelTools?.();
		g1.clear();
		bumi.clear();
		human.clear();
	}
	function schedule() {
		cancelModels = idleQueue([g1.warm, bumi.warm]);
		cancelTools = idleQueue([
			() => import("./Analysis"),
			human.warm,
			() => import("./studio/Batch"),
			() => import("./studio/surface"),
			() => import("./terrain"),
			() => import("three/examples/jsm/loaders/OBJLoader.js"),
			() => import("three/examples/jsm/loaders/GLTFLoader.js"),
		]);
		return clear;
	}
	return { g1, bumi, human, schedule, clear };
}

// Leave a paint between mounting the welcome screen and requesting idle time.
export function whenIdle(run: () => void) {
	let idle: number | undefined;
	let timer: number | undefined;
	let frame = requestAnimationFrame(() => {
		frame = requestAnimationFrame(() => {
			if (typeof requestIdleCallback === "function")
				idle = requestIdleCallback(run, { timeout: 1200 });
			else timer = window.setTimeout(run, 50);
		});
	});
	return () => {
		cancelAnimationFrame(frame);
		if (idle !== undefined) cancelIdleCallback(idle);
		clearTimeout(timer);
	};
}
