import { names, qualityCsv } from "./qualityCsv";
import { download } from "./video";
import { diagnostic } from "../i18n/diagnostics";
import { lazyTool } from "../LazyTool";
import { loadBatch } from "../loadModule";
import { useEffect, useMemo, useRef, useState } from "react";
import {
	Activity,
	Layers,
	Footprints,
	Scissors,
	Move3d,
	ListFilter,
	FolderOpen,
	Video,
	Star,
	X,
	PanelsTopLeft,
	ChevronLeft,
	ChevronRight,
	Square,
} from "lucide-react";
import type { Clip } from "../motion";
import { RobotSelect } from "../RobotSelect";
import { defaults } from "../RobotTools";
import { links } from "../scene";
import type { ModelOption } from "../motion/roster";
import { libraryKey, type Library, type Take } from "../motion/library";
import type { RobotLimitConfig } from "../limits";
import type { Item, Stage, viewer } from "../view";
import { LoopBound, usePlayer } from "../Timeline";
import { useLang } from "../i18n";
import {
	scan,
	displayLimit,
	thresholds,
	feetOf,
	duration,
	type Report,
	type Kind,
} from "./quality";
import { trim, join, mirror, referenceRow, errors } from "./clips";
import { lockFoot } from "./ik";
import "./studio.css";

