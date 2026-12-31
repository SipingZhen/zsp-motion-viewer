import { Mouse, X } from "lucide-react";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Quaternion, Vector3 } from "three";
import type { CurvePreset } from "../Analysis";
import {
	dropped,
	type Files,
	indexFiles,
	isJsonMotionText,
	linkTableCsv,
	looseMeshes,
	mjcfPattern,
} from "../files";
import { initialGhosts } from "../Ghosts";
import { Inspector } from "../Inspector";
import { useLang } from "../i18n";
import { diagnostic } from "../i18n/diagnostics";
import {
	builtinJointOrder,
	jointBounds,
	pythonConfig,
	type RobotLimitConfig,
	validateBounds,
} from "../limits";
import { loadView } from "../loadView";
import type { Request } from "../Mapping";
import { type Clip, output, still, validateClip } from "../motion";
import {
	type Fields,
	isHeightfield,
	type MotionEntry,
} from "../motion/adapters";
import { type Blend, type Change, defaultBlend, edit } from "../motion/editor";
import { InvalidSeries } from "../motion/fields";
import { readMotion, runWorker } from "../motion/importer";
import {
	bindRobot,
	bvhView,
	forkMotions,
	type Library,
	libraryKey,
	mapHistory,
	modelKey,
	rigKey,
	type Take,
	take,
} from "../motion/library";
import {
	checkMemoryLimit,
	estimateGroupsUsage,
	estimateTakeBytes,
	memoryLimitNotice,
} from "../motion/memoryBudget";
import {
	defaultPair,
	identifyImport,
	modelOptions,
	robotForMotion,
} from "../motion/roster";
import {
	type Folders,
	foldersOf,
	type MotionInput,
	type Preferences,
	prepare,
	reconfigure,
	sourceMap,
	sourceOptions,
} from "../motion/settings";
import { channels, remapper } from "../motion/swap";
import { PlainExports, viewerUnits } from "../motion/units";
import { useBatch } from "../motion/useBatch";
import { createPreload, type Demo, warmTools, whenIdle } from "../preload";
import type { Probe } from "../probe";
import { ResizeHandle } from "../ResizeHandle";
import { defaults, JointPanel, MeshPreview, type Source } from "../RobotTools";
import { dispose, loadRobot, mesh, type Robot } from "../robot";
import {
	apply,
	type Item,
	links,
	type Mark,
	type MeasureMode,
	object,
	primitive,
	type Stage,
} from "../scene";
import { duplicate, pack, unpack } from "../studio/project";
import { thresholds } from "../studio/quality";
import { useStudio } from "../studio/Studio";
import { download } from "../studio/video";
import { Timeline, usePlayer } from "../Timeline";
import type { viewer } from "../view";
import { AppHeader } from "./AppHeader";
import { AppModal } from "./AppModal";
import { AppSidebar, type MotionIssue } from "./AppSidebar";
import { ViewportDock } from "./ViewportDock";
import { Welcome } from "./Welcome";

let sequence = 0;
const initialMotionBatch = 10;

function isNoticeWarning(warning: string) {
	return (
		warning === "MJCF equality constraints are not simulated." ||
		warning.startsWith("MJCF ball joint cone limit ignored:") ||
		warning.startsWith("Mimic constraint ignored:") ||
		/treated as fixed:/i.test(warning)
	);
}

