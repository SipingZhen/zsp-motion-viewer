import { loadAnalysis, loadBatch, loadDemo } from "./loadModule";
import { dispose, urdf, type Robot } from "./robot";
import { BuiltinAssets } from "./builtinMeshes";
import type { Clip } from "./motion";
import type { MotionInput } from "./motion/settings";

export type Demo = "g1" | "bumi" | "human";
type Clips = { clip: Clip; input?: MotionInput }[];
type Progress = (status: string) => void;

const names = {
	g1: "Unitree G1",
	bumi: "Noetix Bumi",
	human: "BVH",
	smpl: "SMPL",
};
type HumanBuilder = (signal: AbortSignal) => Promise<Robot>;

// Until the first foreground consumer takes ownership, keep demos out of
// the session's editable libraries, project exports and rig matching.
function createDemo(key: Demo | "smpl", buildHuman?: HumanBuilder) {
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
		let motions: Promise<(robot: Robot) => Clips> | undefined;

		function fetchMotions() {
			if (key !== "g1" && key !== "bumi")
				throw Error("Unexpected motion source");
			motions ??= loadDemo()
				.then(({ fetchDemo }) => fetchDemo(key, signal))
				.catch((error) => {
					motions = undefined;
					throw error;
				});
			return motions;
		}

		function prepare() {
			if (key === "human" || key === "smpl")
				return Promise.resolve({
					path: key === "human" ? "walk_demo.bvh" : "builtin://smpl-human",
					deferred: false,
				});
			preparation ??= assets
				.prepare(key, signal, report, () => listeners.size > 0)
				.catch((error) => {
					// Retain the successful meshes, but let the next request fill gaps.
					preparation = undefined;
					throw error;
				});
			return preparation;
		}
		async function build(path: string) {
			signal.throwIfAborted();
			report("Building robot");
			if (key === "smpl") {
				if (!buildHuman) throw Error("Missing human builder");
				samples = Promise.resolve([]);
				return buildHuman(signal);
			}
			if (key === "human") {
				const { parseBvh, buildBvhDemoText } = await import("./motion/bvh");
				signal.throwIfAborted();
				const { robot, clip } = parseBvh(path, buildBvhDemoText());
				samples = Promise.resolve([{ clip }]);
				return robot;
			}
			await assets.extractArchive(signal, report);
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
				samples = fetchMotions()
					.then((bind) => {
						motions = undefined;
						return bind(robot);
					})
					.catch((error) => {
						samples = undefined;
						throw error;
					});
			}
			return samples;
		}
		return {
			controller,
			claimed: false,
			ready: undefined as { model: Robot; clips: Clips } | undefined,
			prepare,
			prefetchMotions() {
				if (!samples && (key === "g1" || key === "bumi"))
					return fetchMotions().catch(() => {});
			},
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
			const assets = task.prepare();
			// Fetch samples alongside meshes, including in download-only mode.
			const motions = task.prefetchMotions();
			const { path, deferred } = await assets;
			if (pending !== task) return;
			if (deferred) {
				await motions;
				if (pending === task) performance.mark(`${key}-downloaded`);
				return;
			}
			const model = await task.getModel(path);
			if (pending !== task) return;
			const clips = await task.clips(model);
			if (pending !== task) return;
			task.ready = { model, clips };
			if (key !== "smpl") performance.mark(`${key}-ready`);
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
		if (!task.ready) report(task.status);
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
			if (task.claimed || pending !== task)
				return borrow(signal, progress, demo);
			return {
				model,
				clips,
				commit() {
					task.claimed = true;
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
		started = false;
	}
	return {
		warm,
		borrow,
		takeModel,
		clear,
		get ready() {
			return pending?.ready;
		},
	};
}

// Wait for each job to settle, then give the browser another idle period.
function idleQueue(
	jobs: (() => Promise<unknown>)[],
	after = Promise.resolve(),
) {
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
	void after.then(next);
	return () => {
		stopped = true;
		cancel?.();
	};
}

export function createPreload(buildHuman?: HumanBuilder) {
	const g1 = createDemo("g1");
	const bumi = createDemo("bumi");
	const human = createDemo("human");
	const smpl = createDemo("smpl", buildHuman);
	const projections = new WeakMap<Robot, { source: Clip; clip: Clip }>();
	async function warmSkin() {
		if (buildHuman && human.ready) await smpl.warm();
	}
	async function projectWalk() {
		const { retargetBvhToSmpl } = await import("./motion/bvh");
		// Retargeting poses both rigs. Never touch them after a foreground
		// consumer has taken ownership or replaced the default skin.
		const skeleton = human.ready;
		const skin = smpl.ready?.model;
		if (!skeleton || !skin) return;
		const source = skeleton.clips[0].clip;
		const clip = retargetBvhToSmpl(skeleton.model, source, skin);
		projections.set(skin, { source, clip });
		performance.mark("smpl-ready");
	}
	let cancelModels: (() => void) | undefined;
	function clear() {
		cancelModels?.();
		cancelModels = undefined;
		g1.clear();
		bumi.clear();
		human.clear();
		smpl.clear();
	}
	function schedule() {
		// Start G1 immediately. A foreground selection can still borrow any
		// demo directly, even while the background queue is waiting.
		cancelModels ??= idleQueue(
			[bumi.warm, human.warm, warmSkin, projectWalk],
			g1.warm(),
		);
	}
	function projection(skin: Robot, source: Clip) {
		const cached = projections.get(skin);
		return cached?.source === source ? cached.clip : undefined;
	}
	return { g1, bumi, human, smpl, projection, schedule, clear };
}

export function warmTools(motion: boolean) {
	const analysis = [loadAnalysis, loadBatch, () => import("./studio/surface")];
	const geometry = [
		() => import("./terrain"),
		() => import("three/examples/jsm/loaders/OBJLoader.js"),
		() => import("three/examples/jsm/loaders/GLTFLoader.js"),
	];
	return idleQueue(
		motion ? [...analysis, ...geometry] : [...geometry, ...analysis],
	);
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
