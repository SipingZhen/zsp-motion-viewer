import { loadView } from "./loadView";
import { diagnostic } from "./diagnostics";
import { ResizeHandle } from "./ResizeHandle";
import { Ghosts, initialGhosts } from "./Ghosts";
import {
	useId,
	useEffect,
	useLayoutEffect,
	useRef,
	useState,
	useMemo,
} from "react";
import { createRoot } from "react-dom/client";
import { Quaternion, Vector3 } from "three";
import {
	Orbit,
	FolderOpen,
	FilePlus2,
	Scan,
	Undo2,
	Redo2,
	Download,
	CircleHelp,
	CircleDot,
	Box,
	Bone,
	Crosshair,
	Hand,
	Ruler,
	Maximize,
	Minimize,
	Eye,
	EyeOff,
	X,
	Plus,
	Activity,
	ShieldCheck,
	ChevronRight,
	Mouse,
	PanelLeft,
	PanelRight,
	Play,
	LoaderCircle,
	FileUp,
	Trash2,
	RefreshCcw,
	Languages,
} from "lucide-react";
import {
	dropped,
	indexFiles,
	linkTableCsv,
	looseMeshes,
	type Files,
} from "./files";
import { createPreload, warmTools, whenIdle, type Demo } from "./preload";
import { dispose, mesh, urdf, type Robot } from "./robot";
import {
	links,
	object,
	primitive,
	type Item,
	type Mark,
	type MeasureMode,
	type Stage,
	apply,
} from "./scene";
import type { viewer } from "./view";
import type { Probe } from "./probe";
import { type Clip, still, output, validateClip } from "./motion";
import { MotionSettings } from "./MotionSettings";
import { type Fields, isHeightfield, type MotionEntry } from "./motion/adapters";
import {
	prepare,
	sourceOptions,
	sourceMap,
	reconfigure,
	foldersOf,
	type Folders,
	type Preferences,
	type MotionInput,
} from "./motion/settings";
import { InvalidSeries } from "./motion/fields";
import { readMotion, runWorker } from "./motion/importer";
import { type Change, edit, defaultBlend, type Blend } from "./motion/editor";
import { Timeline, usePlayer } from "./Timeline";
import { Mapping, type Request } from "./Mapping";
import { Inspector } from "./Inspector";
import {
	Display,
	JointPanel,
	MeshList,
	MeshPreview,
	defaults,
	type Source,
} from "./RobotTools";
import { channels, remapper } from "./motion/swap";
import { RobotSelect } from "./RobotSelect";
import {
	defaultPair,
	identifyImport,
	modelOptions,
	robotForMotion,
} from "./motion/roster";
import {
	bindRobot,
	forkMotions,
	modelKey,
	mapHistory,
	bvhView,
	libraryKey,
	rigKey,
	take,
	type Take,
	type Library,
} from "./motion/library";
import { PlainExports, viewerUnits } from "./motion/units";
import {
	jointBounds,
	validateBounds,
	parsePythonLimits,
	type RobotLimitConfig,
} from "./limits";
import { LangProvider, useLang } from "./i18n";
import "./style.css";
import { thresholds } from "./studio/quality";
import { MotionTree } from "./MotionTree";
import { useBatch } from "./motion/useBatch";
import { useStudio } from "./studio/Studio";
import { pack, unpack, duplicate } from "./studio/project";
import { download } from "./studio/video";
import type { CurvePreset } from "./Analysis";

let sequence = 0;
type MotionIssue = { id: number; name: string; data?: Fields; error: string };
function Welcome({
	open,
	folder,
	demo,
}: {
	open: () => void;
	folder: () => void;
	demo: (name: Demo) => void;
}) {
	const gradient = useId();
	const { t, lang } = useLang();
	return (
		<div className="welcome">
			<svg
				className="glyph"
				viewBox="0 0 180 126"
				fill="none"
				aria-hidden="true"
			>
				<defs>
					<linearGradient id={gradient} x2="0.8" y2="1">
						<stop stopColor="currentColor" stopOpacity=".4" />
						<stop offset="1" stopColor="currentColor" stopOpacity=".05" />
					</linearGradient>
				</defs>
				<g stroke="currentColor" strokeLinejoin="round" strokeWidth="1.5">
					<path d="M90 10 148 41 90 72 32 41Z" fill={`url(#${gradient})`} />
					<path
						d="M32 41V79L90 111 148 79V41M90 72V111"
						fill="currentColor"
						fillOpacity=".09"
					/>
					<path
						d="M32 79 90 48 148 79M90 48V10"
						strokeDasharray="4 5"
						opacity=".55"
					/>
					<path d="M17 87 90 125 163 87" opacity=".4" />
					<path
						d="M90 54V26m-12 12 12-12 12 12"
						stroke="#e0ebf6"
						strokeWidth="3"
						strokeLinecap="round"
					/>
				</g>
			</svg>
			<h1>{t("Drop a robot or motion")}</h1>
			<p>{t("Open a robot folder, motion data, or a 3D object.")}</p>
			<div className="row">
				<button className="primary" onClick={open}>
					<FileUp />
					{t("Open files")}
				</button>
				<button className="secondary" onClick={folder}>
					<FolderOpen />
					{t("Open folder")}
				</button>
			</div>
			<div className="row example-row">
				<button
					className="example"
					data-testid="try-g1"
					onClick={() => demo("g1")}
				>
					<Play />
					{t("Try Unitree G1")} <ChevronRight />
				</button>
				<button
					className="example"
					data-testid="try-bumi"
					onClick={() => demo("bumi")}
				>
					<Play />
					{lang === "zh" ? "试用 Bumi" : "Try Bumi"}
					<ChevronRight />
				</button>
				<button
					className="example"
					data-testid="try-human"
					onClick={() => demo("human")}
				>
					<Play />
					{t("Try Human (BVH)")} <ChevronRight />
				</button>
			</div>
		</div>
	);
}
const repository = "https://github.com/SipingZhen/zsp-motion-viewer";