const Batch = lazyTool(loadBatch);
type Inputs = {
	compareModels: (
		pair?: [string, string],
		selected?: [number?, number?],
	) => void;
	models: ModelOption[];
	activeKey: string;
	libraries: Map<string, Library>;
	batchSettings: import("../motion/useBatch").BatchSettings;
	downloads: import("../motion/units").PlainExports;
	compact: boolean;
	wide: boolean;
	stage: Stage;
	extras: Item[];
	takes: Take[];
	current: number;
	p: ReturnType<typeof usePlayer>;
	view: React.RefObject<ReturnType<typeof viewer> | null>;
	limits?: RobotLimitConfig;
	activate: (i: number) => void;
	patch: (part: Partial<Take>) => void;
	message: (s: string) => void;
	save: () => void;
	open: () => void;
	beforeOpen: () => void;
	setIk: (enabled: boolean) => void;
	derive: (fn: (a: Clip) => Clip, preview?: boolean) => void;
	commit: (clip: Clip) => void;
	readOnly: boolean;
	busy: boolean;
	skin: boolean;
};
const tools = [
	["质量检查", "Quality", Activity],
	["动作对比", "Compare", Layers],
	["足端分析", "Feet", Footprints],
	["片段编辑", "Edit", Scissors],
	["逆运动学", "IK", Move3d],
	["批量筛选", "Dataset", ListFilter],
	["项目", "Project", FolderOpen],
	["录制", "Video", Video],
] as const;
const colors: Record<Kind, string> = {
	limit: "#f39b85",
	velocity: "#dcb07a",
	jump: "#de91c9",
	ground: "#ea776e",
	slide: "#81bed6",
	self: "#ef8588",
};
const kinds = Object.keys(colors) as Kind[];
function Plot({
	values,
	frame,
	seek,
	band = false,
	label,
}: {
	values: ArrayLike<number>;
	frame: number;
	seek: (i: number) => void;
	band?: boolean;
	label: string;
}) {
	const ref = useRef<HTMLCanvasElement>(null);
	useEffect(() => {
		const canvas = ref.current,
			ctx = canvas?.getContext("2d");
		if (!canvas || !ctx) return;
		const n = values.length,
			w = canvas.width,
			h = canvas.height;
		ctx.clearRect(0, 0, w, h);
		let max = 0.000001;
		for (let i = 0; i < n; i++)
			if (Number.isFinite(values[i])) max = Math.max(max, Math.abs(values[i]));
		ctx.strokeStyle = "#9bc5ec";
		ctx.fillStyle = "#5899bf";
		ctx.lineWidth = 2;
		ctx.beginPath();
		let open = false;
		for (let i = 0; i < n; i++) {
			const x = (i / (n - 1 || 1)) * w;
			if (band) {
				if (values[i]) ctx.fillRect((i * w) / n, 0, Math.ceil(w / n), h);
				continue;
			}
			if (!Number.isFinite(values[i])) {
				open = false;
				continue;
			}
			const y = h * (0.5 - (0.45 * values[i]) / max);
			if (open) ctx.lineTo(x, y);
			else ctx.moveTo(x, y);
			open = true;
		}
		ctx.stroke();
	}, [values, band]);
	return (
		<button
			className={`studio-plot${band ? " band" : ""}`}
			title={label}
			onClick={(e) => {
				const rect = e.currentTarget.getBoundingClientRect();
				seek(
					Math.round(
						((e.clientX - rect.left) / rect.width) * (values.length - 1),
					),
				);
			}}
		>
			<canvas ref={ref} width={620} height={band ? 24 : 140} />
			<i style={{ left: `${(100 * frame) / (values.length - 1 || 1)}%` }} />
		</button>
	);
}
function Markers({
	events,
	count,
	seek,
	label,
}: {
	events: Report["events"];
	count: number;
	seek: (f: number) => void;
	label: (kind: Kind) => string;
}) {
	const dots = useMemo(() => {
		const bins = new Map<number, Report["events"][number]>();
		for (const event of events) {
			const bin = Math.floor((event.frame / (count - 1 || 1)) * 300);
			if (!bins.has(bin)) bins.set(bin, event);
		}
		return [...bins.values()];
	}, [events, count]);
	return (
		<div className="quality-markers">
			{dots.map((e) => (
				<button
					key={e.frame}
					title={`#${e.frame} · ${label(e.kind)} · ${e.name}`}
					style={{
						left: `${(e.frame / (count - 1 || 1)) * 100}%`,
						background: colors[e.kind],
					}}
					onClick={() => seek(e.frame)}
				/>
			))}
		</div>
	);
}
export function useStudio({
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
	limits,
	activate,
	patch,
	message,
	save,
	open,
	setIk,
	beforeOpen,
	derive,
	commit,
	readOnly,
	busy,
	skin,
}: Inputs) {
	const { lang, t } = useLang(),
		zh = lang === "zh";
	const tr = (cn: string, en: string) => (zh ? cn : en);
	const label = (kind: Kind) => names[kind][zh ? 0 : 1];
	const { robot, clip } = stage;
	const active = takes[current];
	const [shown, show] = useState(false),
		[tab, select] = useState(0);
	const [expandBatch, showBatch] = useState(false);
	const [options, setOptions] = useState(thresholds);
	const [scanErrors, setScanErrors] = useState(new Map<Clip, string>());
	const [reports, setReports] = useState(new Map<Clip, Report>());
	const [progress, setProgress] = useState(""),
		[batch, setBatch] = useState<
			undefined | { ids: number[]; csv: boolean; zh: boolean }
		>(undefined);
	const [filter, setFilter] = useState<Kind | "">(""),
		[page, toPage] = useState(0);
	const [trackBoth, setTrackBoth] = useState(false);
	const [split, setSplit] = useState(false);
	const [reference, setReference] = useState(-1),
		[offset, setOffset] = useState(0),
		[align, setAlign] = useState(false),
		[channel, setChannel] = useState("");
	const [second, setSecond] = useState(0),
		[bridge, setBridge] = useState(8),
		[alignJoin, setAlignJoin] = useState(true);
	const ik = !!stage.ik;
	const [foot, setFoot] = useState(""),
		[locking, setLocking] = useState(false);
	const [query, search] = useState(""),
		[status, setStatus] = useState("");
	const [recording, setRecording] = useState(false);
	const lockJob = useRef<AbortController | undefined>(undefined);
	const report = reports.get(clip);
	const check = shown && (tab === 0 || tab === 2);
	const other = useMemo(
		() => takes.filter((_t, i) => i > 0 && i !== current),
		[takes, current],
	);
	const [rightId, setRightId] = useState<number>();
	const rightGroup = useMemo(
		() =>
			rightId === undefined
				? undefined
				: [...libraries.values()].find((group) =>
						group.takes.some((t) => t.id === rightId),
					),
		[libraries, rightId],
	);
	const rightKey = rightGroup && libraryKey(rightGroup);
	const multi = !!rightGroup && shown && tab === 1;
	const refRobot = multi ? rightGroup.robot : robot;
	const referenceId = reference === -1 ? active.sourceId : reference;
	const refTake = multi
		? rightGroup.takes.find((t) => t.id === rightId)
		: referenceId === undefined
			? other[0]
			: other.find((t) => t.id === referenceId);
	const ref = refTake?.clip ?? active.original;
	const [displayRight, setDisplayRight] = useState(false);
	const [layers, setLayers] = useState(new Map<string, string[]>());
	// Keep choices attached to models when the pair swaps sides. Leaving
	// comparison restores the independent single-robot display settings.
	useEffect(() => {
		if (!multi) {
			setDisplayRight(false);
			setLayers((old) => (old.size ? new Map() : old));
		}
	}, [multi]);
	const peerItems = useMemo(
		() =>
			multi && refRobot && refTake
				? [...links(refRobot), ...refTake.objects]
				: [],
		[multi, refRobot, refTake],
	);
	const leftLayers = layers.get(activeKey) ?? defaults;
	const orbit = stage.flags.includes("Orbit drag");
	const leftFlags = useMemo(
		() => (orbit ? [...leftLayers, "Orbit drag"] : leftLayers),
		[orbit, leftLayers],
	);
	function toggleLayer(layer: string) {
		const key = displayRight ? rightKey : activeKey;
		if (!key) return;
		setLayers((old) => {
			const flags = old.get(key) ?? defaults;
			return new Map(old).set(
				key,
				flags.includes(layer)
					? flags.filter((id) => id !== layer)
					: [...flags, layer],
			);
		});
	}
	const next = other.find((t) => t.id === second) ?? other[0];
	const comparing = shown && tab === 1 && (current > 0 || multi);
	const comparingChannel =
		!multi && robot?.joints.some((j) => j.joint === channel) ? channel : "";
	// A static left robot must not turn a moving right clip into a one-frame timeline.
	const rightClock = usePlayer(ref);
	const rightDrives = multi && clip.rows.length === 1 && ref.rows.length > 1;
	const clock = rightDrives ? rightClock : p;
	const stopRight = rightClock.play;
	useEffect(() => {
		if (!rightDrives || busy) stopRight(false);
	}, [rightDrives, busy, stopRight]);
	function chooseRight(id: number) {
		p.seek(0);
		rightClock.reset();
		setRightId(id);
	}
	const leftClip = useMemo(
		() =>
			rightDrives
				? {
						...clip,
						rows: ref.times.map(() => clip.rows[0]),
						times: ref.times,
						fps: ref.fps,
					}
				: clip,
		[rightDrives, clip, ref],
	);
	const rightClip = useMemo(
		() =>
			multi && ref.rows.length === 1
				? {
						...ref,
						rows: clip.times.map(() => ref.rows[0]),
						times: clip.times,
						fps: clip.fps,
					}
				: ref,
		[multi, clip, ref],
	);
	const stats = useMemo(
		() =>
			comparing && robot
				? errors(
						leftClip,
						rightClip,
						robot,
						comparingChannel,
						offset,
						align,
						refRobot,
					)
				: undefined,
		[
			comparing,
			leftClip,
			rightClip,
			robot,
			comparingChannel,
			offset,
			align,
			refRobot,
		],
	);
	if (comparing && refRobot) {
		stage.referenceRobot = refRobot;
		stage.reference = referenceRow(
			leftClip,
			rightClip,
			refRobot,
			clock.frame,
			offset,
			align,
		);
		stage.split = split || multi;
		stage.splitTrack = stage.split && trackBoth && stage.mode !== "Locked";
		if (multi && rightKey) {
			stage.flags = leftFlags;
			stage.displayRight = displayRight;
			stage.peer = {
				robot: refRobot,
				clip: ref,
				row: stage.reference ?? ref.rows[0],
				items: peerItems,
				trailOffset: align
					? clip.rows[0].slice(0, 3).map((v, k) => v - ref.rows[0][k])
					: undefined,
				flags: layers.get(rightKey) ?? defaults,
			};
		}
	}
	const feet = useMemo(() => (robot ? feetOf(robot) : []), [robot]),
		target = feet.find((l) => l.name === foot) ?? feet[0];
	const [revision, retry] = useState(0);
	const [paused, pauseScan] = useState(false);
	const latestReports = useRef(reports);
	latestReports.current = reports;
	const cache = useRef({ robot, limits, options, revision, extras, takes });
	useEffect(() => {
		const bindings = new Map(cache.current.takes.map((t) => [t.id, t.objects]));
		const changed =
			takes.some(
				(t) => bindings.has(t.id) && bindings.get(t.id) !== t.objects,
			) ||
			cache.current.robot !== robot ||
			cache.current.extras !== extras ||
			cache.current.limits !== limits ||
			cache.current.options !== options;
		const force = cache.current.revision !== revision;
		cache.current = { robot, limits, options, revision, extras, takes };
		if (changed || force) setScanErrors(new Map());
		if (changed) setReports(new Map());
		else if (latestReports.current.size) {
			const keep = new Set(takes.flatMap((t) => [t.clip, t.original]));
			if ([...latestReports.current.keys()].some((c) => !keep.has(c)))
				setReports((old) => new Map([...old].filter(([c]) => keep.has(c))));
		}
		const controller = new AbortController();
		const { signal } = controller;
		setProgress("");
		if (!robot || paused || busy || (!check && !batch)) return;
		const selected = batch && new Set(batch.ids);
		const work = selected
			? takes.slice(1).filter((t) => selected.has(t.id))
			: current
				? [{ ...takes[current], clip }]
				: [];
		async function run() {
			if (!robot) return;
			const csv = batch?.csv ? qualityCsv(batch.zh) : undefined;
			for (const [i, take] of work.entries()) {
				const { clip: c, objects } = take;
				if (!csv && !changed && !force && latestReports.current.has(c))
					continue;
				try {
					const result = await scan(
						c,
						robot,
						limits,
						options,
						signal,
						(v) =>
							setProgress(`${i + 1}/${work.length} · ${Math.round(v * 100)}%`),
						[...extras, ...objects],
						csv ? Infinity : displayLimit,
					);
					if (signal.aborted) return;
					csv?.add(take, result);
					if (result.events.length > displayLimit)
						result.events.length = displayLimit;
					setReports((old) => new Map(old).set(c, result));
				} catch (e) {
					if (signal.aborted) return;
					if (!batch) throw e;
					setReports((old) => {
						if (!old.has(c)) return old;
						const next = new Map(old);
						next.delete(c);
						return next;
					});
					csv?.add(take, String(e));
					setScanErrors((old) => new Map(old).set(c, String(e)));
				}
			}
			if (csv && !signal.aborted && work.length)
				download(csv.blob(), "motion-quality.csv");
		}
		const timer = setTimeout(() => {
			run()
				.catch((e) => {
					if (!signal.aborted) message(String(e));
				})
				.finally(() => {
					if (!signal.aborted) {
						setProgress("");
						setBatch(undefined);
					}
				});
		}, 120);
		return () => {
			clearTimeout(timer);
			controller.abort();
		};
	}, [
		check,
		clip,
		extras,
		batch,
		robot,
		takes,
		limits,
		options,
		current,
		paused,
		busy,
		revision,
		message,
	]);
	const owner = useRef({ id: active.id, robot });
	useEffect(() => {
		if (owner.current.id === active.id && owner.current.robot === robot) return;
		owner.current = { id: active.id, robot };
		setReference(-1);
		if (active.sourceId !== undefined) {
			setOffset(0);
			setSplit(true);
		}
		pauseScan(false);
		toPage(0);
		lockJob.current?.abort();
	}, [active.id, robot, active.sourceId]);
	// biome-ignore lint/correctness/useExhaustiveDependencies: Cancel IK when the source changes, import starts or the component unmounts.
	useEffect(() => {
		return () => lockJob.current?.abort();
	}, [clip, busy]);
	useEffect(() => {
		if (!robot) {
			setSplit(false);
			setTrackBoth(false);
			setAlign(false);
			setOffset(0);
			show(false);
			view.current?.stopRecording();
		}
	}, [robot, view]);
	function toggle(open: boolean) {
		show(open);
		if (ik) setIk(false);
		if (open) {
			beforeOpen();
			pauseScan(false);
		} else {
			setRightId(undefined);
			setBatch(undefined);
			showBatch(false);
			lockJob.current?.abort();
		}
	}
	const matching = useMemo(
		() =>
			takes
				.map((t, i) => ({ t, i }))
				.filter(
					({ t, i }) =>
						i > 0 &&
						t.clip.name.toLowerCase().includes(query.toLowerCase()) &&
						(!status ||
							(status === "favorite"
								? t.favorite
								: status === "self"
									? !!reports.get(t.clip)?.self.frames
									: status === "issues"
										? !!reports.get(t.clip)?.total
										: status === "unmarked"
											? !t.tag
											: t.tag === status)),
				),
		[takes, query, status, reports],
	);
	function step(direction: number) {
		const at = matching.findIndex((v) => v.i === current);
		if (matching.length)
			activate(
				matching[
					at < 0
						? direction > 0
							? 0
							: matching.length - 1
						: (at + direction + matching.length) % matching.length
				].i,
			);
	}
	useEffect(() => {
		if (!shown || tab !== 5 || busy) return;
		function key(e: KeyboardEvent) {
			if (
				e.target instanceof HTMLInputElement ||
				e.target instanceof HTMLSelectElement
			)
				return;
			if (e.key === "PageDown" || e.key === "PageUp") {
				e.preventDefault();
				step(e.key === "PageDown" ? 1 : -1);
			}
		}
		window.addEventListener("keydown", key);
		return () => window.removeEventListener("keydown", key);
	});
	function startBatch(ids: number[], csv = false) {
		pauseScan(false);
		setBatch({ ids, csv, zh });
		retry((n) => n + 1);
	}
	const events = useMemo(
		() => report?.events.filter((e) => !filter || filter === e.kind) ?? [],
		[report, filter],
	);
	const pageNumber = Math.min(
		page,
		Math.max(0, Math.ceil(events.length / 50) - 1),
	);
	const tags = [
		["pass", "合格", "Pass"],
		["review", "待查", "Review"],
		["reject", "不合格", "Reject"],
	] as const;
	const stop = () => view.current?.stopRecording();
	function record() {
		try {
			if (!view.current) return;
			view.current.record(clip.name, (error) => {
				setRecording(false);
				if (error) message(error);
			});
			setRecording(true);
		} catch (e) {
			message(String(e));
		}
	}
	async function lock() {
		if (!target || !robot || locking) return;
		const job = new AbortController();
		lockJob.current = job;
		p.play(false);
		setLocking(true);
		try {
			const result = await lockFoot(
				robot,
				clip,
				target,
				p.frame,
				p.start,
				p.end,
				job.signal,
				limits,
			);
			if (!job.signal.aborted) {
				commit(result.clip);
				message(
					tr("锁定完成，最大残差 ", "Lock applied · max residual ") +
						(result.peak * 1000).toFixed(1) +
						" mm",
				);
			}
		} catch (e) {
			if (!job.signal.aborted) message(String(e));
		} finally {
			setLocking(false);
		}
	}
	const title = tr("动作工具", "Motion tools");
	const toolsButton = robot && (
		<button
			className="studio-trigger"
			title={title}
			aria-pressed={shown && !wide}
			onClick={() => toggle(wide || !shown)}
		>
			<PanelsTopLeft />
			<span>{title}</span>
		</button>
	);
	const needsMotion = [0, 1, 2, 3].includes(tab) && !current && !multi;
	const device = tr("当前动作", "Current clip");
	const markers = report && (
		<Markers
			events={shown && tab === 0 ? events : report.events}
			count={clip.rows.length}
			seek={p.seek}
			label={label}
		/>
	);
	const recordingButton = recording && (
		<button
			className="record-stop"
			title={tr("停止并下载", "Stop and download")}
			onClick={stop}
		>
			<Square /> REC
		</button>
	);
	const multiButton = (
		<button
			data-testid="compare-demo"
			className="secondary"
			aria-pressed={multi}
			disabled={busy || !!batch}
			onClick={() => compareModels()}
		>
			{tr("多机器人对比", "Multi-robot")}
		</button>
	);
	const panel = shown && robot && (
		<aside className="studio" data-testid="motion-tools">
			<div className="studio-top">
				<div className="between">
					<h3>{title}</h3>
					<button
						title={tr("关闭工具", "Close tools")}
						onClick={() => toggle(false)}
					>
						<X />
					</button>
				</div>
				<div className="studio-tabs">
					{tools.map(([cn, en, Icon], i) => (
						<button
							key={en}
							data-tool={i}
							aria-pressed={i === tab}
							onClick={() => {
								select(i);
								if (i !== 1) setRightId(undefined);
								if (ik) setIk(false);
								pauseScan(false);
								lockJob.current?.abort();
							}}
						>
							<Icon />
							{tr(cn, en)}
						</button>
					))}
				</div>
			</div>
			{tab === 1 && (
				<section className="compare-mode">
					<button
						aria-pressed={!multi}
						onClick={() => {
							setRightId(undefined);
							setSplit(true);
							setTrackBoth(false);
							setReference(-1);
							setOffset(0);
							setAlign(false);
						}}
					>
						{tr("同机器人对比", "Same robot")}
					</button>
					{multiButton}
				</section>
			)}
			{multi && rightKey && (
				<section className="pair-pickers">
					<small>
						{tr(
							"点击左、右视口或下方名称，分别调节「显示」和「接触」。",
							"Click either view or its label to adjust Display and Contact.",
						)}
					</small>
					<RobotSelect
						label={tr("左侧机器人", "Left robot")}
						options={models}
						value={activeKey}
						change={(key) =>
							compareModels(
								key === rightKey ? [rightKey, activeKey] : [key, rightKey],
								key === rightKey ? [rightId, active.id] : [undefined, rightId],
							)
						}
					/>
					<label>
						{tr("左侧动作", "Left motion")}
						<select
							value={current}
							onChange={(e) => {
								rightClock.reset();
								activate(+e.target.value);
							}}
						>
							{takes.map((t, i) => (
								<option key={t.id} value={i}>
									{i ? t.clip.name : tr("初始姿态", "Rest pose")}
								</option>
							))}
						</select>
					</label>
					<RobotSelect
						label={tr("右侧机器人", "Right robot")}
						options={models}
						value={rightKey}
						change={(key) =>
							compareModels(
								key === activeKey ? [rightKey, activeKey] : [activeKey, key],
								key === activeKey
									? [rightId, active.id]
									: [active.id, undefined],
							)
						}
					/>
					<label>
						{tr("右侧动作", "Right motion")}
						<select
							value={rightId}
							onChange={(e) => {
								chooseRight(+e.target.value);
							}}
						>
							{rightGroup.takes.map((t, i) => (
								<option key={t.id} value={t.id}>
									{i ? t.clip.name : tr("初始姿态", "Rest pose")}
								</option>
							))}
						</select>
					</label>
					{(!current || refTake === rightGroup.takes[0]) && (
						<small>
							{tr(
								"未选动作的一侧显示初始姿态。",
								"A side without a motion holds its rest pose.",
							)}
						</small>
					)}
				</section>
			)}
			{tab !== 5 && !multi && (
				<section>
					<label>
						{device}
						<select value={current} onChange={(e) => activate(+e.target.value)}>
							{takes.map((t, i) => (
								<option key={t.id} value={i}>
									{i ? t.clip.name : tr("初始姿态", "Rest pose")}
								</option>
							))}
						</select>
					</label>
				</section>
			)}
			{needsMotion ? (
				<section>
					{tr("请先载入并选择动作。", "Load and select a motion first.")}
				</section>
			) : (
				<>
					{compact && current > 0 && (tab === 3 || tab === 4) && (
						<section className="studio-grid">
							<div>
								{t("Loop start")}
								<LoopBound
									label={t("Loop start")}
									value={p.start}
									min={0}
									max={p.end}
									pause={() => p.play(false)}
									commit={p.from}
								/>
							</div>
							<div>
								{t("Loop end")}
								<LoopBound
									label={t("Loop end")}
									value={p.end}
									min={p.start}
									max={p.last}
									pause={() => p.play(false)}
									commit={p.to}
								/>
							</div>
						</section>
					)}
					{(check || tab === 5) && progress && (
						<section className="between">
							<span>
								{tr("检查中", "Scanning")} · {progress}
							</span>
							<button
								onClick={() => {
									pauseScan(true);
									setBatch(undefined);
								}}
							>
								{tr("取消", "Cancel")}
							</button>
						</section>
					)}
					{check && (
						<section>
							<div className="between">
								<h4>
									{tab === 2
										? tr("支撑与滑动", "Stance and slip")
										: tr("逐帧检查", "Frame checks")}
								</h4>
								<button
									className="secondary"
									onClick={() => {
										setReports((old) => {
											const n = new Map(old);
											n.delete(clip);
											return n;
										});
										pauseScan(false);
										retry((n) => n + 1);
									}}
								>
									{tr("重新检查", "Rescan")}
								</button>
							</div>
							<details>
								<summary>{tr("检测阈值", "Thresholds")}</summary>
								<label>
									{tr("足端接触来源", "Foot contacts")}
									<select
										value={options.contactSource}
										onChange={(e) => {
											pauseScan(false);
											toPage(0);
											setOptions({
												...options,
												contactSource: e.target
													.value as typeof options.contactSource,
											});
										}}
									>
										<option value="auto">
											{tr(
												"自动 · 编辑帧按高度",
												"Auto · height for edited frames",
											)}
										</option>
										<option value="geometry">
											{tr("始终按高度估算", "Height only")}
										</option>
										<option value="recorded">
											{tr("优先原始标注", "Prefer recorded labels")}
										</option>
									</select>
								</label>
								{clip.contacts?.edited?.some(Boolean) && (
									<small>
										{tr(
											"已编辑姿态，原始接触标注可能失效。",
											"Pose edited. Recorded labels may be stale.",
										)}
									</small>
								)}
								<div className="studio-grid">
									{(
										[
											["angle", "跳变 °", "Jump °"],
											["distance", "位移跳变 m", "Step m"],
											["ground", "穿地容差 m", "Depth m"],
											["height", "接触高度 m", "Height m"],
											["speed", "足底速度 m/s", "Slip m/s"],
											["slipDistance", "最小净位移 m", "Min. drift m"],
											["slipTime", "最短滑动时间 s", "Min. slip s"],
											["rapidSlipDistance", "快速滑移 m", "Rapid slip m"],
										] as const
									).map(([key, cn, en]) => (
										<label key={key}>
											{tr(cn, en)}
											<input
												type="number"
												min="0"
												step="any"
												value={options[key]}
												onChange={(e) => {
													const v = e.target.valueAsNumber;
													if (!Number.isFinite(v)) return;
													pauseScan(false);
													toPage(0);
													setOptions({
														...options,
														[key]: Math.max(0, v),
													});
												}}
											/>
										</label>
									))}
								</div>
								<p>
									<small>
										{tr(
											"足底超速且净位移达标时，滑动须持续至少设定时间，并达到本次接触时长的 20%（占比要求最多 0.25 s）。超速期间相对起点的最大位移达到快速滑移和最小净位移两项门槛时，免除时间要求。",
											"Ordinary slips require net drift and sustained speed for the minimum time and 20% of stance (capped at 0.25 s). Both time checks are waived if peak displacement from the start of the overspeed exceeds or meets both distance thresholds.",
										)}
									</small>
								</p>
								<button onClick={() => setOptions(thresholds)}>
									{tr("还原默认值", "Defaults")}
								</button>
							</details>
							{paused && !report && <small>{tr("检查已暂停", "Paused")}</small>}
							{report?.feet.some((f) => f.uncertain > 0) && tab === 0 && (
								<small className="warning">
									{tr(
										"部分支撑帧无法确认接触面或足底，滑移为估计值。详见足端分析。",
										"Surface or sole uncertain in some stance frames. Slip is estimated. See Feet.",
									)}
								</small>
							)}
							{report && tab === 0 && (
								<>
									<p>
										{report.total}{" "}
										{tr(
											"个异常区间 · 点击定位起始帧",
											"events · Click to seek",
										)}
									</p>
									<div data-testid="self-summary">
										<strong>{label("self")}</strong>
										{" · "}
										{report.self.mode === "none"
											? tr("无可检测的连杆对", "No eligible link pairs")
											: report.self.frames
												? tr(
														`${report.self.frames} 帧 · ${report.self.pairs} 对部件`,
														`${report.self.frames} frames · ${report.self.pairs} pairs`,
													)
												: tr("未检出", "None detected")}
										{report.self.mode !== "none" && (
											<small style={{ display: "block", marginTop: 5 }}>
												{report.self.mode === "skin"
													? tr(
															"按蒙皮骨骼包围盒估算",
															"Estimated from skin bone bounds",
														)
													: tr(
															"逐帧检查非相邻部件的网格相交",
															"Mesh intersections between non-adjacent parts",
														)}
											</small>
										)}
									</div>
									<select
										aria-label={tr("异常类别", "Issue type")}
										value={filter}
										onChange={(e) => {
											setFilter(e.target.value as Kind | "");
											toPage(0);
										}}
									>
										<option value="">{tr("全部类别", "All types")}</option>
										{kinds.map((k) => (
											<option key={k} value={k}>
												{label(k)} ·{" "}
												{report.events.filter((e) => e.kind === k).length}
											</option>
										))}
									</select>
									{report.total > report.events.length && (
										<small>
											{tr("列出前一万个区间", "Showing first 10,000 events")}
										</small>
									)}
									{events.length > 50 && (
										<div className="between">
											<button
												disabled={!pageNumber}
												onClick={() => toPage(pageNumber - 1)}
											>
												<ChevronLeft />
											</button>
											{pageNumber + 1} / {Math.ceil(events.length / 50)}
											<button
												disabled={(pageNumber + 1) * 50 >= events.length}
												onClick={() => toPage(pageNumber + 1)}
											>
												<ChevronRight />
											</button>
										</div>
									)}
									{events
										.slice(pageNumber * 50, pageNumber * 50 + 50)
										.map((e) => (
											<button
												className="finding"
												key={e.frame + e.kind + e.name}
												onClick={() => p.seek(e.frame)}
											>
												<span style={{ color: colors[e.kind] }}>
													{label(e.kind)} · #{e.frame}
													{e.end !== e.frame ? `–${e.end}` : ""}
												</span>
												<small>
													{e.name} ·{" "}
													{e.kind === "self"
														? tr(
																`${e.end - e.frame + 1} 帧`,
																`${e.end - e.frame + 1} frames`,
															)
														: `${e.peak.toFixed(3)} ${e.unit}`}
													{e.slip && (
														<>
															<br />
															{e.slip.rapidPeak !== undefined
																? tr(
																		"快速滑移 · 最大位移",
																		"Rapid slip · Peak drift",
																	)
																: tr("净滑移", "Net drift")}{" "}
															{(
																1000 * (e.slip.rapidPeak ?? e.slip.drift)
															).toFixed(1)}{" "}
															mm · {e.slip.seconds.toFixed(3)} s
														</>
													)}
												</small>
											</button>
										))}
									<small>
										{tr(
											"位置显示超限量。足底按局部支撑面估计，其他刚性连杆按世界 Z=0 估计。",
											"Position shows excess. Feet use local support surfaces. Other rigid links use world Z=0.",
										)}
									</small>
								</>
							)}
							{report && tab === 2 && (
								<>
									{!report.feet.length && (
										<small>
											{tr("没有识别到足端连杆。", "No foot links detected.")}
										</small>
									)}
									{report.feet.map((f) => (
										<div className="foot-report" key={f.name}>
											<strong>{f.name}</strong>
											<small>
												{tr("场景表面支撑帧", "Scene support frames")} ·{" "}
												{f.onSurface}
											</small>
											{!!f.uncertain && (
												<small className="warning">
													{tr(
														"支撑面或足底不确定，谨慎解读",
														"Uncertain surface or sole geometry. Interpret with caution.",
													)}{" "}
													· {f.uncertain}
												</small>
											)}
											<small>
												{f.fromFile[p.frame]
													? tr("文件标注", "Recorded")
													: tr("高度估算", "Estimated by height")}{" "}
												·{" "}
												{f.contact[p.frame]
													? tr("支撑", "Stance")
													: tr("摆动", "Swing")}
											</small>
											<Plot
												band
												values={f.contact}
												frame={p.frame}
												seek={p.seek}
												label={f.name}
											/>
											<p>
												{tr("支撑", "Stance")} {f.stance.toFixed(2)} s ·{" "}
												{((100 * f.stance) / duration(clip)).toFixed(1)}%
											</p>
											<p>
												{tr("疑似滑动", "Slip")} {f.slipSeconds.toFixed(2)} s ·{" "}
												{f.stance
													? ((100 * f.slipSeconds) / f.stance).toFixed(1)
													: "0.0"}
												% {tr("支撑时间", "of stance")}
											</p>
											<p>
												{tr("接触期水平路程", "Stance travel")}{" "}
												{f.distance.toFixed(3)} m
											</p>
											<p>
												Z {f.z[p.frame].toFixed(3)} m ·{" "}
												{f.speed[p.frame].toFixed(3)} m/s
											</p>
											<Plot
												values={f.speed}
												frame={p.frame}
												seek={p.seek}
												label={tr("水平速度", "Horizontal speed")}
											/>
											<Plot
												values={f.slipSpeed}
												frame={p.frame}
												seek={p.seek}
												label={tr(
													"足底相对切向速度 m/s",
													"Sole tangential speed relative to support (m/s)",
												)}
											/>
										</div>
									))}
									<small>
										{tr(
											"蓝色区间表示支撑。优先估计物体表面的相对切向滑动，其余按 Z=0 地面估计。水平路程与水平速度取足端原点。疑似滑动按足底接触区域估算，无刚性网格时使用足端原点。",
											"Blue marks stance. Slip is relative to the supporting surface, with Z=0 as fallback. Travel and horizontal speed use the foot origin. Slip uses the sole contact patch, or the origin without a rigid mesh.",
										)}
									</small>
								</>
							)}
						</section>
					)}
					{tab === 1 && stats && (
						<section>
							{!multi && (
								<>
									<div className="row">
										<button
											className="grow"
											aria-pressed={!split}
											onClick={() => {
												setSplit(false);
											}}
										>
											{tr("同步叠加", "Overlay")}
										</button>
										<button
											className="grow"
											aria-pressed={split}
											onClick={() => setSplit(true)}
										>
											{tr("并排对比", "Side by side")}
										</button>
									</div>
									<label>
										{tr("参考动作 · 蓝色", "Reference · blue")}
										<select
											value={refTake?.id ?? 0}
											onChange={(e) => setReference(+e.target.value)}
										>
											<option value="0">
												{tr("当前动作原始版本", "Unedited version")}
											</option>
											{other.map((t) => (
												<option key={t.id} value={t.id}>
													{t.clip.name}
												</option>
											))}
										</select>
									</label>
								</>
							)}
							{stage.split && stage.mode !== "Locked" && (
								<label className="row">
									<input
										type="checkbox"
										checked={trackBoth}
										onChange={(e) => setTrackBoth(e.target.checked)}
									/>
									{tr("分别跟随两侧机器人（XY）", "Track each robot in XY")}
								</label>
							)}
							<label>
								{tr("参考时间偏移 (s)", "Reference offset (s)")}
								<input
									type="number"
									step="0.01"
									value={offset}
									onChange={(e) => {
										const v = e.target.valueAsNumber;
										if (Number.isFinite(v)) setOffset(v);
									}}
								/>
							</label>
							<label className="row">
								<input
									type="checkbox"
									checked={align}
									onChange={(e) => setAlign(e.target.checked)}
								/>
								{tr("对齐首帧根位置", "Align initial root XYZ")}
							</label>
							<label>
								{tr("误差通道", "Error channel")}
								<select
									disabled={multi}
									value={comparingChannel}
									onChange={(e) => setChannel(e.target.value)}
								>
									<option value="">{tr("根位置距离", "Root distance")}</option>
									{robot.joints.map((j) => (
										<option key={j.joint}>{j.joint}</option>
									))}
								</select>
							</label>
							{stats.count > 0 ? (
								<>
									<Plot
										values={stats.values}
										frame={clock.frame}
										seek={clock.seek}
										label={tr("误差曲线", "Error plot")}
									/>
									<p>
										{stage.reference
											? `Δ ${stats.values[clock.frame]?.toFixed(4)} ${stats.unit}`
											: tr("当前帧超出参考范围", "Outside reference range")}
									</p>
									<p>
										RMSE {stats.rmse.toFixed(4)} {stats.unit} · {stats.count}{" "}
										{tr("帧", "frames")}
									</p>
									<button
										className="secondary"
										onClick={() => clock.seek(stats.peak)}
									>
										{tr("峰值", "Peak")} {stats.max.toFixed(4)} {stats.unit} · #
										{stats.peak}
									</button>
								</>
							) : (
								<small>
									{tr("没有重叠的时间区间", "No overlapping samples")}
								</small>
							)}
							<small>
								{multi
									? tr(
											"不同骨架按时间同步，仅比较根位置。",
											"Different rigs sync by time. Only root distance is compared.",
										)
									: tr(
											"按时间插值。关节差值为当前减参考，统计只含重叠帧。",
											"Time-interpolated. Joint error is current minus reference over overlapping samples.",
										)}
							</small>
						</section>
					)}
					{tab === 3 && (
						<section>
							<h4>{tr("生成新片段", "Create a new clip")}</h4>
							<p>
								{tr(
									"裁剪使用循环区间，包含两端。源动作保持不变。",
									"Trim uses both loop endpoints. Original clips are retained.",
								)}
							</p>
							<button
								className="secondary"
								disabled={readOnly || skin || busy}
								onClick={() => derive((c) => trim(c, p.start, p.end))}
							>
								<Scissors />
								{tr("裁剪", "Trim")} #{p.start}–{p.end}
							</button>
							<button
								className="secondary"
								disabled={readOnly || skin || busy}
								onClick={() => derive((c) => mirror(c, robot))}
							>
								{tr("左右镜像 · XZ 平面", "Mirror · XZ plane")}
							</button>
							<small>
								{tr(
									"按左右命名和零位关节轴镜像，适用于左右对称的 Z 向上模型。",
									"Requires symmetric Z-up axes and paired left/right joint names.",
								)}
							</small>
							<label>
								{tr("在末尾拼接", "Append clip")}
								<select
									disabled={!next}
									value={next?.id ?? ""}
									onChange={(e) => setSecond(+e.target.value)}
								>
									{other.map((t) => (
										<option key={t.id} value={t.id}>
											{t.clip.name}
										</option>
									))}
								</select>
							</label>
							<label>
								{tr("插入过渡帧数", "Transition frames")}
								<input
									type="number"
									min="0"
									max="600"
									value={bridge}
									onChange={(e) =>
										setBridge(
											Math.min(600, Math.max(0, Math.floor(+e.target.value))),
										)
									}
								/>
							</label>
							<label className="row">
								<input
									type="checkbox"
									checked={alignJoin}
									onChange={(e) => setAlignJoin(e.target.checked)}
								/>
								{tr("对齐衔接点 XY", "Match root XY")}
							</label>
							<button
								className="primary"
								disabled={!next || busy || skin || readOnly}
								onClick={() =>
									derive((a) => join(a, next.clip, robot, bridge, alignJoin))
								}
							>
								{tr("拼接为副本", "Join as copy")}
							</button>
							{skin && (
								<small>
									{tr(
										"请先切回 BVH 骨架生成副本。",
										"Switch to the BVH skeleton to derive clips.",
									)}
								</small>
							)}
							{readOnly && !skin && (
								<small>
									{tr("请关闭原始对比模式。", "Exit Original mode.")}
								</small>
							)}
						</section>
					)}
					{tab === 4 && (
						<section>
							<button
								className="secondary"
								aria-pressed={ik}
								disabled={readOnly || p.playing || stage.measure !== "off"}
								onClick={() => {
									setIk(!ik);
									if (compact && current > 0 && !ik) show(false);
								}}
							>
								{tr("IK 拖动", "IK drag")}
							</button>
							<small>
								{tr(
									"暂停后点击「IK 拖动」才可拖动手脚，播放后重新锁定。默认沿屏幕平面，Shift 沿水平面，Alt 移动基座。最多联动上游 7 个关节。",
									"Pause and enable IK drag to move a limb in the view plane. Playback locks editing again. Shift for horizontal, Alt for base. Up to seven upstream joints.",
								)}
							</small>
							<h4>{tr("足端锁定", "Foot lock")}</h4>
							{target && current > 0 ? (
								<>
									<select
										value={target.name}
										onChange={(e) => setFoot(e.target.value)}
									>
										{feet.map((l) => (
											<option key={l.name}>{l.name}</option>
										))}
									</select>
									<p>
										{tr(
											"以当前帧的足端位姿为目标，在循环区间求解。目标可能不可达，可撤销。",
											"Match the current foot pose throughout the loop. Reach is limited. Undo is available.",
										)}
									</p>
									<button
										className="primary"
										disabled={readOnly || busy || p.playing}
										onClick={() =>
											locking ? lockJob.current?.abort() : lock()
										}
									>
										{locking
											? tr("取消", "Cancel")
											: `${tr("锁定", "Lock")} #${p.start}–${p.end}`}
									</button>
								</>
							) : (
								<small>
									{tr(
										"需要含足端的动作。",
										"Requires a motion with foot links.",
									)}
								</small>
							)}
						</section>
					)}
					{tab === 5 && (
						<section>
							{robot && (
								<Batch
									settings={batchSettings}
									downloads={downloads}
									expanded={expandBatch}
									robot={robot}
									takes={takes}
									current={current}
									disabled={!!batch || busy}
									preview={
										skin || readOnly ? undefined : (fn) => derive(fn, true)
									}
									scan={startBatch}
								/>
							)}
							<input
								type="search"
								placeholder={tr("搜索动作", "Search clips")}
								value={query}
								onChange={(e) => search(e.target.value)}
							/>
							<select
								aria-label={tr("筛选", "Filter")}
								value={status}
								onChange={(e) => setStatus(e.target.value)}
							>
								<option value="">{tr("全部", "All")}</option>
								<option value="favorite">{tr("收藏", "Favorites")}</option>
								<option value="self">{label("self")}</option>
								{tags.map(([key, cn, en]) => (
									<option key={key} value={key}>
										{tr(cn, en)}
									</option>
								))}
								<option value="unmarked">{tr("未标记", "Unmarked")}</option>
								<option value="issues">
									{tr("发现异常", "With findings")}
								</option>
							</select>
							<div className="between">
								<button
									className="secondary"
									disabled={!matching.length}
									onClick={() => step(-1)}
								>
									<ChevronLeft />
									PgUp
								</button>
								{matching.length} / {takes.length - 1}
								<button
									className="secondary"
									disabled={!matching.length}
									onClick={() => step(1)}
								>
									PgDn
									<ChevronRight />
								</button>
							</div>
							{current > 0 && (
								<>
									<strong className="studio-name">{clip.name}</strong>
									<div className="row review-tags">
										<button
											title={tr("收藏", "Favorite")}
											aria-pressed={!!active.favorite}
											onClick={() => patch({ favorite: !active.favorite })}
										>
											<Star />
										</button>
										{tags.map(([key, cn, en]) => (
											<button
												key={key}
												aria-pressed={active.tag === key}
												onClick={() =>
													patch({ tag: active.tag === key ? undefined : key })
												}
											>
												{tr(cn, en)}
											</button>
										))}
									</div>
								</>
							)}
							<button
								className="secondary"
								disabled={!!batch || busy || takes.length < 2}
								onClick={() => startBatch(takes.slice(1).map((t) => t.id))}
							>
								{tr("批量检查 · 当前骨架", "Scan all · current rig")}
							</button>
							{matching.map(({ t, i }) => (
								<button
									key={t.id}
									className="finding"
									aria-pressed={i === current}
									onClick={() => activate(i)}
								>
									<span>
										{t.favorite ? "★ " : ""}
										{t.clip.name}
									</span>
									<small>
										{scanErrors.has(t.clip) && (
											<span className="warning">
												{diagnostic(scanErrors.get(t.clip) ?? "", lang)}
											</span>
										)}
										{tags.find(([key]) => key === t.tag)?.[zh ? 1 : 2] ?? "—"} ·{" "}
										{reports.get(t.clip)?.total ?? "—"} {tr("异常", "events")}
										{!!reports.get(t.clip)?.self.frames &&
											` · ${label("self")}`}
									</small>
								</button>
							))}
						</section>
					)}
					{tab === 6 && (
						<section>
							<h4>{tr("本地项目", "Local project")}</h4>
							<p>
								{tr(
									"包含各骨架动作、编辑历史、标记、场景、曲线与相机。自定义 URDF、MJCF 和引用资源将嵌入项目。内置 G1、Bumi 与人体模型在打开时重新加载。",
									"Includes motion groups, history, tags, scene, curves and camera. Custom URDF, MJCF and referenced assets are embedded. G1, Bumi and human models reload locally.",
								)}
							</p>
							<button className="primary" disabled={busy} onClick={save}>
								{tr("保存项目", "Save project")}
							</button>
							<button className="secondary" onClick={open}>
								<FolderOpen />
								{tr("打开项目", "Open project")}
							</button>
							<small>
								{tr(
									"也可以直接拖入 .zspmotion 文件。",
									"You can also drop a .zspmotion file.",
								)}
							</small>
						</section>
					)}
					{tab === 7 && (
						<section>
							<h4>{tr("录制三维视口", "Record 3D viewport")}</h4>
							<p>
								{tr(
									"录制期间可以播放动作、旋转视角。停止后下载视频，不含界面和声音。",
									"Play or orbit while recording. Stop to download the video without controls or audio.",
								)}
							</p>
							<button className="primary" onClick={recording ? stop : record}>
								{recording
									? tr("停止并下载视频", "Stop and save video")
									: tr("开始录制", "Start recording")}
							</button>
							<small>WebM / MP4 · ≤ 30 FPS · ≤ 1920 px</small>
						</section>
					)}
				</>
			)}
		</aside>
	);
	const leftLabel = `${multi ? robot?.name : tr("当前", "Current")} · ${clip.name}`;
	const rightLabel = stage.reference
		? `${multi ? refRobot?.name : tr("参考", "Reference")} · ${refTake ? ref.name : tr("当前动作原始版本", "Unedited version")}`
		: tr("当前帧超出参考范围", "Outside reference range");
	const sides = [tr("左", "L"), tr("右", "R")];
	return {
		displaySide: multi ? sides[Number(displayRight)] : undefined,
		setDisplayRight,
		toggleLayer,
		splitLabels: stage.split && (
			<div className="split-labels">
				{[leftLabel, rightLabel].map((label, i) =>
					multi ? (
						<button
							key={sides[i]}
							title={
								i
									? tr("调节右侧显示", "Adjust right display")
									: tr("调节左侧显示", "Adjust left display")
							}
							aria-pressed={displayRight === !!i}
							onClick={() => setDisplayRight(!!i)}
						>
							<b>{sides[i]}</b>
							<span>{label}</span>
							{(i ? stage.peer : stage)?.flags.includes("Contacts") && (
								<i className="contact-on" />
							)}
						</button>
					) : (
						<span key={sides[i]}>{label}</span>
					),
				)}
			</div>
		),
		options,
		setOptions,
		panel,
		markers,
		toolsButton,
		recordingButton,
		multiButton,
		multiActive: multi,
		otherPlayer: rightDrives ? rightClock : undefined,
		compareWith: (id: number) => {
			chooseRight(id);
			setOffset(0);
			setAlign(false);
			setTrackBoth(true);
			setSplit(true);
			select(1);
			toggle(true);
		},
		exportQuality: () => {
			select(5);
			showBatch(true);
			toggle(true);
			startBatch(
				takes
					.slice(1)
					.filter((t) => !batchSettings.excluded.has(t.id))
					.map((t) => t.id),
				true,
			);
		},
		openBatch: () => {
			select(5);
			showBatch(true);
			toggle(true);
		},
		close: () => toggle(false),
	};
}