export function App() {
	const { lang, t } = useLang();
	const [robot, setRobot] = useState<Robot>(),
		[takes, setTakes] = useState<Take[]>(() => [take(still())]),
		[current, switchTo] = useState(0),
		[extras, setExtras] = useState<Item[]>([]);
	const [tab, setTab] = useState("Robot"),
		[selected, choose] = useState<Item>(),
		[marks, setMarks] = useState<Mark[]>([]),
		[measure, setMeasure] = useState<MeasureMode>("off"),
		[poseDrag, setPoseDrag] = useState<"locked" | "joint" | "ik">("locked"),
		[probe, setProbe] = useState<Probe>(),
		[savedProbes, setSavedProbes] = useState<Probe[]>([]),
		[recordRequest, setRecordRequest] = useState<{
			key: number;
			name: string;
		}>(),
		[mode, setMode] = useState("Orbit");
	const probeCounter = useRef(0);
	const [meshFile, previewMesh] = useState<Source>();
	const [sliders, setSliders] = useState(true);
	const [notice, message] = useState("");
	const [bgLoad, setBgLoad] = useState<{
		done: number;
		total: number;
		name: string;
	}>();
	const bgController = useRef<AbortController | undefined>(undefined);
	const bgToken = useRef(0);
	useEffect(
		() => () => {
			bgToken.current++;
			bgController.current?.abort();
		},
		[],
	);
	const [skeleton, setSkeleton] = useState<Robot>();
	const hasBvh = !!(skeleton ?? robot)?.bvhHierarchy;
	const bvhMode = skeleton ? "skin" : "skeleton";
	const [libraries, setLibraries] = useState(new Map<string, Library>());
	const [preload] = useState(() => createPreload(buildDefaultHuman));
	useEffect(() => preload.clear, [preload]);
	const [downloads] = useState(() => new PlainExports());
	const [customHuman, setCustomHuman] = useState(false);
	const smplMeshModel = useRef<
		{ name: string; data: Fields; custom?: boolean } | undefined
	>(undefined);
	async function buildDefaultHuman(signal: AbortSignal) {
		const { loadDefaultSmplNeutral, buildSmplHuman, DEFAULT_HUMAN_NAME } =
			await import("../human");
		let model = smplMeshModel.current;
		if (!model) {
			model = await loadDefaultSmplNeutral(signal);
			// Give input and painting a turn between decoding and skin construction.
			await new Promise((resolve) => setTimeout(resolve, 0));
			signal.throwIfAborted();
			smplMeshModel.current = model;
			setCustomHuman(!!model?.custom);
		}
		signal.throwIfAborted();
		return buildSmplHuman(model?.name ?? DEFAULT_HUMAN_NAME, model?.data);
	}
	function createDefaultHuman(signal: AbortSignal) {
		return preload.smpl.takeModel(signal, () => {});
	}
	async function resetCustomHuman() {
		if (busy) return;
		const { token, signal } = beginJob();
		loading("Loading Human Model");
		try {
			const {
				clearSmplNeutral,
				buildSmplHuman,
				loadDefaultSmplNeutral,
				DEFAULT_HUMAN_NAME,
			} = await import("../human");
			await clearSmplNeutral();
			signal.throwIfAborted();
			preload.smpl.clear();
			smplMeshModel.current = undefined;
			setCustomHuman(false);
			const model = await loadDefaultSmplNeutral(signal);
			signal.throwIfAborted();
			smplMeshModel.current = model;
			const makeFresh = () =>
				buildSmplHuman(model?.name ?? DEFAULT_HUMAN_NAME, model?.data);
			const groups = sessionGroups();
			const next = new Map<string, Library>();
			for (const [k, g] of groups) {
				if (g.robot.path === "builtin://smpl-human") {
					const fresh = makeFresh();
					next.set(
						k,
						g.skeleton ? { ...g, robot: fresh } : bindRobot(fresh, g, folders),
					);
				} else next.set(k, g);
			}
			const activeGroup = activeKey ? next.get(activeKey) : undefined;
			if (activeGroup) openGroup(next, activeGroup, tab === "Motion");
			else setLibraries(next);
			message(
				lang === "zh"
					? "已清除本地自定义人体模型并恢复默认 CC0 人体"
					: "Cleared cached custom human model and restored default CC0 human",
			);
		} catch (e) {
			if (token === job.current) show(String(e));
		} finally {
			if (token === job.current) loading("");
		}
	}
	const [ghosts, setGhosts] = useState(initialGhosts);
	const [leftWidth, setLeftWidth] = useState<number>();
	const [flags, setFlags] = useState(defaults),
		[wide, expand] = useState(false),
		[desktopLeft, showLeft] = useState(true),
		[desktopRight, showRight] = useState(innerWidth > 990 || innerWidth <= 900);
	const [compact, setCompact] = useState(innerWidth <= 900);
	const [drawer, setDrawer] = useState<"left" | "right">();
	useEffect(() => {
		const media = window.matchMedia("(max-width: 900px)");
		function resize() {
			setCompact(media.matches);
			setDrawer(undefined);
		}
		media.addEventListener("change", resize);
		return () => media.removeEventListener("change", resize);
	}, []);
	const left = compact ? drawer === "left" : desktopLeft;
	const right = compact ? drawer === "right" : desktopRight;
	const [dialog, show] = useState(""),
		[warnings, warn] = useState<string[]>([]),
		[busy, loading] = useState(""),
		[drag, dragOver] = useState(false);
	const [folders, setFolders] = useState<Folders>(() => new Map());
	const [issues, setIssues] = useState<MotionIssue[]>([]);
	const [pending, ask] = useState<Request>();
	const [blend, setBlend] = useState<Blend>(defaultBlend),
		[preview, previewClip] = useState<Clip>(),
		[compare, original] = useState(false),
		[revision, refresh] = useState(0),
		[limitConfig, setLimitConfig] = useState<RobotLimitConfig>(),
		[alternateLimits, setAlternateLimits] = useState<RobotLimitConfig>(),
		[rightWidth, setRightWidth] = useState<number>();
	const file = useRef<HTMLInputElement>(null),
		folder = useRef<HTMLInputElement>(null),
		pyFile = useRef<HTMLInputElement>(null),
		host = useRef<HTMLDivElement>(null),
		view = useRef<ReturnType<typeof viewer> | null>(null);
	useEffect(() => {
		if (!notice) return;
		const timer = window.setTimeout(() => message(""), 5600);
		return () => window.clearTimeout(timer);
	}, [notice]);
	const job = useRef(0);
	const controller = useRef(new AbortController());
	const active = takes[current],
		clip = compare ? active.original : preview || active.clip;
	const p = usePlayer(clip);
	useEffect(() => {
		if (p.playing || compare || measure !== "off") {
			setPoseDrag("locked");
			previewClip(undefined);
		}
	}, [p.playing, compare, measure]);
	const robotItems = useMemo(() => (robot ? links(robot) : []), [robot]);
	const items = useMemo(
		() => [...robotItems, ...active.objects, ...extras],
		[robotItems, active.objects, extras],
	);
	const empty = items.length === 0;
	const motionWorkspace = current !== 0;
	const loadingFiles = !!busy;
	useEffect(() => {
		if (empty) preload.schedule();
		else if (!loadingFiles) return warmTools(motionWorkspace);
	}, [empty, loadingFiles, motionWorkspace, preload]);
	const activeKey = robot ? modelKey(skeleton ?? robot) : "";
	const activeKeyRef = useRef(activeKey);
	activeKeyRef.current = activeKey;
	const foldersRef = useRef(folders);
	foldersRef.current = folders;
	const limitConfigRef = useRef(limitConfig);
	limitConfigRef.current = limitConfig;
	const curves = useRef(new Map<number, CurvePreset>());
	const robotCurves = useRef(new Map<string, CurvePreset>());
	const proximity = useRef<
		ReturnType<ReturnType<typeof viewer>["getProximity"]> | undefined
	>(undefined);
	const rendered = useRef<{ stage: Stage; revision: number } | undefined>(
		undefined,
	);
	const restoreCamera = useRef<number[] | undefined>(undefined);
	const restoreSelection = useRef<((items: Item[]) => void) | undefined>(
		undefined,
	);
	const curveState = useMemo(
		() => ({
			get preset() {
				return (
					(activeKey ? robotCurves.current.get(activeKey) : undefined) ??
					curves.current.get(active.id)
				);
			},
			change: (preset: CurvePreset) => {
				curves.current.set(active.id, preset);
				if (activeKey) robotCurves.current.set(activeKey, preset);
			},
		}),
		[active.id, activeKey],
	);
	// The robot-only orbit toggle must not swallow an explicitly enabled motion drag.
	const displayFlags = useMemo(
		() => (current ? flags.filter((f) => f !== "Orbit drag") : flags),
		[flags, current],
	);
	const stage: Stage = {
		ghosts: current && ghosts.count ? ghosts : undefined,
		frame: p.frame,
		limits: limitConfig,
		curves: curveState,
		items,
		robot,
		row: clip.rows[p.frame],
		selected,
		marks,
		flags: displayFlags,
		mode,
		measure,
		poseLocked: current > 0 && (poseDrag === "locked" || p.playing || compare),
		ik: poseDrag === "ik" && !p.playing && !compare && measure === "off",
		lang,
		probe,
		clip,
	};
	function select(o?: Item) {
		p.play(false);
		choose(o);
		if (o) setTab(o.link ? "Robot" : "Scene");
	}
	function mark(m: Mark) {
		p.play(false);
		setMarks((a) => (a.length === 2 ? [m] : [...a, m]));
	}
	function placeProbe(m: Mark) {
		p.play(false);
		setSliders(false);
		setProbe((old) => ({
			id: old?.id ?? ++sequence,
			name: "Live probe",
			origin: m,
			rotation: old?.rotation ?? [0, 0, 0],
			frame: old?.frame ?? "world",
			dir: old?.dir ?? "-Z",
			includeGround: old?.includeGround ?? true,
			skipOrigin: old?.skipOrigin ?? true,
		}));
	}
	function updateProbe(patch: Partial<Probe>) {
		setProbe((old) => (old ? { ...old, ...patch } : old));
	}
	function recordProbe() {
		if (!probe) return;
		const id = ++sequence;
		const base = probe.origin.item?.name ?? "World";
		const num = ++probeCounter.current;
		const name = `Ray ${num} · ${base} ${probe.dir}`;
		const snapshot: Probe = {
			...probe,
			id,
			name,
			origin: {
				item: probe.origin.item,
				local: probe.origin.local.clone(),
			},
			rotation: [...probe.rotation] as [number, number, number],
		};
		setSavedProbes((list) => [...list, snapshot]);
		setRecordRequest({ key: id, name });
	}
	function patch(part: Partial<Take>) {
		setTakes((list) =>
			list.map((v, i) => (i === current ? { ...v, ...part } : v)),
		);
	}
	const lastEdit = useRef<
		{ result: Clip; frame: number; ops: Change[]; base: Clip } | undefined
	>(undefined);
	const previousEdit = lastEdit.current;
	function commit(c: Clip, ops?: Change[], base = active.clip) {
		lastEdit.current = ops
			? { result: c, frame: p.frame, ops, base }
			: undefined;
		previewClip(undefined);
		original(false);
		patch({
			clip: c,
			past: [...active.past.slice(-29), active.clip],
			future: [],
		});
	}
	function dragInView(o: Item, ops: Change[], finish: boolean) {
		if ((o.link || o.index >= 0) && stage.poseLocked) return;
		update(o, ops, finish);
	}
	function update(o: Item, ops: Change[], finish: boolean) {
		p.play(false);
		if (o.index < 0 && !o.link) {
			for (const op of ops) {
				if (op.value instanceof Quaternion) o.body.quaternion.copy(op.value);
				else o.body.position.setComponent(op.index + 1, op.value);
			}
			o.body.updateMatrixWorld();
			if (finish) setExtras([...extras]);
			refresh((n) => n + 1);
			return;
		}
		if (compare) return;
		if (o.link?.type === "continuous" || o.link?.eulerAxis)
			ops = ops.map((op) =>
				op.index === o.index
					? { ...op, continuous: true, periodic: !!o.link?.eulerAxis }
					: op,
			);
		const next = edit(active.clip, p.frame, ops, blend, robot, limitConfig);
		if (finish) {
			previewClip(undefined);
			if (
				next.rows[p.frame].some(
					(x, i) => Math.abs(x - active.clip.rows[p.frame][i]) > 1e-10,
				)
			)
				commit(next, ops);
		} else previewClip(next);
	}
	function history(back: boolean) {
		const src = back ? active.past : active.future;
		const target = src.at(-1);
		if (!target) return;
		p.play(false);
		original(false);
		previewClip(undefined);
		patch({
			clip: target,
			past: back ? src.slice(0, -1) : [...active.past, active.clip],
			future: back ? [...active.future, active.clip] : src.slice(0, -1),
		});
	}
	function activate(i: number, at = 0) {
		lastEdit.current = undefined;
		setRecordRequest(undefined);
		setSliders(i === 0);
		setPoseDrag("locked");
		setBlend((b) => ({ ...b, hold: 0 }));
		switchTo(i);
		p.reset(at);
		previewClip(undefined);
		original(false);
		choose(undefined);
		setMeasuresOff();
	}
	function setMeasuresOff() {
		setMarks([]);
		setMeasure("off");
		setProbe(undefined);
	}
	function modal(name: string) {
		p.play(false);
		show(name);
	}
	function changeSettings(scope: string | null, values: Preferences) {
		if (!robot) return;
		const next = new Map(folders);
		if (scope !== null) {
			if (Object.keys(values).length) next.set(scope, values);
			else next.delete(scope);
		}
		try {
			const updated = takes.map((t) => {
				if (scope === null)
					return t === active ? reconfigure(t, robot, next, values) : t;
				return t.input && foldersOf(t.input.name).includes(scope)
					? reconfigure(t, robot, next)
					: t;
			});
			p.play(false);
			previewClip(undefined);
			setTakes(updated);
			setFolders(next);
		} catch (e) {
			message(`Settings unchanged · ${String(e)}`);
		}
	}
	function mapFields(name: string, d: Fields, input?: MotionInput) {
		if (!robot) return;
		p.play(false);
		ask({
			name,
			d,
			robot,
			options: input?.applied ?? sourceOptions(name, d, robot, folders),
			initialMap: input && sourceMap(input, robot),
			configuredOrder: limitConfig?.jointOrder,
			done: (manual) => {
				if (manual) {
					const result = prepare(name, d, robot, folders, manual);
					const added = take(
						input ? { ...result.clip, name: `${name} (mapped)` } : result.clip,
						result.input,
					);
					if (skeleton) {
						// A manually mapped SMPL clip has no inverse BVH retargeting.
						const groups = sessionGroups();
						const existing = groups.get(rigKey(robot));
						if (existing) {
							openGroup(
								groups,
								{
									...existing,
									takes: [...existing.takes, added],
									index: existing.takes.length,
									frame: 0,
								},
								true,
							);
						} else {
							const { token, signal } = beginJob();
							loading("Loading Human Model");
							void createDefaultHuman(signal)
								.then((fresh) => {
									if (token !== job.current) {
										dispose(fresh.root);
										return;
									}
									const group = bindRobot(fresh, undefined, folders);
									openGroup(
										groups,
										{
											...group,
											takes: [...group.takes, added],
											index: group.takes.length,
											frame: 0,
										},
										true,
									);
								})
								.catch((e) => {
									if (token === job.current) show(String(e));
								})
								.finally(() => {
									if (token === job.current) loading("");
								});
						}
					} else {
						setTakes((list) => [...list, added]);
						activate(takes.length);
					}
					setIssues((old) => old.filter((issue) => issue.data !== d));
				}
				ask(undefined);
			},
		});
	}
	function sessionGroups() {
		const groups = new Map(libraries);
		if (robot) {
			const activeGroup = {
				limits: limitConfig,
				alternateLimits,
				robot,
				skeleton,
				takes,
				index: current,
				frame: p.frame,
			};
			groups.set(libraryKey(activeGroup), activeGroup);
		}
		return groups;
	}
	function openGroup(
		groups: Map<string, Library>,
		group: Library,
		motionTab: boolean,
		restoring = false,
	) {
		const shelf = new Map(groups);
		shelf.delete(libraryKey(group));

		const index = Math.min(group.index, group.takes.length - 1);
		let noticeMsg = "";
		const list = group.takes.map((t) => {
			if (!t.input || restoring) return t;
			try {
				return reconfigure(t, group.robot, folders);
			} catch (e) {
				noticeMsg ||= `Settings unchanged · ${String(e)}`;
				return t;
			}
		});
		setLibraries(shelf);
		setSkeleton(group.skeleton);
		setLimitConfig(group.limits);
		setAlternateLimits(group.alternateLimits);
		setRecordRequest(undefined);
		if (robot !== group.robot) {
			setRobot(group.robot);
			setGhosts(initialGhosts);
			probeCounter.current = 0;
			setSavedProbes([]);
			expand(false);
			setMode("Orbit");
			warn(group.robot.warnings);
		}
		setTakes(list);
		activate(index, Math.min(group.frame, list[index].clip.rows.length - 1));
		setTab(motionTab ? "Motion" : "Robot");
		message(noticeMsg);
	}
	function openMesh(src: Source) {
		p.play(false);
		previewMesh(src);
	}
	function toggle(layer: string) {
		setFlags((old) =>
			old.includes(layer) ? old.filter((k) => k !== layer) : [...old, layer],
		);
	}
	function cancelBgLoad(notify = false) {
		const prev = bgLoad;
		bgToken.current++;
		bgController.current?.abort();
		bgController.current = undefined;
		setBgLoad(undefined);
		if (notify && prev)
			message(
				lang === "zh"
					? `已停止后台加载（已载入 ${prev.done} / ${prev.total} 个动作）`
					: `Stopped background loading (${prev.done} / ${prev.total} motions loaded)`,
			);
	}
	function beginJob() {
		cancelBgLoad();
		const token = ++job.current;
		controller.current.abort();
		controller.current = new AbortController();
		p.play(false);
		return { token, signal: controller.current.signal };
	}
	function cancelJob() {
		job.current++;
		controller.current.abort();
		loading("");
	}
	async function switchBvhMode(nextMode: "skeleton" | "skin") {
		if (nextMode === bvhMode || !hasBvh || !robot || busy) return;
		const { token, signal } = beginJob();
		loading(
			nextMode === "skin"
				? "Retargeting BVH to skinned human"
				: "Switching to BVH skeleton",
		);
		const source = skeleton ?? robot;
		let skin: Robot | undefined;
		try {
			if (nextMode === "skin") skin = await createDefaultHuman(signal);
			signal.throwIfAborted();
			const target = skin ?? source;
			validateBounds(target, alternateLimits);
			const converted: Take[] = [];
			for (const t of takes) {
				const cached = skin && preload.projection(skin, t.clip);
				converted.push(await bvhView(t, source, skin, signal, cached));
				// Let the Cancel button run between clips in a long conversion.
				if (converted.length < takes.length)
					await new Promise((r) => setTimeout(r, 0));
				signal.throwIfAborted();
			}
			const index = Math.max(
				0,
				converted.findIndex((t) => t.id === active.id),
			);
			openGroup(
				sessionGroups(),
				{
					robot: target,
					limits: alternateLimits,
					alternateLimits: limitConfig,
					skeleton: skin ? source : undefined,
					takes: converted,
					index,
					frame: p.frame,
				},
				tab === "Motion",
			);
		} catch (e) {
			if (skin) dispose(skin.root);
			if (token === job.current) show(`BVH switch failed · ${String(e)}`);
		} finally {
			if (token === job.current) loading("");
		}
	}
	function reset() {
		cancelBgLoad();
		preload.clear();
		setGhosts(initialGhosts);
		studio.close();
		curves.current.clear();
		robotCurves.current.clear();
		view.current?.stopRecording();
		downloads.clear();
		for (const library of sessionGroups().values())
			for (const t of library.takes)
				for (const obj of t.objects) dispose(obj.body);
		setLibraries(new Map());
		setSkeleton(undefined);
		setRobot(undefined);
		setLimitConfig(undefined);
		setAlternateLimits(undefined);
		probeCounter.current = 0;
		setSavedProbes([]);
		setRecordRequest(undefined);
		warn([]);
		message("");
		setTab("Robot");
		setTakes([take(still())]);
		activate(0);
		setFolders(new Map());
		setIssues([]);
		for (const e of extras) dispose(e.body);
		setExtras([]);
		expand(false);
		setMode("Orbit");
		p.speedTo(1);
		p.repeat(true);
		setFlags(defaults);
		show("");
		setBlend(defaultBlend);
	}
	const callbacks = useRef({
		select,
		mark,
		drag: dragInView,
		placeProbe,
		updateProbe,
	});
	callbacks.current = {
		select,
		mark,
		drag: dragInView,
		placeProbe,
		updateProbe,
	};
	const [renderer, ready] = useState<typeof import("../view")>();
	useEffect(() => {
		if (renderer) return;
		let alive = true;
		const loadRenderer = () =>
			loadView()
				.then((m) => {
					if (alive) ready(m);
				})
				.catch((e) => {
					if (alive) show(String(e));
				});
		// Let the welcome page paint before initializing its decorative 3D grid.
		const cancel = empty ? whenIdle(loadRenderer) : undefined;
		if (!empty) void loadRenderer();
		return () => {
			alive = false;
			cancel?.();
		};
	}, [empty, renderer]);
	useLayoutEffect(() => {
		if (!host.current || !renderer) return;
		try {
			rendered.current = undefined;
			view.current = renderer.viewer(host.current, {
				select: (x) => callbacks.current.select(x),
				mark: (m) => callbacks.current.mark(m),
				drag: (...args) => callbacks.current.drag(...args),
				placeProbe: (m) => callbacks.current.placeProbe(m),
				updateProbe: (patch) => callbacks.current.updateProbe(patch),
			});
		} catch (e) {
			show(`WebGL unavailable · ${String(e)}`);
		}
		return () => view.current?.dispose();
	}, [renderer]);
	useLayoutEffect(() => {
		if (view.current && restoreCamera.current) {
			view.current.setProximity(proximity.current);
			proximity.current = undefined;
		}
		// Progress updates during scans should not redraw a stationary scene.
		const last = rendered.current;
		if (
			view.current &&
			(!last ||
				last.revision !== revision ||
				restoreCamera.current ||
				(Object.keys({ ...last.stage, ...stage }) as (keyof Stage)[]).some(
					(key) => last.stage[key] !== stage[key],
				))
		) {
			view.current.update(stage);
			rendered.current = { stage, revision };
		}
		if (restoreCamera.current && view.current) {
			view.current.setCamera(restoreCamera.current);
			restoreCamera.current = undefined;
		}
		if (restoreSelection.current) {
			restoreSelection.current(items);
			restoreSelection.current = undefined;
		}
	});
	const retained = useRef(new Set<Robot>());
	useEffect(() => {
		const models = new Set<Robot>();
		if (robot) models.add(robot);
		if (skeleton) models.add(skeleton);
		for (const entry of libraries.values()) {
			models.add(entry.robot);
			if (entry.skeleton) models.add(entry.skeleton);
		}
		for (const old of retained.current) if (!models.has(old)) dispose(old.root);
		retained.current = models;
	}, [robot, skeleton, libraries]);
	useEffect(() => {
		function keys(e: KeyboardEvent) {
			if (e.key === "Escape") {
				if (meshFile) previewMesh(undefined);
				else if (pending) pending.done();
				else if (busy) cancelJob();
				else {
					show("");
					expand(false);
					setMeasuresOff();
				}
				return;
			}
			if (
				meshFile ||
				dialog ||
				pending ||
				busy ||
				e.target instanceof HTMLInputElement ||
				e.target instanceof HTMLSelectElement
			)
				return;
			if (e.code === "Space") {
				e.preventDefault();
				(studio.otherPlayer ?? p).toggle();
			}
			const player = studio.otherPlayer ?? p;
			if (!e.shiftKey && e.key === "ArrowLeft") player.seek(player.frame - 1);
			if (!e.shiftKey && e.key === "ArrowRight") player.seek(player.frame + 1);
			if (
				e.key.toLowerCase() === "f" &&
				!e.ctrlKey &&
				!e.metaKey &&
				!e.altKey
			) {
				e.preventDefault();
				view.current?.focus(selected);
			}
			if (e.key === "Home" && !e.ctrlKey && !e.metaKey && !e.altKey) {
				e.preventDefault();
				view.current?.focus();
			}
			if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "z") {
				e.preventDefault();
				history(!e.shiftKey);
			}
		}
		const pause = () => (studio.otherPlayer ?? p).play(false);
		window.addEventListener("keydown", keys);
		window.addEventListener("blur", pause);
		return () => {
			window.removeEventListener("keydown", keys);
			window.removeEventListener("blur", pause);
		};
	});
	const open = () => file.current?.click(),
		openFolder = () => folder.current?.click();
	async function load(source: Files | DataTransfer, demo?: Demo) {
		if (busy) return;
		const { token, signal } = beginJob();
		if (!demo) loading("Reading local files");
		const errors: string[] = [];
		const groups = sessionGroups();
		const staged = new Set<Robot>();
		const objects: Item[] = [];
		let committedObjects = false;
		const added = new Set<string>();
		let primary: string | undefined;
		let fallback: string | undefined;
		function register(model: Robot, replace = false) {
			staged.add(model);
			const key = modelKey(model);
			const saved = groups.get(key);
			const group =
				replace || !saved ? bindRobot(model, saved, folders) : saved;
			groups.set(key, group);
			fallback ??= key;
			return group;
		}
		async function append(group: Library, motion: Take) {
			let item = motion;
			if (group.skeleton)
				item = await bvhView(motion, group.skeleton, group.robot, signal);
			validateClip(item.clip, group.robot);
			const key = libraryKey(group);
			primary ??= key;
			const first = !added.has(key);
			added.add(key);
			const updated = {
				...group,
				takes: [...group.takes, item],
				index: first ? group.takes.length : group.index,
				frame: 0,
			};
			groups.set(key, updated);
			return updated;
		}
		function publish(group: Library, motionTab: boolean) {
			signal.throwIfAborted();
			openGroup(groups, group, motionTab);
			for (const g of groups.values()) {
				staged.delete(g.robot);
				if (g.skeleton) staged.delete(g.skeleton);
			}
		}
		try {
			// Directory traversal is part of the cancellable import. A late drop
			// must not publish the session captured before a newer import.
			let files: Files;
			try {
				files = source instanceof Map ? source : await dropped(source, signal);
			} catch {
				if (!signal.aborted) modal("Cannot read directory. Try Open folder.");
				return;
			}
			signal.throwIfAborted();
			if (files.size === 1) {
				const project = [...files.values()][0];
				if (/\.zspmotion$/i.test(project.name)) {
					await restoreProject(project, signal);
					return;
				}
			}
			const paths = [...files.keys()].sort();
			const robots = paths.filter((n) => /\.urdf$/i.test(n));
			if (paths.some((p) => mjcfPattern.test(p))) {
				const { mjcfEntries } = await import("../mjcfXml");
				robots.push(...(await mjcfEntries(files, paths, signal)));
				signal.throwIfAborted();
			}
			const candidates = robots.map((path) => ({ path }));
			let bot = robot;
			if (demo) {
				const saved = groups.get(demo);
				if (saved) {
					publish(saved, true);
					return;
				}
				const { group, commit } = await loadDemo(demo, signal);
				groups.set(libraryKey(group), group);
				publish(group, true);
				commit();
				return;
			}
			const imported: Robot[] = [];
			for (const path of robots) {
				loading(`${mjcfPattern.test(path) ? "MJCF" : "URDF"} · ${path}`);
				try {
					const model = await loadRobot(files, path);
					staged.add(model);
					signal.throwIfAborted();
					await identifyImport(model, groups);
					signal.throwIfAborted();
					const key = modelKey(model);
					const previous = groups.get(key);
					// Keep the compatible G1/Bumi playback position without sharing editable objects or IDs.
					const compatible =
						!previous &&
						[...groups.values()].find(
							(g) => g.robot.builtin && rigKey(g.robot) === rigKey(model),
						);
					if (compatible) {
						const group = bindRobot(model, compatible, folders);
						group.takes = forkMotions(group.takes, duplicate);
						groups.set(key, group);
					} else register(model, true);
					imported.push(model);
					errors.push(
						...model.warnings
							.filter((w) => !isNoticeWarning(w))
							.map((w) => `${path} · ${w}`),
					);
				} catch (error) {
					signal.throwIfAborted();
					errors.push(`${path} · ${String(error)}`);
				}
			}
			if (imported.length) bot = imported[0];
			const bvhs = paths.filter((n) => /\.bvh$/i.test(n));
			const motions = paths.filter(
				(n) =>
					/\.(npz|npy|csv|tsv|json|jsonl|ndjson|pkl|joblib|pt|pth|motion|txt)$/i.test(
						n,
					) &&
					!(
						/\.json$/i.test(n) &&
						robots.length &&
						/(^|\/)(config|package|metadata|.*_config)\.json$/i.test(n)
					),
			);
			const pyConfigs = paths.filter((n) => /\.py$/i.test(n));
			const configs = new Map<string, string>();
			for (const name of pyConfigs) {
				signal.throwIfAborted();
				const file = files.get(name);
				if (file) configs.set(name, await file.text());
				signal.throwIfAborted();
			}
			signal.throwIfAborted();
			// Apply the model's configuration before decoding any sibling motions.
			const configured = new Map<Robot, ReturnType<typeof pythonConfig>>();
			function configure(model: Robot) {
				if (!configs.size || configured.has(model)) return;
				const key = modelKey(model);
				const group = groups.get(key);
				if (!group) return;
				const local =
					candidates.length > 1
						? new Map(
								[...configs].filter(
									([path]) =>
										!path.includes("/") || !!robotForMotion(path, [model]),
								),
							)
						: configs;
				try {
					const applied = pythonConfig(local, model, group.limits);
					configured.set(model, applied);
					if (applied) groups.set(key, { ...group, limits: applied });
				} catch (e) {
					configured.set(model, undefined);
					errors.push(String(e));
				}
			}
			if (imported.length) {
				for (const model of imported) configure(model);
			} else if (bot) configure(bot);
			const sdfs = paths.filter((n) => /\.sdf$/i.test(n));
			const usedMeshes = new Set<string>([
				...imported.flatMap((m) => [...(m.usedMeshes ?? [])]),
			]);
			for (const path of sdfs) {
				signal.throwIfAborted();
				loading(`Opening ${path}`);
				try {
					const geo = await (await import("../terrain")).loadSdf(
						files,
						path,
						usedMeshes,
					);
					if (token !== job.current) {
						dispose(geo);
						return;
					}
					objects.push(object(path.split("/").pop() || path, geo, -1));
				} catch (e) {
					errors.push(`${path} · ${String(e)}`);
				}
			}
			// Spare copies inside a robot package are not scene objects. They would
			// sit on the world origin, which is the robot's feet.
			const assets = looseMeshes(paths, usedMeshes, robots.length);
			for (const path of assets) {
				signal.throwIfAborted();
				loading(`Opening ${path}`);
				try {
					const dependencies = new Set<string>();
					const geo = await mesh(files, path, dependencies);
					if (token !== job.current) {
						dispose(geo);
						return;
					}
					objects.push(object(path, geo, -1, { files, path, dependencies }));
				} catch (e) {
					errors.push(`${path} · ${String(e)}`);
				}
			}
			const failed: MotionIssue[] = [];
			const unusedColumns: string[] = [];
			let robotModel =
				bot && !bot.bvhHierarchy && bot.path !== "builtin://smpl-human"
					? bot
					: undefined;
			let humanModel = groups.get("builtin://smpl-human")?.robot;
			let pendingModel:
				| { name: string; data: Fields; bytes: Uint8Array }
				| undefined;
			for (const [i, name] of bvhs.entries()) {
				signal.throwIfAborted();
				loading(`BVH ${i + 1} / ${bvhs.length} · ${name}`);
				try {
					const f = files.get(name);
					if (!f) continue;
					const parsed = await (await import("../motion/bvh")).readBvh(
						name,
						f,
						signal,
					);
					await append(register(parsed.robot), take(parsed.clip));
				} catch (e) {
					failed.push({ id: sequence++, name, error: String(e) });
				}
			}
			let motionCount = motions.length;
			const usage = estimateGroupsUsage(groups);
			let bgQueue:
				| { remaining: string[]; done: number; total: number }
				| undefined;
			async function processMotionFile(
				path: string,
				runSignal: AbortSignal,
				opts: {
					onTake: (group: Library, motion: Take) => Promise<void>;
					onFail: (issue: MotionIssue) => void;
					onObject: (item: Item) => void;
					onUnused: (text: string) => void;
					onStatus: (text: string) => void;
					allowPendingHuman: boolean;
				},
			) {
				const file = files.get(path);
				if (!file) return false;
				if (
					(/\.csv$/i.test(path) &&
						linkTableCsv(await file.slice(0, 4096).text())) ||
					(/\.txt$/i.test(path) &&
						!isJsonMotionText(await file.slice(0, 4096).text()))
				) {
					motionCount--;
					return false;
				}
				// Include failed models in the lookup so their motions never silently
				// fall through to another robot with similarly named joints.
				const owner = robotForMotion(path, candidates);
				const target = owner
					? imported.find((m) => m.path === owner.path)
					: robotModel;
				let entries: MotionEntry[];
				try {
					entries = await readMotion(file, runSignal);
					if (/\.(csv|npy)$/i.test(path) && (await downloads.matches(file))) {
						for (const { fields } of entries)
							Object.assign(fields, viewerUnits);
					} else if (
						entries.length === 1 &&
						isHeightfield(path, entries[0].fields, target?.joints.length ?? 29)
					) {
						motionCount--;
						const { heightfieldFromGrid } = await import("../terrain");
						runSignal.throwIfAborted();
						const geo = heightfieldFromGrid(entries[0].fields.motion);
						opts.onObject(object(path.split("/").pop() || path, geo, -1));
						return false;
					}
				} catch (e) {
					opts.onFail({ id: sequence++, name: path, error: String(e) });
					return false;
				}
				let addedAny = false;
				for (const { fields: d, label, error } of entries) {
					runSignal.throwIfAborted();
					const name = label
						? path.replace(
								/\.[^.]+$/,
								(ext) => ` · ${label.replace(/[\\/]/g, "_")}${ext}`,
							)
						: path;
					if (error) {
						opts.onFail({ id: sequence++, name, error });
						continue;
					}
					try {
						const { buildSmplHuman, convertSmplMotion, isSmplHumanData } =
							await import("../human");
						const { isOfficialSmplModelFile } = await import("../humanMesh");
						runSignal.throwIfAborted();
						if (isOfficialSmplModelFile(d)) {
							if (!opts.allowPendingHuman) continue;
							const modelName = path.split("/").pop() || "SMPL_NEUTRAL";
							const bytes = new Uint8Array(await file.arrayBuffer());
							runSignal.throwIfAborted();
							humanModel = buildSmplHuman(modelName, d);
							register(humanModel, true);
							pendingModel = { name: modelName, data: d, bytes };
							continue;
						}
						const exported = String(d.viewer_format) === "zsp-motion-v1";
						const nativeHuman = exported && String(d.viewer_model) === "smpl";
						if (exported && d.bvh_hierarchy) {
							const structure = String(d.bvh_hierarchy);
							const native = (await import("../motion/bvh")).readBvhSkeleton(
								name,
								structure,
							);
							const group = register(native);
							const result = prepare(name, d, native, foldersRef.current);
							await opts.onTake(group, take(result.clip));
							addedAny = true;
						} else if (nativeHuman || isSmplHumanData(d)) {
							if (!humanModel) {
								opts.onStatus("Loading Human Model");
								humanModel = await createDefaultHuman(runSignal);
							}
							const group = register(humanModel);
							const clip = nativeHuman
								? prepare(name, d, humanModel, foldersRef.current).clip
								: convertSmplMotion(name, d, humanModel);
							await opts.onTake(
								group,
								take({ ...clip, order: channels(humanModel) }),
							);
							addedAny = true;
						} else {
							if (owner && !target)
								throw Error(`Could not load robot: ${owner.path}`);
							if (!robotModel) {
								robotModel =
									groups.get("g1")?.robot ??
									(await preload.g1.takeModel(runSignal, opts.onStatus));
								staged.add(robotModel);
								runSignal.throwIfAborted();
								// An existing compatible robot can have a different traversal order.
								robotModel = register(robotModel).robot;
							}
							const model = target ?? robotModel;
							configure(model);
							const group = register(model);
							const key = modelKey(model);
							const order =
								group.limits?.jointOrder ??
								(key === activeKeyRef.current
									? limitConfigRef.current?.jointOrder
									: undefined);
							const result = prepare(
								name,
								d,
								group.robot,
								foldersRef.current,
								undefined,
								order,
							);
							await opts.onTake(group, take(result.clip, result.input));
							addedAny = true;
							if (result.input.unused.length)
								opts.onUnused(
									`${name} · ${result.input.unused.length} ${t("unused columns")} · ${result.input.unused.join(", ")}`,
								);
						}
					} catch (e) {
						const err = String(e);
						opts.onFail({
							id: sequence++,
							name,
							data: e instanceof InvalidSeries ? undefined : d,
							error: err,
						});
					}
				}
				return addedAny;
			}

			let nextMotion = 0;
			let foregroundLoaded = 0;
			for (const [i, path] of motions.entries()) {
				signal.throwIfAborted();
				if (i > 0 || usage.motions > 0) {
					const mem = checkMemoryLimit(usage.bytes, usage.motions);
					if (mem.exceeded) {
						const skipped = motions.length - i;
						const warning = memoryLimitNotice(
							usage.motions,
							skipped,
							mem,
							lang === "zh",
						);
						errors.push(warning);
						message(warning);
						break;
					}
				}
				loading(`Motion ${i + 1} / ${motions.length} · ${path}`);
				const ok = await processMotionFile(path, signal, {
					onTake: async (group, motion) => {
						await append(group, motion);
						usage.bytes += estimateTakeBytes(motion);
						usage.motions++;
					},
					onFail: (issue) => failed.push(issue),
					onObject: (item) => objects.push(item),
					onUnused: (text) => unusedColumns.push(text),
					onStatus: loading,
					allowPendingHuman: true,
				});
				nextMotion = i + 1;
				if (ok) foregroundLoaded++;
				if (
					nextMotion >= initialMotionBatch &&
					nextMotion < motions.length &&
					(bot ||
						robotModel ||
						primary ||
						foregroundLoaded > 0 ||
						failed.length)
				) {
					bgQueue = {
						remaining: motions.slice(nextMotion),
						done: nextMotion,
						total: motions.length,
					};
					break;
				}
			}
			signal.throwIfAborted();
			const selectedKey =
				imported.length && bot
					? modelKey(bot)
					: (primary ??
						(pendingModel
							? "builtin://smpl-human"
							: robot
								? undefined
								: fallback));
			const group = selectedKey ? groups.get(selectedKey) : undefined;
			if (group) {
				bot = group.robot;
				if (
					studio.multiActive &&
					imported.length &&
					!failed.length &&
					!pyConfigs.length
				) {
					const pair = defaultPair(modelOptions(groups));
					if (pair.every((key) => groups.has(key))) {
						displayPair(groups, pair);
						for (const entry of groups.values()) staged.delete(entry.robot);
					} else {
						publish(group, true);
						studio.close();
					}
				} else {
					publish(group, added.has(libraryKey(group)) || !!failed.length);
					if (
						studio.multiActive &&
						(failed.length || libraryKey(group) !== activeKey)
					)
						studio.close();
				}
			}
			if (pendingModel) {
				const { name, data, bytes } = pendingModel;
				preload.smpl.clear();
				smplMeshModel.current = { name, data, custom: true };
				setCustomHuman(true);
				void import("../human").then((m) => m.saveSmplNeutral(name, bytes));
				message(
					`${lang === "zh" ? "已仅保存在当前浏览器本地（请遵守该模型许可条款）" : "Saved locally in this browser only (follow its upstream license)"} · ${name}`,
				);
			}
			if (objects.length) {
				committedObjects = true;
				setExtras((list) => [...list, ...objects]);
				if (!motionCount && !bvhs.length && !robots.length) {
					choose(objects[0]);
					setTab("Scene");
				}
			}
			if (unusedColumns.length) message(unusedColumns[0]);
			if (failed.length) {
				if (!bot && !objects.length)
					errors.push(...failed.map((f) => `${f.name} · ${f.error}`));
				setIssues((old) => [...old, ...failed]);
				setTab("Motion");
				message(
					failed.length === 1
						? `${failed[0].name} · ${failed[0].error}`
						: lang === "zh"
							? `有 ${failed.length} 个动作未载入，请查看动作面板。`
							: `${failed.length} motions need attention in the Motion tab.`,
				);
			}
			if (pyConfigs.length) {
				if (!bot) {
					if (!robots.length && !assets.length && !motionCount)
						errors.push(
							"Load a robot model first, then open an Isaac Lab .py config file to apply joint order and limits.",
						);
				} else {
					const applied = configured.get(bot);
					if (applied) {
						setLimitConfig(applied);
						if (!failed.length) {
							const detail = [
								applied.jointOrder ? t("Joint order") : "",
								applied.orderConflict
									? t("Conflicting joint orders ignored")
									: "",
								applied.joints.size ? `${applied.joints.size} joints` : "",
								applied.softJointPosLimitFactor !== undefined
									? `soft factor ${applied.softJointPosLimitFactor}`
									: "",
							]
								.filter(Boolean)
								.join(" · ");
							message(`Applied config from ${applied.source} (${detail})`);
						}
					} else if (!robots.length && !assets.length && !motionCount) {
						message(
							`No matching joint order or limits found in ${pyConfigs[0].split("/").pop()}.`,
						);
					}
				}
			}
			if (
				!robots.length &&
				!assets.length &&
				!sdfs.length &&
				!objects.length &&
				!bvhs.length &&
				!motionCount &&
				!pyConfigs.length
			)
				errors.push(
					"Choose a URDF/MJCF XML/SDF folder, STL, DAE, OBJ, GLB, GLTF, CSV, TSV, JSON, JSONL, NPZ, NPY, PKL, JOBLIB, PT, MOTION, BVH or Isaac Lab .py config file.",
				);
			if (bgQueue && token === job.current) {
				const { remaining, done: startDone, total } = bgQueue;
				const bgAbort = new AbortController();
				bgController.current = bgAbort;
				const myBg = ++bgToken.current;
				setBgLoad({ done: startDone, total, name: remaining[0] });
				void (async () => {
					const pendingTakes = new Map<string, Take[]>();
					const pendingFailed: MotionIssue[] = [];
					const pendingObjects: Item[] = [];
					let pendingCount = 0;
					let totalBgFailed = 0;
					let bgMemoryWarning = "";
					let done = startDone;
					let lastFlush = performance.now();
					function flush() {
						if (
							!pendingTakes.size &&
							!pendingFailed.length &&
							!pendingObjects.length
						)
							return;
						const activeBatch = pendingTakes.get(activeKeyRef.current);
						if (activeBatch?.length) {
							const copy = activeBatch.slice();
							setTakes((prev) => [...prev, ...copy]);
							pendingTakes.delete(activeKeyRef.current);
						}
						if (pendingTakes.size) {
							const parked = new Map(pendingTakes);
							setLibraries((prev) => {
								const next = new Map(prev);
								for (const [key, list] of parked) {
									const entry = next.get(key);
									if (entry)
										next.set(key, {
											...entry,
											takes: [...entry.takes, ...list],
										});
								}
								return next;
							});
							pendingTakes.clear();
						}
						if (pendingFailed.length) {
							const copy = pendingFailed.splice(0);
							setIssues((old) => [...old, ...copy]);
						}
						if (pendingObjects.length) {
							const copy = pendingObjects.splice(0);
							setExtras((old) => [...old, ...copy]);
						}
						pendingCount = 0;
						lastFlush = performance.now();
					}
					try {
						for (const path of remaining) {
							if (myBg !== bgToken.current || bgAbort.signal.aborted) break;
							const mem = checkMemoryLimit(usage.bytes, usage.motions);
							if (mem.exceeded) {
								bgMemoryWarning = memoryLimitNotice(
									usage.motions,
									total - done,
									mem,
									lang === "zh",
								);
								break;
							}
							await processMotionFile(path, bgAbort.signal, {
								onTake: async (group, motion) => {
									let item = motion;
									if (group.skeleton)
										item = await bvhView(
											motion,
											group.skeleton,
											group.robot,
											bgAbort.signal,
										);
									validateClip(item.clip, group.robot);
									const key = libraryKey(group);
									const list = pendingTakes.get(key) ?? [];
									list.push(item);
									pendingTakes.set(key, list);
									pendingCount++;
									usage.bytes += estimateTakeBytes(item);
									usage.motions++;
								},
								onFail: (issue) => {
									pendingFailed.push(issue);
									totalBgFailed++;
								},
								onObject: (item) => pendingObjects.push(item),
								onUnused: () => {},
								onStatus: () => {},
								allowPendingHuman: false,
							});
							done++;
							const now = performance.now();
							if (pendingCount >= 20 || now - lastFlush >= 300) {
								flush();
								if (myBg === bgToken.current && !bgAbort.signal.aborted)
									setBgLoad({ done, total, name: path });
							}
							await new Promise((resolve) => setTimeout(resolve, 0));
						}
					} catch {
						// Ignore abort errors during background loading.
					} finally {
						if (myBg === bgToken.current && !bgAbort.signal.aborted) {
							flush();
							bgController.current = undefined;
							setBgLoad(undefined);
							if (bgMemoryWarning) {
								warn([bgMemoryWarning]);
								show("Import report");
								message(bgMemoryWarning);
							} else if (totalBgFailed > 0) {
								message(
									lang === "zh"
										? `后台加载完成，另有 ${totalBgFailed} 个动作未载入，请查看动作面板。`
										: `Background loading finished; ${totalBgFailed} motions need attention in the Motion tab.`,
								);
							} else {
								message(
									lang === "zh"
										? `后台加载完成，共 ${total} 个动作`
										: `Finished loading ${total} motions`,
								);
							}
						} else {
							for (const o of pendingObjects) dispose(o.body);
						}
					}
				})();
			}
		} catch (e) {
			errors.push(String(e));
		} finally {
			if (!committedObjects) for (const o of objects) dispose(o.body);
			for (const model of staged)
				if (!retained.current.has(model)) dispose(model.root);
			if (token === job.current) {
				loading("");
				if (errors.length) {
					warn(errors);
					show("Import report");
				}
			}
		}
	}
	async function save(ext: string) {
		if (!robot) return;
		let data: string | Uint8Array;
		const { token, signal } = beginJob();
		try {
			if (
				typeof Worker !== "undefined" &&
				clip.rows.length * clip.rows[0].length >= 100000
			) {
				loading(lang === "zh" ? "正在导出动作" : "Exporting motion");
				const model = {
					path: robot.path,
					bvhHierarchy: robot.bvhHierarchy,
					joints: robot.joints.map(({ joint, type }) => ({ joint, type })),
				};
				data = await runWorker(
					() =>
						new Worker(new URL("../motion/exportWorker.ts", import.meta.url), {
							type: "module",
						}),
					{ clip, model, ext },
					signal,
					() => output(clip, robot, ext),
				);
				signal.throwIfAborted();
			} else data = output(clip, robot, ext);
		} catch (e) {
			if (token === job.current) show(String(e));
			return;
		} finally {
			if (token === job.current) loading("");
		}
		const blob = new Blob([
			typeof data === "string" ? data : new Uint8Array(data),
		]);
		if (ext === "csv" || ext === "npy") downloads.remember(blob);
		download(blob, `${clip.name.replace(/\.[^./]+$/, "")}-edited.${ext}`);
		show("");
	}
	function visibility(o: Item, branch: boolean) {
		if (o.link && branch) o.link.node.visible = !o.link.node.visible;
		else {
			o.geometry.visible = !(o.geometry.visible && o.body.visible);
			o.body.visible = true;
		}
		refresh((n) => n + 1);
	}
	function addShape(ball: boolean) {
		const prefix = ball ? "Sphere " : "Box ";
		const names = new Set(items.map((item) => item.name));
		let n = extras.length + 1;
		while (names.has(prefix + n)) n++;
		const o = object(prefix + n, primitive(ball));
		o.body.position.set(
			robot?.root.position.x || 0,
			(robot?.root.position.y || 0) + 0.5,
			ball ? 0.11 : 0.12,
		);
		setExtras([...extras, o]);
		select(o);
	}
	function animate(o: Item) {
		const index = clip.rows[0].length;
		const transform = [
			...o.body.position.toArray(),
			...o.body.quaternion.toArray(),
		];
		const names = new Set(clip.tracks.map((track) => track.name));
		let name = o.name;
		for (let n = 2; names.has(name); n++) name = `${o.name} (${n})`;
		const appendTrack = (base: Clip): Clip => ({
			...base,
			name: `${base.name} + ${name}`,
			rows: base.rows.map((row) => [...row, ...transform]),
			tracks: [...base.tracks, { name, index: base.rows[0].length }],
		});
		const copy = take(appendTrack(clip));
		if (skeleton && active.alternate) {
			const native = appendTrack(active.alternate.clip);
			copy.alternate = { clip: native, original: native, past: [], future: [] };
			copy.projectedFrom = native;
		}
		const track = object(name, o.geometry, index, o.source);
		for (const placeholder of copy.objects) dispose(placeholder.body);
		copy.objects = active.objects.map((existing, i) =>
			duplicate(existing, copy.clip.tracks[i].index),
		);
		copy.objects.push(track);
		setTakes([...takes, copy]);
		setExtras(extras.filter((i) => i !== o));
		activate(takes.length);
		select(track);
	}
	function remove(o: Item) {
		setExtras(extras.filter((x) => x !== o));
		setMeasuresOff();
		choose(undefined);
		dispose(o.body);
	}
	async function saveProject() {
		if (!robot || busy) return;
		const { token, signal } = beginJob();
		loading(lang === "zh" ? "保存项目" : "Saving project");
		try {
			const blob = await pack(
				{
					groups: sessionGroups(),
					selected: selected ? items.indexOf(selected) : -1,
					probes: savedProbes
						.filter((p) => !p.origin.item || items.includes(p.origin.item))
						.map(({ origin, ...probe }) => ({
							...probe,
							origin: {
								item: origin.item ? items.indexOf(origin.item) : -1,
								local: origin.local.toArray(),
							},
						})),
					current: libraryKey({
						robot,
						skeleton,
						takes,
						index: current,
						frame: p.frame,
					}),
					curves: curves.current,
					extras,
					flags,
					mode,
					folders,
					blend,
					quality: studio.options,
					proximity: view.current?.getProximity(),
					camera: view.current?.getCamera() ?? [],
					start: p.start,
					end: p.end,
					speed: p.speed,
					loop: p.loop,
					limits: limitConfig,
				},
				signal,
			);
			signal.throwIfAborted();
			download(blob, "Motion-Viewer.zspmotion");
		} catch (e) {
			if (token === job.current) show(String(e));
		} finally {
			if (token === job.current) loading("");
		}
	}
	async function restoreProject(project: File, signal: AbortSignal) {
		if (
			!empty &&
			!window.confirm(
				lang === "zh"
					? "打开项目将替换当前会话。未保存的修改会丢失，继续吗？"
					: "Replace this session? Unsaved changes will be lost.",
			)
		)
			return;
		loading(lang === "zh" ? "打开项目" : "Opening project");
		try {
			const saved = await unpack(project, createDefaultHuman, signal, (key) =>
				preload[key].takeModel(signal, loading),
			);
			const group = saved.groups.get(saved.current);
			if (!group) throw Error("Missing group");
			signal.throwIfAborted();
			reset();
			curves.current = saved.curves;
			setFolders(saved.folders);
			setExtras(saved.extras);
			openGroup(saved.groups, group, group.index > 0, true);
			setFlags(saved.flags);
			setMode(saved.mode);
			setBlend(saved.blend);
			p.from(saved.start);
			p.to(saved.end);
			p.speedTo(saved.speed);
			p.repeat(saved.loop);
			studio.setOptions(saved.quality ?? thresholds);
			proximity.current = saved.proximity;
			restoreCamera.current = saved.camera;
			restoreSelection.current = (loaded) => {
				choose(loaded[saved.selected]);
				setSavedProbes(
					saved.probes.map(({ origin, ...probe }) => ({
						...probe,
						id: ++sequence,
						origin: {
							item: loaded[origin.item],
							local: new Vector3().fromArray(origin.local),
						},
					})),
				);
			};
			message(lang === "zh" ? "项目已恢复" : "Project restored");
		} catch (e) {
			if (!signal.aborted) show(String(e));
		}
	}
	const batchSettings = useBatch(takes[0].id);
	function derive(fn: (a: Clip) => Clip, preview = false) {
		if (!robot || compare || skeleton) return;
		try {
			const result = fn(active.clip);
			validateClip(result, robot);
			const copy = take(result);
			copy.sourceId = active.id;
			for (const obj of copy.objects) dispose(obj.body);
			copy.objects = active.objects.map((obj, i) =>
				duplicate(obj, result.tracks[i].index),
			);
			if (preview) batchSettings.select([copy.id], false);
			setTakes([...takes, copy]);
			activate(takes.length);
			setTab("Motion");
		} catch (e) {
			message(String(e));
		}
	}
	const groups = sessionGroups();
	const models = modelOptions(groups);
	const urdfChoices = new Map(
		[...groups]
			.filter(
				([, group]) =>
					group.robot.files === robot?.files &&
					group.robot.importOrder !== undefined,
			)
			.map(([key, group]) => [group.robot.path, key] as const)
			.sort(([a], [b]) => a.localeCompare(b)),
	);
	async function loadDemo(key: string, signal: AbortSignal) {
		if (key !== "g1" && key !== "bumi" && key !== "human")
			throw Error("Unknown robot");
		const { model, clips, commit } = await preload[key].borrow(signal, loading);
		signal.throwIfAborted();
		const group = bindRobot(model, undefined, folders);
		const defaultLimits = builtinJointOrder(key);
		if (defaultLimits) group.limits = defaultLimits;
		for (const { clip, input } of clips) {
			validateClip(clip, model);
			const motion = take(clip, input);
			group.takes.push(
				folders.size ? reconfigure(motion, model, folders) : motion,
			);
		}
		group.index = 1;
		return { group, commit };
	}
	async function withModels(
		keys: string[],
		apply: (groups: Map<string, Library>) => void,
	) {
		if (busy) return;
		const groups = sessionGroups();
		const commits: (() => void)[] = [];
		const { token, signal } = beginJob();
		try {
			for (const key of keys)
				if (!groups.has(key)) {
					const { group, commit } = await loadDemo(key, signal);
					groups.set(key, group);
					commits.push(commit);
				}
			signal.throwIfAborted();
			apply(groups);
			for (const commit of commits) commit();
		} catch (error) {
			if (!signal.aborted) message(String(error));
		} finally {
			if (token === job.current) loading("");
		}
	}
	function switchModel(key: string, motionTab = true) {
		void withModels([key], (groups) => {
			const target = groups.get(key);
			if (target) openGroup(groups, target, motionTab);
		});
	}
	function displayPair(
		groups: Map<string, Library>,
		[left, right]: [string, string],
		[leftId, rightId]: [number?, number?] = [],
	) {
		const first = groups.get(left),
			second = groups.get(right);
		if (!first || !second || first === second)
			throw Error("Choose two different robots");
		function selectedIndex(group: Library, id?: number) {
			const selected = group.takes.findIndex((t) => t.id === id);
			return selected >= 0
				? selected
				: group.index || (group.takes.length > 1 ? 1 : 0);
		}
		const index = selectedIndex(first, leftId);
		const reference = selectedIndex(second, rightId);
		groups.set(right, { ...second, index: reference, frame: 0 });
		openGroup(groups, { ...first, index, frame: 0 }, true);
		studio.compareWith(second.takes[reference].id);
	}
	function compareModels(
		pair = defaultPair(models, activeKey),
		selected?: [number?, number?],
	) {
		void withModels(pair, (groups) => displayPair(groups, pair, selected));
	}
	function bindMotion(key: string) {
		if (!robot || !current || key === activeKey) return;
		void withModels([key], (groups) => {
			const source = groups.get(activeKey),
				target = groups.get(key);
			if (!source || !target) throw Error("Unknown robot");
			const add = (motion: Take) => {
				const updated = {
					...target,
					takes: [...target.takes, motion],
					index: target.takes.length,
					frame: 0,
				};
				openGroup(groups, updated, true);
			};
			if (rigKey(robot) === rigKey(target.robot)) {
				const remap = remapper(channels(robot), channels(target.robot));
				const motion = reconfigure(
					{ ...active, ...mapHistory(active, remap) },
					target.robot,
					folders,
				);
				validateClip(motion.clip, target.robot);
				groups.set(activeKey, {
					...source,
					takes: takes.filter((t) => t !== active),
					index: 0,
					frame: 0,
				});
				add(motion);
				return;
			}
			const input = active.input;
			if (!input) throw Error("No original motion fields");
			const shelf = new Map(groups);
			shelf.delete(activeKey);
			setLibraries(shelf);
			ask({
				name: input.name,
				d: input.data,
				robot: target.robot,
				options: sourceOptions(input.name, input.data, target.robot, folders),
				configuredOrder: target.limits?.jointOrder,
				done: (manual) => {
					if (manual) {
						const result = prepare(
							input.name,
							input.data,
							target.robot,
							folders,
							manual,
						);
						add(take(result.clip, result.input));
					}
					ask(undefined);
				},
			});
		});
	}
	const studio = useStudio({
		compareModels,
		models,
		activeKey,
		libraries,
		batchSettings,
		downloads,
		extras,
		compact,
		wide,
		stage,
		takes,
		current,
		p,
		view,
		limits: limitConfig,
		activate,
		patch,
		message,
		save: saveProject,
		open,
		setIk: (on) => setPoseDrag(on ? "ik" : "locked"),
		beforeOpen: () => {
			expand(false);
			setDrawer(undefined);
		},
		derive,
		commit,
		readOnly: compare,
		busy: !!busy,
		skin: !!skeleton,
	});
	const popup = !!(dialog || busy || pending);
	if (!empty) apply(stage);
	if (stage.peer && stage.reference) apply(stage.peer);
	const display = stage.displayRight && stage.peer ? stage.peer : stage;
	const toggleDisplay = stage.peer ? studio.toggleLayer : toggle;
	return (
		<main
			data-revision={revision}
			onDragOver={(e) => {
				e.preventDefault();
				if (!popup && !meshFile) dragOver(true);
			}}
			onDragLeave={(e) => {
				if (!e.relatedTarget) dragOver(false);
			}}
			onDrop={(e) => {
				e.preventDefault();
				dragOver(false);
				if (popup || meshFile) return;
				void load(e.dataTransfer);
			}}
		>
			<input
				hidden
				type="file"
				multiple
				ref={file}
				onChange={(e) => {
					if (e.target.files?.length) load(indexFiles([...e.target.files]));
					e.target.value = "";
				}}
			/>
			<input
				hidden
				type="file"
				accept=".py"
				multiple
				ref={pyFile}
				onChange={(e) => {
					if (e.target.files?.length) load(indexFiles([...e.target.files]));
					e.target.value = "";
				}}
			/>
			<input
				hidden
				type="file"
				multiple
				ref={folder}
				{...{ webkitdirectory: "" }}
				onChange={(e) => {
					if (e.target.files?.length) load(indexFiles([...e.target.files]));
					e.target.value = "";
				}}
			/>
			<AppHeader
				empty={empty}
				canUndo={active.past.length > 0}
				canRedo={active.future.length > 0}
				canCompare={active.past.length > 0 || active.clip !== active.original}
				compare={compare}
				robotName={robot?.name}
				motionWorkspace={current > 0}
				recordingButton={studio.recordingButton}
				toolsButton={studio.toolsButton}
				onNewSession={() => modal("New session")}
				onOpen={open}
				onOpenFolder={openFolder}
				onUndo={() => history(true)}
				onRedo={() => history(false)}
				onToggleCompare={() => original(!compare)}
				onToggleAssets={() => {
					expand(false);
					if (studio.panel) {
						studio.close();
						if (compact) setDrawer("left");
						else showLeft(true);
					} else if (compact) setDrawer(left && !wide ? undefined : "left");
					else showLeft(wide || !left);
				}}
				onToggleInspector={() => {
					expand(false);
					if (compact) {
						studio.close();
						setDrawer(right && !wide ? undefined : "right");
					} else showRight(wide || !right);
				}}
				onExport={() => modal("Export copy")}
				onHelp={() => modal("Help")}
			/>
			<div
				style={
					leftWidth && !compact
						? ({ "--left-width": `${leftWidth}px` } as React.CSSProperties)
						: undefined
				}
				className={
					current ? "workspace motion-workspace" : "workspace robot-workspace"
				}
			>
				{!wide && studio.panel}
				{!empty && !wide && !studio.panel && left && (
					<AppSidebar
						tab={tab}
						setTab={setTab}
						robot={robot}
						skeleton={skeleton}
						models={models}
						activeKey={activeKey}
						urdfChoices={urdfChoices}
						busy={busy}
						limitConfig={limitConfig}
						hasBvh={hasBvh}
						bvhMode={bvhMode}
						robotItems={robotItems}
						takes={takes}
						current={current}
						active={active}
						clip={clip}
						stageRow={stage.row}
						mode={mode}
						libraries={libraries}
						batchSettings={batchSettings}
						ghosts={ghosts}
						setGhosts={setGhosts}
						folders={folders}
						issues={issues}
						extras={extras}
						selected={selected}
						multiButton={studio.multiButton}
						onSwitchModel={switchModel}
						onLoadLimits={() => pyFile.current?.click()}
						onClearLimits={() => setLimitConfig(undefined)}
						onSwitchBvhMode={(nextMode) => void switchBvhMode(nextMode)}
						onResetCustomHuman={
							customHuman && robot?.path === "builtin://smpl-human"
								? () => void resetCustomHuman()
								: undefined
						}
						onShowWarnings={(list) => {
							warn(list);
							show("Import report");
						}}
						onOpenMesh={openMesh}
						onOpenFolder={openFolder}
						onOpenFiles={open}
						onOpenBatch={studio.openBatch}
						onExportQuality={studio.exportQuality}
						onActivateTake={activate}
						onDeleteTake={(v, i) => {
							for (const o of v.objects) dispose(o.body);
							setTakes(takes.filter((x) => x !== v));
							if (current === i) activate(0);
							else if (current > i) switchTo(current - 1);
						}}
						onOpenLibrary={(entry) => openGroup(sessionGroups(), entry, true)}
						onBindMotion={bindMotion}
						onChangeSettings={changeSettings}
						onMapFields={mapFields}
						onDismissIssue={(issue) =>
							setIssues((old) => old.filter((i) => i !== issue))
						}
						onRestoreOriginal={() => commit(active.original)}
						onAddShape={addShape}
						onAnimateItem={animate}
						onReplaceTrackedShape={(o) => {
							if (!selected) return;
							dispose(o.body);
							const replacement = object(
								o.name,
								selected.geometry,
								o.index,
								selected.source,
							);
							patch({
								objects: active.objects.map((t) => (t === o ? replacement : t)),
							});
							setExtras(extras.filter((i) => i !== selected));
							choose(replacement);
							setMeasuresOff();
						}}
						onSelectItem={select}
						onFocusItem={(o) => view.current?.focus(o)}
						onToggleVisibility={visibility}
						onRemoveItem={remove}
					/>
				)}
				{!empty && !wide && (studio.panel || left) && (
					<ResizeHandle left change={setLeftWidth} />
				)}
				<article className={empty ? "empty" : ""}>
					<div
						className="canvas"
						ref={host}
						onPointerDownCapture={(e) => {
							if (
								!stage.peer ||
								e.button !== 0 ||
								!(e.target instanceof HTMLCanvasElement)
							)
								return;
							const { left, width } = e.target.getBoundingClientRect();
							studio.setDisplayRight(e.clientX - left >= Math.floor(width / 2));
						}}
					/>
					{studio.splitLabels}
					{empty ? (
						<Welcome
							open={open}
							folder={openFolder}
							demo={(name) => load(new Map(), name)}
						/>
					) : (
						<ViewportDock
							mode={mode}
							setMode={setMode}
							display={display}
							toggleDisplay={toggleDisplay}
							displaySide={studio.displaySide}
							hasRobot={!!robot}
							hasBvh={hasBvh}
							bvhMode={bvhMode}
							switchBvhMode={(nextMode) => void switchBvhMode(nextMode)}
							motionWorkspace={current > 0}
							stage={stage}
							flags={flags}
							displayFlags={displayFlags}
							measure={measure}
							compare={compare}
							playing={p.playing}
							probe={probe}
							wide={wide}
							onFocus={() => view.current?.focus()}
							onOrient={(dir) => view.current?.orient(dir)}
							onTogglePoseDrag={() =>
								setPoseDrag(stage.poseLocked ? "joint" : "locked")
							}
							onToggleOrbitDrag={() => toggle("Orbit drag")}
							onToggleMeasurePoints={() => {
								p.play(false);
								const next = measure === "points" ? "off" : "points";
								setMeasure(next);
								if (next !== "off") setPoseDrag("locked");
								setMarks([]);
							}}
							onToggleMeasureRay={() => {
								p.play(false);
								const next = measure === "ray" ? "off" : "ray";
								setMeasure(next);
								if (next === "ray") {
									setPoseDrag("locked");
									setSliders(false);
								}
							}}
							onToggleWide={() => expand(!wide)}
						/>
					)}
					{notice && (
						<button className="notice" onClick={() => message("")}>
							{diagnostic(notice, lang)}
							<X />
						</button>
					)}
					{bgLoad && (
						<output className="bg-loading">
							<span className="spin" aria-hidden="true" />
							<span className="bg-loading-text" title={bgLoad.name}>
								{lang === "zh" ? "后台加载动作" : "Loading motions"}{" "}
								{bgLoad.done} / {bgLoad.total}
							</span>
							<button type="button" onClick={() => cancelBgLoad(true)}>
								{t("Cancel")}
							</button>
						</output>
					)}
				</article>
				{!empty && !wide && right && !(compact && studio.panel) && (
					<>
						<ResizeHandle change={setRightWidth} />
						{sliders &&
						robot &&
						robot.joints.length > 0 &&
						(!selected || selected.link) &&
						measure === "off" &&
						!compare ? (
							<JointPanel
								key={robot.root.uuid}
								stage={stage}
								width={compact ? undefined : rightWidth}
								select={select}
								edit={update}
								details={() => setSliders(false)}
								reset={() => {
									p.play(false);
									const ops = robot.joints.map((j) => ({
										index: j.index,
										value: robot.rest[j.index],
										...jointBounds(robot, j, limitConfig),
									}));
									const next = edit(active.clip, p.frame, ops, {
										before: 0,
										after: 0,
										mode: "Linear",
									});
									if (
										next.rows[p.frame].some(
											(x, i) =>
												Math.abs(x - active.clip.rows[p.frame][i]) > 1e-10,
										)
									)
										commit(next);
								}}
							/>
						) : (
							<Inspector
								key={activeKey || active.id}
								width={compact ? undefined : rightWidth}
								limitConfig={limitConfig}
								loadLimits={() => pyFile.current?.click()}
								clearLimits={
									limitConfig ? () => setLimitConfig(undefined) : undefined
								}
								joints={
									robot?.joints.length && measure === "off" && !compare
										? () => {
												if (selected && !selected.link) choose(undefined);
												setSliders(true);
											}
										: undefined
								}
								stage={stage}
								pause={() => p.play(false)}
								frame={p.frame}
								seek={p.seek}
								update={update}
								blend={blend}
								setBlend={setBlend}
								reapply={
									previousEdit &&
									previousEdit.result === clip &&
									previousEdit.frame === p.frame
										? () => {
												p.play(false);
												const { base, ops } = previousEdit;
												commit(
													edit(base, p.frame, ops, blend, robot, limitConfig),
													ops,
													base,
												);
											}
										: undefined
								}
								mark={mark}
								clear={setMeasuresOff}
								setMeasure={(m) => {
									setMeasure(m);
									if (m !== "off") setPoseDrag("locked");
								}}
								placeProbe={placeProbe}
								updateProbe={updateProbe}
								clearProbe={() => {
									setProbe(undefined);
									if (measure === "ray") setMeasure("off");
								}}
								savedProbes={savedProbes}
								recordProbe={recordProbe}
								removeSavedProbe={(id) =>
									setSavedProbes((list) => list.filter((x) => x.id !== id))
								}
								recordRequest={recordRequest}
								onRecordHandled={(key) =>
									setRecordRequest((cur) =>
										cur?.key === key ? undefined : cur,
									)
								}
								focus={() => view.current?.focus(selected)}
								select={select}
							/>
						)}
					</>
				)}
			</div>
			{studio.otherPlayer ? (
				<Timeline p={studio.otherPlayer} />
			) : !empty && current > 0 ? (
				<Timeline p={p} markers={studio.markers} />
			) : (
				<div className="status">
					<span>
						<Mouse />
						{t("Drag to orbit　 ·　 Right drag to pan　 ·　 Scroll to zoom")}
					</span>
					<span>
						{empty
							? "URDF　 MJCF　 SDF　 STL　 DAE　 OBJ　 GLB　 CSV　 TSV　 JSON　 JSONL　 NPZ　 NPY　 PKL　 PT　 BVH　 PY"
							: t("Z-up　 ·　 m")}
					</span>
				</div>
			)}
			{drag && <div className="shade drop">{t("Release to open locally")}</div>}
			{meshFile && (
				<MeshPreview source={meshFile} close={() => previewMesh(undefined)} />
			)}
			{popup && (
				<AppModal
					pending={pending}
					busy={busy}
					dialog={dialog}
					warnings={warnings}
					hasTracks={clip.tracks.length > 0}
					onCancel={cancelJob}
					onClose={() => show("")}
					onReset={reset}
					onExport={(ext) => void save(ext)}
				/>
			)}
		</main>
	);
}