function App() {
	const { lang, setLang, t } = useLang();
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
	const [meshFile, previewMesh] = useState<Source>();
	const [sliders, setSliders] = useState(true);
	const [notice, message] = useState("");
	const [skeleton, setSkeleton] = useState<Robot>();
	const hasBvh = !!(skeleton ?? robot)?.bvhHierarchy;
	const bvhMode = skeleton ? "skin" : "skeleton";
	const [libraries, setLibraries] = useState(new Map<string, Library>());
	const [preload] = useState(() => createPreload(buildDefaultHuman));
	useEffect(() => preload.clear, [preload]);
	const [downloads] = useState(() => new PlainExports());
	const smplMeshModel = useRef<{ name: string; data: Fields } | undefined>(
		undefined,
	);
	async function buildDefaultHuman(signal: AbortSignal) {
		const { loadDefaultSmplNeutral, buildSmplHuman } = await import("./human");
		let model = smplMeshModel.current;
		if (!model) {
			model = await loadDefaultSmplNeutral(signal);
			// Give input and painting a turn between decoding and skin construction.
			await new Promise((resolve) => setTimeout(resolve, 0));
			signal.throwIfAborted();
			smplMeshModel.current = model;
		}
		signal.throwIfAborted();
		return buildSmplHuman(model?.name ?? "SMPL Neutral", model?.data);
	}
	function createDefaultHuman(signal: AbortSignal) {
		return preload.smpl.takeModel(signal, () => {});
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
	const curves = useRef(new Map<number, CurvePreset>());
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
				return curves.current.get(active.id);
			},
			change: (preset: CurvePreset) => {
				curves.current.set(active.id, preset);
			},
		}),
		[active.id],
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
		const name = `Ray ${savedProbes.length + 1} · ${base} ${probe.dir}`;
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
		const next = edit(active.clip, p.frame, ops, blend);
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
						const group =
							groups.get(rigKey(robot)) ?? bindRobot(robot, undefined, folders);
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
		const list = group.takes.map((t) =>
			t.input && !restoring ? reconfigure(t, group.robot, folders) : t,
		);
		setLibraries(shelf);
		setSkeleton(group.skeleton);
		setLimitConfig(group.limits);
		setAlternateLimits(group.alternateLimits);
		if (robot !== group.robot) {
			setRobot(group.robot);
			setGhosts(initialGhosts);
			setSavedProbes([]);
			expand(false);
			setMode("Orbit");
			warn(group.robot.warnings);
		}
		setTakes(list);
		activate(index, Math.min(group.frame, list[index].clip.rows.length - 1));
		setTab(motionTab ? "Motion" : "Robot");
		message("");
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
	function beginJob() {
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
		preload.clear();
		setGhosts(initialGhosts);
		studio.close();
		curves.current.clear();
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
		setSavedProbes([]);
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
	const [renderer, ready] = useState<typeof import("./view")>();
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
	async function load(files: Files, demo?: Demo) {
		if (busy) return;
		if (files.size === 1) {
			const project = [...files.values()][0];
			if (/\.zspmotion$/i.test(project.name)) return restoreProject(project);
		}
		const { token, signal } = beginJob();
		if (!demo) loading("Reading local files");
		const errors: string[] = [];
		const groups = sessionGroups();
		const staged = new Set<Robot>();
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
			const paths = [...files.keys()].sort();
			const urdfPaths = paths.filter((n) => /\.urdf$/i.test(n));
			// Open the first URDF. The rest stay in the same file set for the selector.
			const robots = urdfPaths.slice(0, 1);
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
				loading(`URDF · ${path}`);
				try {
					const model = await urdf(files, path);
					staged.add(model);
					signal.throwIfAborted();
					await identifyImport(model, groups);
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
					errors.push(...model.warnings.map((w) => `${path} · ${w}`));
				} catch (error) {
					signal.throwIfAborted();
					errors.push(`${path} · ${String(error)}`);
				}
			}
			if (imported.length) bot = imported[0];
			const bvhs = paths.filter((n) => /\.bvh$/i.test(n));
			const motions = paths.filter(
				(n) =>
					/\.(npz|npy|csv|tsv|json|jsonl|ndjson|pkl|pt|pth)$/i.test(n) &&
					!(
						/\.json$/i.test(n) &&
						robots.length &&
						/(^|\/)(config|package|metadata|.*_config)\.json$/i.test(n)
					),
			);
			const pyConfigs = paths.filter((n) => /\.py$/i.test(n));
			const sdfs = paths.filter((n) => /\.sdf$/i.test(n));
			const usedMeshes = new Set<string>([
				...(bot?.usedMeshes ?? []),
				...imported.flatMap((m) => [...(m.usedMeshes ?? [])]),
			]);
			const objects: Item[] = [];
			for (const path of sdfs) {
				loading(`Opening ${path}`);
				try {
					const geo = await (await import("./terrain")).loadSdf(
						files,
						path,
						usedMeshes,
					);
					if (token !== job.current) return;
					objects.push(object(path.split("/").pop() || path, geo, -1));
				} catch (e) {
					errors.push(`${path} · ${String(e)}`);
				}
			}
			// Spare copies inside a robot package are not scene objects. They would
			// sit on the world origin, which is the robot's feet.
			const assets = looseMeshes(paths, usedMeshes, urdfPaths.length);
			for (const path of assets) {
				loading(`Opening ${path}`);
				try {
					const geo = await mesh(files, path);
					if (token !== job.current) return;
					objects.push(object(path, geo, -1, { files, path }));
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
					const parsed = await (await import("./motion/bvh")).readBvh(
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
			for (const [i, path] of motions.entries()) {
				signal.throwIfAborted();
				loading(`Motion ${i + 1} / ${motions.length} · ${path}`);
				const file = files.get(path);
				if (!file) continue;
				if (
					/\.csv$/i.test(path) &&
					linkTableCsv(await file.slice(0, 4096).text())
				) {
					motionCount--;
					continue;
				}
				const target = robotForMotion(path, imported) ?? robotModel;
				let entries: MotionEntry[];
				try {
					entries = await readMotion(file, signal);
					if (/\.(csv|npy)$/i.test(path) && (await downloads.matches(file))) {
						for (const { fields } of entries)
							Object.assign(fields, viewerUnits);
					} else if (
						entries.length === 1 &&
						isHeightfield(path, entries[0].fields, target?.joints.length ?? 29)
					) {
						motionCount--;
						const { heightfieldFromGrid } = await import("./terrain");
						signal.throwIfAborted();
						const geo = heightfieldFromGrid(entries[0].fields.motion);
						objects.push(object(path.split("/").pop() || path, geo, -1));
						continue;
					}
				} catch (e) {
					failed.push({ id: sequence++, name: path, error: String(e) });
					continue;
				}
				for (const { fields: d, label, error } of entries) {
					signal.throwIfAborted();
					const name = label
						? path.replace(
								/\.[^.]+$/,
								(ext) => ` · ${label.replace(/[\\/]/g, "_")}${ext}`,
							)
						: path;
					if (error) {
						failed.push({ id: sequence++, name, error });
						continue;
					}
					try {
						const { buildSmplHuman, convertSmplMotion, isSmplHumanData } =
							await import("./human");
						const { isOfficialSmplModelFile } = await import("./humanMesh");
						signal.throwIfAborted();
						if (isOfficialSmplModelFile(d)) {
							const modelName = path.split("/").pop() || "SMPL_NEUTRAL";
							const bytes = new Uint8Array(await file.arrayBuffer());
							signal.throwIfAborted();
							humanModel = buildSmplHuman(modelName, d);
							register(humanModel, true);
							pendingModel = { name: modelName, data: d, bytes };
							continue;
						}
						const exported = String(d.viewer_format) === "zsp-motion-v1";
						const nativeHuman = exported && String(d.viewer_model) === "smpl";
						if (exported && d.bvh_hierarchy) {
							const structure = String(d.bvh_hierarchy);
							const native = (await import("./motion/bvh")).readBvhSkeleton(
								name,
								structure,
							);
							const group = register(native);
							const result = prepare(name, d, native, folders);
							await append(group, take(result.clip));
						} else if (nativeHuman || isSmplHumanData(d)) {
							if (!humanModel) {
								loading("Loading Human Model");
								humanModel = await createDefaultHuman(signal);
							}
							const group = register(humanModel);
							const clip = nativeHuman
								? prepare(name, d, humanModel, folders).clip
								: convertSmplMotion(name, d, humanModel);
							await append(
								group,
								take({ ...clip, order: channels(humanModel) }),
							);
						} else {
							if (!robotModel) {
								robotModel =
									groups.get("g1")?.robot ??
									(await preload.g1.takeModel(signal, loading));
								staged.add(robotModel);
								signal.throwIfAborted();
								// An existing compatible robot can have a different traversal order.
								robotModel = register(robotModel).robot;
							}
							const group = register(target ?? robotModel);
							const result = prepare(name, d, group.robot, folders);
							await append(group, take(result.clip, result.input));
							if (result.input.unused.length)
								unusedColumns.push(
									`${name} · ${result.input.unused.length} ${t("unused columns")} · ${result.input.unused.join(", ")}`,
								);
						}
					} catch (e) {
						const error = String(e);
						failed.push({
							id: sequence++,
							name,
							data: e instanceof InvalidSeries ? undefined : d,
							error,
						});
					}
				}
			}
			const configs = new Map<string, string>();
			for (const name of pyConfigs) {
				const file = files.get(name);
				if (file) configs.set(name, await file.text());
				signal.throwIfAborted();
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
				smplMeshModel.current = { name, data };
				void import("./human").then((m) => m.saveSmplNeutral(name, bytes));
				message(
					`${lang === "zh" ? "已设为默认 SMPL 无性别模型" : "Saved as default neutral SMPL model"} · ${name}`,
				);
			}
			if (objects.length) {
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
							"Load a robot URDF first, then open an Isaac Lab .py config file to apply joint limits.",
						);
				} else {
					const jointNames = bot.joints.map((j) => j.joint);
					const merged = new Map<
						string,
						import("./limits").JointLimitOverride
					>();
					let softFactor: number | undefined;
					const matchedSources: string[] = [];
					for (const [name, text] of configs) {
						const parsed = parsePythonLimits(
							name.split("/").pop() || name,
							text,
							jointNames,
						);
						if (!parsed) continue;
						matchedSources.push(parsed.source);
						if (parsed.softJointPosLimitFactor !== undefined)
							softFactor = parsed.softJointPosLimitFactor;
						for (const [k, v] of parsed.joints) {
							merged.set(k, { ...merged.get(k), ...v });
						}
					}
					if (token !== job.current) return;
					if (matchedSources.length) {
						const applied: RobotLimitConfig = {
							source: matchedSources.join(", "),
							softJointPosLimitFactor: softFactor,
							joints: merged,
						};
						validateBounds(bot, applied);
						setLimitConfig(applied);
						if (!failed.length) {
							const detail = [
								merged.size ? `${merged.size} joints` : "",
								softFactor !== undefined ? `soft factor ${softFactor}` : "",
							]
								.filter(Boolean)
								.join(" · ");
							message(`Applied limits from ${applied.source} (${detail})`);
						}
					} else if (!robots.length && !assets.length && !motionCount) {
						message(
							`No matching joint position/velocity limits found in ${pyConfigs[0].split("/").pop()}.`,
						);
					}
				}
			}
			if (
				!robots.length &&
				!assets.length &&
				!sdfs.length &&
				!bvhs.length &&
				!motions.length &&
				!pyConfigs.length
			)
				errors.push(
					"Choose a URDF/SDF folder, STL, OBJ, GLB, GLTF, CSV, TSV, JSON, JSONL, NPZ, NPY, PKL, PT, BVH or Isaac Lab .py config file.",
				);
		} catch (e) {
			errors.push(String(e));
		} finally {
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
				data = await runWorker<string | Uint8Array>(
					new Worker(new URL("./motion/exportWorker.ts", import.meta.url), {
						type: "module",
					}),
					{ clip, model, ext },
					signal,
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
		const url = URL.createObjectURL(blob);
		const a = document.createElement("a");
		a.href = url;
		a.download = `${clip.name.replace(/\.[^.]+$/, "")}-edited.${ext}`;
		a.click();
		setTimeout(() => URL.revokeObjectURL(url), 60000);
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
		const o = object(
			(ball ? "Sphere " : "Box ") + (extras.length + 1),
			primitive(ball),
		);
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
		const appendTrack = (base: Clip): Clip => ({
			...base,
			name: `${base.name} + ${o.name}`,
			rows: base.rows.map((row) => [...row, ...transform]),
			tracks: [...base.tracks, { name: o.name, index: base.rows[0].length }],
		});
		const copy = take(appendTrack(clip));
		if (skeleton && active.alternate) {
			const native = appendTrack(active.alternate.clip);
			copy.alternate = { clip: native, original: native, past: [], future: [] };
			copy.projectedFrom = native;
		}
		const track = object(o.name, o.geometry, index, o.source);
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
	function itemRow(o: Item) {
		return (
			<div
				className={`asset ${selected === o ? "active" : ""}`}
				key={o.body.uuid}
			>
				<button
					title={o.link?.joint || o.name}
					style={{ paddingLeft: 8 + Math.min(6, o.link?.depth || 0) * 9 }}
					onClick={() => select(o)}
					onDoubleClick={() => view.current?.focus(o)}
				>
					{o.link && o.index >= 0 ? <Bone /> : <Box />}
					<span>{o.name}</span>
				</button>
				<button
					title={t("Toggle geometry · Shift for branch")}
					onClick={(e) => visibility(o, e.shiftKey)}
				>
					{o.geometry.visible && o.body.visible ? <Eye /> : <EyeOff />}
				</button>
				{o.source && (
					<button
						title={t("Preview mesh")}
						onClick={() => {
							if (o.source) openMesh(o.source);
						}}
					>
						<Scan />
					</button>
				)}
				{!o.link && o.index < 0 && (
					<button title={t("Remove object")} onClick={() => remove(o)}>
						<X />
					</button>
				)}
			</div>
		);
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
	async function restoreProject(project: File) {
		if (
			!empty &&
			!window.confirm(
				lang === "zh"
					? "打开项目将替换当前会话。未保存的修改会丢失，继续吗？"
					: "Replace this session? Unsaved changes will be lost.",
			)
		)
			return;
		const { token, signal } = beginJob();
		loading(lang === "zh" ? "打开项目" : "Opening project");
		try {
			const saved = await unpack(
				project,
				createDefaultHuman,
				signal,
				(key) => preload[key].takeModel(signal, loading),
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
			if (token === job.current) show(String(e));
		} finally {
			if (token === job.current) loading("");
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
	const activeKey = robot ? modelKey(skeleton ?? robot) : "";
	const urdfChoices = robot
		? [...robot.files.keys()]
				.filter((n) => /\.urdf$/i.test(n))
				.sort((a, b) => a.localeCompare(b))
		: [];
	const models = modelOptions(sessionGroups());
	async function loadDemo(key: string, signal: AbortSignal) {
		if (key !== "g1" && key !== "bumi" && key !== "human")
			throw Error("Unknown robot");
		const { model, clips, commit } = await preload[key].borrow(signal, loading);
		signal.throwIfAborted();
		const group = bindRobot(model, undefined, folders);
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
	function switchModel(key: string) {
		void withModels([key], (groups) => {
			const target = groups.get(key);
			if (target) openGroup(groups, target, true);
		});
	}
	async function openSiblingUrdf(path: string) {
		if (!robot || path === robot.path || busy || !robot.files.has(path)) return;
		const { token, signal } = beginJob();
		loading(`URDF · ${path}`);
		const staged = new Set<Robot>();
		try {
			const model = await urdf(robot.files, path);
			staged.add(model);
			signal.throwIfAborted();
			model.importOrder = robot.importOrder;
			const groups = sessionGroups();
			const saved = groups.get(activeKey);
			groups.delete(activeKey);
			let group: Library;
			try {
				group = bindRobot(model, saved, folders);
			} catch {
				group = bindRobot(model, undefined, folders);
			}
			groups.set(modelKey(model), group);
			openGroup(groups, group, tab === "Motion");
			staged.delete(model);
		} catch (error) {
			signal.throwIfAborted();
			if (token === job.current) {
				warn([`${path} · ${String(error)}`]);
				show("Import report");
			}
		} finally {
			for (const model of staged)
				if (!retained.current.has(model)) dispose(model.root);
			if (token === job.current) loading("");
		}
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
			onDrop={async (e) => {
				e.preventDefault();
				dragOver(false);
				if (popup || meshFile) return;
				try {
					await load(await dropped(e.dataTransfer));
				} catch {
					modal("Cannot read directory. Try Open folder.");
				}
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
			<header>
				<strong className="brand">
					<svg viewBox="0 0 32 32" aria-hidden="true">
						<path
							fill="currentColor"
							d="M16 3 29 10v12l-13 7-13-7V10L16 3Zm0 3.2L6.5 11.4 16 16.5l9.5-5.1L16 6.2Z"
						/>
						<path fill="#e0ebf6" d="M15 17.5h2V26l-2-1.1v-7.4Z" />
					</svg>
					Motion <span>Viewer</span>
				</strong>
				{!empty && (
					<>
						<i />
						<button
							title={t("New session")}
							onClick={() => modal("New session")}
						>
							<FilePlus2 />
							<span>{t("New")}</span>
						</button>
						<button title={t("Open files")} onClick={open}>
							<FileUp />
							<span>{t("Open")}</span>
						</button>
						<button title={t("Open folder")} onClick={openFolder}>
							<FolderOpen />
						</button>
						<i />
						<button
							disabled={!active.past.length}
							title={t("Undo")}
							onClick={() => history(true)}
						>
							<Undo2 />
						</button>
						<button
							title={t("Redo")}
							disabled={!active.future.length}
							onClick={() => history(false)}
						>
							<Redo2 />
						</button>
						{active.past.length > 0 && (
							<button
								title={t("Compare original")}
								aria-pressed={compare}
								onClick={() => original(!compare)}
							>
								{t("Original")}
							</button>
						)}
					</>
				)}
				<div className="grow" />
				{studio.recordingButton}
				{studio.toolsButton}
				{robot && (
					<span className="workspace-mode">
						{current ? t("Motion") : t("Robot")} · {robot.name}
					</span>
				)}
				{empty ? (
					<span className="privacy">
						<ShieldCheck />
						{t("Local files only")}
					</span>
				) : (
					<>
						<button
							title={t("Assets")}
							onClick={() => {
								expand(false);
								if (studio.panel) {
									studio.close();
									if (compact) setDrawer("left");
									else showLeft(true);
								} else if (compact)
									setDrawer(left && !wide ? undefined : "left");
								else showLeft(wide || !left);
							}}
						>
							<PanelLeft />
						</button>
						<button
							title={t("Inspector")}
							onClick={() => {
								expand(false);
								if (compact) {
									studio.close();
									setDrawer(right && !wide ? undefined : "right");
								} else showRight(wide || !right);
							}}
						>
							<PanelRight />
						</button>
						{robot && (
							<button
								className="primary"
								title={t("Export")}
								onClick={() => modal("Export copy")}
							>
								<Download />
								<span>{t("Export")}</span>
							</button>
						)}
					</>
				)}
				<i />
				<button
					title={lang === "zh" ? "Switch to English" : "切换为中文"}
					onClick={() => setLang(lang === "zh" ? "en" : "zh")}
				>
					<Languages />
					<span>{lang === "zh" ? "EN" : "中文"}</span>
				</button>
				<button title={t("Help")} onClick={() => modal("Help")}>
					<CircleHelp />
					<span>{t("Help")}</span>
				</button>
			</header>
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
					<aside>
						<div className="tabs">
							{(["Robot", "Motion", "Scene"] as const).map((item) => (
								<button
									key={item}
									aria-pressed={tab === item}
									onClick={() => setTab(item)}
								>
									{t(item)}
								</button>
							))}
						</div>
						{robot && (tab === "Robot" || tab === "Motion") && (
							<RobotSelect
								label={lang === "zh" ? "当前机器人" : "Current robot"}
								options={models}
								value={activeKey}
								change={switchModel}
							/>
						)}
						{robot &&
							(tab === "Robot" || tab === "Motion") &&
							urdfChoices.length > 1 && (
								<label className="robot-select">
									{t("Select robot")}
									<select
										aria-label={t("Select robot")}
										title={t(
											"This folder contains more than one URDF. Choose which robot to open.",
										)}
										value={robot.path}
										disabled={!!busy}
										onChange={(e) => void openSiblingUrdf(e.target.value)}
									>
										{urdfChoices.map((path) => (
											<option key={path} value={path}>
												{path}
											</option>
										))}
									</select>
								</label>
							)}
						{tab === "Robot" &&
							(robot ? (
								<>
									<section>
										<h3>
											<Box />
											{robot.name}
										</h3>
										<small>
											{robot.links.length} {lang === "zh" ? "个连杆" : "links"}
											　·　
											{robot.joints.length} DoF
										</small>
										<div className="between limit-bar">
											<small title={limitConfig ? limitConfig.source : "URDF"}>
												{t("Limits")} ·{" "}
												{limitConfig ? limitConfig.source : "URDF"}
											</small>
											<div className="row">
												<button
													title={t("Load Isaac Lab .py limit config")}
													onClick={() => pyFile.current?.click()}
												>
													.py
												</button>
												{limitConfig && (
													<button
														title={t("Clear .py limits and restore URDF")}
														onClick={() => setLimitConfig(undefined)}
													>
														<X />
													</button>
												)}
											</div>
										</div>
										{hasBvh && (
											<div className="between limit-bar">
												<small>{t("BVH display")}</small>
												<div className="row">
													<button
														title={t("Switch BVH to skeleton")}
														aria-pressed={bvhMode === "skeleton"}
														onClick={() => void switchBvhMode("skeleton")}
													>
														{t("Skeleton")}
													</button>
													<button
														title={t("Switch BVH to SMPL skinned human")}
														aria-pressed={bvhMode === "skin"}
														onClick={() => void switchBvhMode("skin")}
													>
														{t("SMPL Skin")}
													</button>
												</div>
											</div>
										)}
										{robot.warnings.length > 0 && (
											<button
												className="warning"
												onClick={() => {
													warn(robot.warnings);
													show("Import report");
												}}
											>
												{robot.warnings.length} {t("warnings")}
											</button>
										)}
									</section>
									<div className="row clip-shortcuts">{studio.multiButton}</div>
									<MeshList key={robot.path} robot={robot} preview={openMesh} />
									<div className="structure-label">{t("Structure")}</div>
									<div className="list">{robotItems.map(itemRow)}</div>
								</>
							) : (
								<button onClick={openFolder}>
									<FolderOpen />
									{t("Robot folder")}
								</button>
							))}
						{tab === "Motion" && (
							<>
								<section className="between clip-header">
									<h3>{t("Clips")}</h3>
									{takes.length > 1 && (
										<button className="secondary" onClick={studio.openBatch}>
											{lang === "zh" ? "重采样 / 批量" : "Resample / Batch"}
										</button>
									)}
									<button title={t("Add motion")} onClick={open}>
										<Plus />
									</button>
								</section>
								{robot && (
									<div className="row clip-shortcuts">
										<button
											className="secondary"
											data-testid="quality-csv"
											disabled={
												!takes.some(
													(t, i) => i > 0 && !batchSettings.excluded.has(t.id),
												)
											}
											onClick={studio.exportQuality}
										>
											{lang === "zh" ? "质检 CSV" : "Quality CSV"}
										</button>
										{studio.multiButton}
									</div>
								)}
								<MotionTree
									key={takes[0].id}
									takes={takes}
									settings={batchSettings}
									renderFile={(v, i, name) => (
										<div
											key={v.id}
											className={`asset ${i === current ? "active" : ""}`}
										>
											<button title={v.clip.name} onClick={() => activate(i)}>
												<Activity />
												<span>
													{name}
													{v.past.length ? " *" : ""}
												</span>
											</button>
											{i > 0 && (
												<button
													title={t("Delete motion")}
													onClick={() => {
														for (const o of v.objects) dispose(o.body);
														setTakes(takes.filter((x) => x !== v));
														if (current === i) activate(0);
														else if (current > i) switchTo(current - 1);
													}}
												>
													<X />
												</button>
											)}
										</div>
									)}
								>
									{[...libraries.values()].map((entry) => (
										<button
											className="parked"
											key={libraryKey(entry)}
											title={entry.robot.name}
											onClick={() => openGroup(sessionGroups(), entry, true)}
										>
											{lang === "zh" ? "切换到" : "Switch to"}{" "}
											{entry.robot.name} · {entry.takes.length - 1}
										</button>
									))}
									<div className={`asset ${current === 0 ? "active" : ""}`}>
										<button
											title={takes[0].clip.name}
											onClick={() => activate(0)}
										>
											<Activity />
											<span>
												{takes[0].clip.name === "Rest pose" && lang === "zh"
													? "初始姿态 (Rest pose)"
													: takes[0].clip.name}
												{takes[0].past.length ? " *" : ""}
											</span>
										</button>
									</div>
								</MotionTree>
								{current > 0 && robot && active.input && !skeleton && (
									<RobotSelect
										label={
											lang === "zh" ? "动作绑定机器人" : "Bind motion to robot"
										}
										options={models.filter(
											(o) =>
												!o.key.startsWith("bvh:") &&
												o.key !== "builtin://smpl-human",
										)}
										value={activeKey}
										change={bindMotion}
									/>
								)}
								{current > 0 && robot && (
									<Ghosts robot={robot} value={ghosts} change={setGhosts} />
								)}
								{!!active.input?.unused.length && (
									<section className="warning">
										{active.input.unused.length} {t("unused columns")} ·{" "}
										{active.input.unused.join(", ")}
									</section>
								)}
								{active.input && (
									<MotionSettings
										key={active.id}
										input={active.input}
										fps={clip.fps}
										folders={folders}
										update={changeSettings}
										map={() => {
											if (active.input)
												mapFields(
													active.input.name,
													active.input.data,
													active.input,
												);
										}}
									/>
								)}
								{issues.length > 0 && (
									<section>
										<h4>
											{t("Could not load")} · {issues.length}
										</h4>
										{issues.map((issue) => (
											<div key={issue.id}>
												<div className="between">
													<strong>{issue.name}</strong>
													<button
														title={t("Dismiss")}
														onClick={() =>
															setIssues((old) => old.filter((i) => i !== issue))
														}
													>
														<X />
													</button>
												</div>
												<small className="warning">
													{diagnostic(issue.error, lang)}
												</small>
												{issue.data && robot && (
													<button
														onClick={() => {
															if (issue.data) mapFields(issue.name, issue.data);
														}}
													>
														{t("Map fields…")}
													</button>
												)}
											</div>
										))}
									</section>
								)}
								<section>
									<h4>{t("Motion data")}</h4>
									<p>
										{clip.rows.length} {t("frames")} · {+clip.fps.toFixed(3)}{" "}
										FPS
									</p>
									<p>{lang === "zh" ? "Z 轴向上" : "Z-up"} · m · rad · XYZW</p>
									<small>{diagnostic(clip.source, lang)}</small>
									<h4>{lang === "zh" ? "根位置 XYZ · m" : "Root XYZ · m"}</h4>
									<code data-testid="root-xyz">
										{stage.row
											.slice(0, 3)
											.map((v) => v.toFixed(3))
											.join("   ")}
									</code>
									{mode === "Follow" && (
										<small>
											{t(
												"Camera follows the base. Switch to Orbit to see world travel.",
											)}
										</small>
									)}
									{active.past.length > 0 && (
										<button onClick={() => commit(active.original)}>
											<RefreshCcw />
											{t("Restore original")}
										</button>
									)}
								</section>
							</>
						)}
						{tab === "Scene" && (
							<>
								<section className="row">
									<button onClick={() => addShape(false)}>
										<Plus />
										{t("Box")}
									</button>
									<button onClick={() => addShape(true)}>
										<Plus />
										{t("Sphere")}
									</button>
								</section>
								<div className="list">
									{[...active.objects, ...extras].map(itemRow)}
								</div>
								{selected &&
									!selected.link &&
									selected.index < 0 &&
									clip.rows.length > 1 && (
										<section>
											<button
												className="secondary"
												onClick={() => animate(selected)}
											>
												{t("Animate in a copy")}
											</button>
											{active.objects.length > 0 && (
												<h4>{t("Replace tracked shape")}</h4>
											)}
											{active.objects.map((o) => (
												<button
													key={o.body.uuid}
													onClick={() => {
														dispose(o.body);
														const replacement = object(
															o.name,
															selected.geometry,
															o.index,
															selected.source,
														);
														patch({
															objects: active.objects.map((t) =>
																t === o ? replacement : t,
															),
														});
														setExtras(extras.filter((i) => i !== selected));
														choose(replacement);
														setMeasuresOff();
													}}
												>
													{t("Bind to")} {o.name}
												</button>
											))}
										</section>
									)}
								<button onClick={open}>
									<FolderOpen />
									{t("Import mesh")}
								</button>
							</>
						)}
					</aside>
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
						<>
							<div className="dock">
								<select
									aria-label={t("Camera")}
									value={mode}
									onChange={(e) => setMode(e.target.value)}
								>
									<option value="Orbit">{t("Orbit")}</option>
									<option value="Follow">{t("Follow")}</option>
									<option value="Locked">{t("Locked")}</option>
								</select>
								<button
									title={t("Reset View")}
									onClick={() => view.current?.focus()}
								>
									<Scan />
								</button>
								<i />
								<Display
									stage={display}
									toggle={toggleDisplay}
									side={studio.displaySide}
								/>
								{robot && (
									<button
										title={t(
											"Green for ground, yellow for objects, purple for nearby links, red for self-collisions",
										)}
										aria-pressed={display.flags.includes("Contacts")}
										onClick={() => toggleDisplay("Contacts")}
									>
										<CircleDot />
										{t("Contact")}
									</button>
								)}
								{hasBvh && (
									<>
										<button
											title={t("Switch BVH to skeleton")}
											aria-pressed={bvhMode === "skeleton"}
											onClick={() => void switchBvhMode("skeleton")}
										>
											<Bone />
											{t("Skeleton")}
										</button>
										<button
											title={t("Switch BVH to SMPL skinned human")}
											aria-pressed={bvhMode === "skin"}
											onClick={() => void switchBvhMode("skin")}
										>
											{t("SMPL Skin")}
										</button>
									</>
								)}
								{current > 0 ? (
									<button
										className="drag-pose"
										title={
											stage.ik
												? lang === "zh"
													? "关闭 IK 拖动"
													: "Disable IK drag"
												: t("Allow dragging robot joints in 3D")
										}
										aria-pressed={!stage.poseLocked && measure === "off"}
										disabled={measure !== "off" || compare || p.playing}
										onClick={() =>
											setPoseDrag(stage.poseLocked ? "joint" : "locked")
										}
									>
										<Hand />
										{stage.ik ? "IK" : t("Drag pose")}
									</button>
								) : (
									<button
										title={t("Orbit over links")}
										aria-pressed={flags.includes("Orbit drag")}
										disabled={measure !== "off" || mode === "Locked"}
										onClick={() => toggle("Orbit drag")}
									>
										<Orbit />
									</button>
								)}
								<select
									aria-label={t("View direction")}
									value=""
									onChange={(e) => view.current?.orient(e.target.value)}
								>
									<option disabled value="">
										{t("View")}
									</option>
									{(
										["Front", "Back", "Left", "Right", "Top", "Bottom"] as const
									).map((n) => (
										<option key={n} value={n}>
											{t(n)}
										</option>
									))}
								</select>
								<i />
								<button
									title={t("Measure two points")}
									aria-pressed={measure === "points"}
									onClick={() => {
										p.play(false);
										const next = measure === "points" ? "off" : "points";
										setMeasure(next);
										if (next !== "off") setPoseDrag("locked");
										setMarks([]);
									}}
								>
									<Ruler />
								</button>
								<button
									title={t("Ray distance probe")}
									aria-pressed={measure === "ray"}
									onClick={() => {
										p.play(false);
										const next = measure === "ray" ? "off" : "ray";
										setMeasure(next);
										if (next === "ray") {
											setPoseDrag("locked");
											setSliders(false);
										}
									}}
								>
									<Crosshair />
								</button>
								<button title={t("Expand")} onClick={() => expand(!wide)}>
									{wide ? <Minimize /> : <Maximize />}
								</button>
							</div>
							{!p.playing && (
								<div className="hint">
									{measure === "points"
										? t("Pick two surfaces or the ground")
										: measure === "ray"
											? probe
												? t(
														"Drag rings to rotate · Click an axis to aim · Click elsewhere to move origin",
													)
												: t("Click a surface or ground to place spatial axes")
											: compare
												? t("Original · read only")
												: stage.ik
													? lang === "zh"
														? "IK 拖动 · 按住 Shift 水平移动"
														: "IK drag · Hold Shift to move horizontally"
													: stage.poseLocked
														? t(
																"Pose drag locked · Drag to orbit · Click Drag pose to edit in 3D",
															)
														: displayFlags.includes("Orbit drag") &&
																mode !== "Locked"
															? t(
																	"Drag anywhere to orbit · Turn off orbit over links to pose",
																)
															: t(
																	"Drag a joint to pose　·　Shift + drag base to lift",
																)}
								</div>
							)}
						</>
					)}
					{notice && (
						<button className="notice" onClick={() => message("")}>
							{diagnostic(notice, lang)}
							<X />
						</button>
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
								key={active.id}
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
												commit(edit(base, p.frame, ops, blend), ops, base);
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
							? "URDF　 SDF　 STL　 OBJ　 GLB　 CSV　 TSV　 JSON　 JSONL　 NPZ　 NPY　 PKL　 PT　 BVH　 PY"
							: t("Z-up　 ·　 metres")}
					</span>
				</div>
			)}
			{drag && <div className="shade drop">{t("Release to open locally")}</div>}
			{meshFile && (
				<MeshPreview source={meshFile} close={() => previewMesh(undefined)} />
			)}
			{popup && (
				<div className="shade">
					<div className="modal">
						{pending ? (
							<Mapping request={pending} key={pending.name} />
						) : busy ? (
							<>
								<h3>
									<LoaderCircle className="spin" />
									{diagnostic(busy, lang)}
								</h3>
								<button onClick={cancelJob}>{t("Cancel")}</button>
							</>
						) : (
							<>
								<button
									className="close"
									title={t("Close")}
									onClick={() => show("")}
								>
									<X />
								</button>
								<h2>
									{dialog === "Help" ||
									dialog === "Import report" ||
									dialog === "New session" ||
									dialog === "Export copy"
										? t(dialog)
										: diagnostic(dialog, lang)}
								</h2>
								{dialog === "Help" && (
									<>
										<p>
											<a
												href={repository}
												target="_blank"
												rel="noopener noreferrer"
											>
												GitHub · zsp-motion-viewer
											</a>
											<br />
											{t("Found a problem? ")}
											<a
												href={`${repository}/issues/new`}
												target="_blank"
												rel="noopener noreferrer"
											>
												{t("Open an issue")}
											</a>
											{t(
												". If you find this tool useful, please give it a star on GitHub!",
											)}
										</p>
										<p>
											{t(
												"For personal use only. Commercial use and direct or indirect financial gain are prohibited.",
											)}
											<br />
											{[
												["LICENSE.txt", "中文许可协议"],
												["LICENSE.en.txt", "English license"],
												["THIRD_PARTY_NOTICES.txt", t("Third-party notices")],
											].map(([path, label], index) => (
												<span key={path}>
													{index > 0 && " · "}
													<a
														href={`${import.meta.env.BASE_URL}${path}`}
														target="_blank"
														rel="noopener noreferrer"
													>
														{label}
													</a>
												</span>
											))}
										</p>
										<p>{t("help:1")}</p>
										<p>{t("help:2")}</p>
										<p>{t("help:3")}</p>
										<p>{t("help:4")}</p>
										<p>{t("help:5")}</p>
										<small>
											{t(
												"Files are processed locally. Refreshing clears unsaved edits. Imported SMPL models may remain in browser storage until you clear site data.",
											)}
										</small>
									</>
								)}
								{dialog === "Import report" &&
									[...new Set(warnings)].map((w) => (
										<p key={w}>{diagnostic(w, lang)}</p>
									))}
								{dialog === "New session" && (
									<>
										<p>
											{t("Remove all assets and unsaved edits from this tab?")}
										</p>
										<button className="primary" onClick={reset}>
											<Trash2 />
											{t("Clear session")}
										</button>
									</>
								)}
								{dialog === "Export copy" && (
									<>
										<p>
											{t(
												"Export the displayed pose sequence in metres, radians and XYZW, Z up. JSON and NPZ include joint names, times and object tracks. CSV loses object names. NPY stores only root + joints, without timing.",
											)}
										</p>
										<p>
											{t(
												"Extra source fields, meshes, efforts and velocities are omitted.",
											)}
										</p>
										<div className="row">
											{["json", "npz", "csv", "npy"].map((x) => (
												<button
													className="secondary"
													disabled={x === "npy" && !!clip.tracks.length}
													key={x}
													onClick={() => save(x)}
												>
													{x.toUpperCase()}
												</button>
											))}
										</div>
									</>
								)}
							</>
						)}
					</div>
				</div>
			)}
		</main>
	);
}
const root = document.getElementById("root");
if (root)
	createRoot(root).render(
		<LangProvider>
			<App />
		</LangProvider>,
	);
