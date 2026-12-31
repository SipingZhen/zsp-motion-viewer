import {
	AppWindow,
	Columns2,
	ExternalLink,
	FileCode2,
	Layers,
	LayoutGrid,
	Maximize2,
	Minimize2,
	PanelLeft,
	Plus,
	RotateCcw,
	Rows3,
	X,
	ZoomIn,
	ZoomOut,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Vector3 } from "three";
import { type Key, useLang } from "./i18n";
import { effectiveJointLimits, type RobotLimitConfig } from "./limits";
import type { Clip } from "./motion";
import { derivative, locate, rootSpin } from "./motion/editor";
import { type Probe, sampleProbe } from "./probe";
import { lowest, pose, type Robot } from "./robot";
import type { Item, Stage } from "./view";

const colors = [
	"#a6cef5",
	"#efba7d",
	"#81cfad",
	"#dfa3c3",
	"#b7a4ee",
	"#e0d987",
	"#80cbd8",
	"#f38e81",
];
type Source = "Joint" | "Link" | "Root" | "Object" | "Probe" | "Contact";
type Spec = {
	id: number;
	color: string;
	axis: number;
	pinned?: boolean;
	source: Source;
	name: string;
	metric: string;
};
export type CurvePreset = {
	specs?: Spec[];
	layout: "grid" | "stack";
	limits: boolean;
};
type LimitLine = {
	value: number;
	kind: "min" | "max";
	label: string;
};
type Line = {
	spec: Spec;
	indices: number[];
	values: number[];
	unit: string;
	distance?: number;
	readFrame?: (frame: number) => number;
	color: string;
	limits: LimitLine[];
};
type Rect = { x: number; y: number; w: number; h: number };
type Edge = "n" | "s" | "e" | "w" | "ne" | "nw" | "se" | "sw";

let curveSequence = 0;

const signals = {
	Joint: ["Position", "Velocity", "Acceleration"],
	Link: ["Link Z", "Link Z speed", "Link bottom", "Link X", "Link Y"],
	Root: [
		"Root Z",
		"Root speed",
		"Root spin",
		"Root X",
		"Root Y",
		"Velocity",
		"Acceleration",
	],
	Object: ["Position", "Velocity", "Acceleration"],
	Probe: ["Distance", "Distance speed"],
	Contact: ["Contact"],
};

function metricsFor(source: Source, c: Clip, name: string, robot?: Robot) {
	const list = [...signals[source]];
	if (source === "Joint") {
		const index = robot?.joints.findIndex((j) => j.joint === name) ?? -1;
		if (Number.isFinite(c.velocity?.[0][index])) list.push("Recorded velocity");
		if (Number.isFinite(c.effort?.[0][index])) list.push("Effort");
	}
	return list;
}

function unitFor(
	source: Source,
	name: string,
	metric: string,
	robot?: Robot,
): string {
	let unit = "m";
	if (source === "Contact") return "";
	if (source === "Joint") {
		const j = robot?.joints.find((item) => item.joint === name);
		const angular = j ? j.type !== "prismatic" : true;
		unit = angular ? "°" : "m";
		if (metric === "Effort") return angular ? "N·m" : "N";
		if (metric === "Recorded velocity") return `${unit}/s`;
	} else if (source === "Root") {
		if (metric === "Root speed") return "m/s";
		if (metric === "Root spin") return "rad/s";
	}
	if (metric === "Acceleration") return `${unit}/s²`;
	if (
		metric === "Velocity" ||
		metric === "Link Z speed" ||
		metric === "Distance speed"
	)
		return `${unit}/s`;
	return unit;
}

// Older projects and imported motions can have several tracks with the
// same name. Keep the original names for export and label each curve uniquely.
function objectLabels(c: Clip) {
	const names = new Set(c.tracks.map((track) => track.name));
	const used = new Set<string>();
	return c.tracks.map(({ name }) => {
		let label = name;
		if (used.has(label)) {
			let n = 2;
			do label = `${name} (${n++})`;
			while (names.has(label) || used.has(label));
		}
		used.add(label);
		return label;
	});
}

function fromItem(item: Item, c: Clip): Spec {
	const l = item.link;
	const base = { id: 0, color: colors[0], axis: 1 };
	if (!l)
		return {
			...base,
			source: "Object",
			name:
				objectLabels(c)[c.tracks.findIndex((t) => t.index === item.index)] ??
				item.name,
			metric: "Position",
		};
	if (l.index >= 0)
		return { ...base, source: "Joint", name: l.joint, metric: "Position" };
	if (l.type === "root")
		return { ...base, source: "Root", name: "", metric: "Root Z" };
	return { ...base, source: "Link", name: item.name, metric: "Link Z" };
}

function linkSamples(
	robot: Robot,
	clip: Clip,
	item: Item,
	metric: string,
	frames?: number[],
) {
	const before = robot.root.position.clone(),
		rotation = robot.root.quaternion.clone();
	const saved = robot.joints.map(
		(j) => [j.node.position.clone(), j.node.quaternion.clone()] as const,
	);
	const count = Math.min(1000, clip.rows.length);
	const indices =
		frames ??
		Array.from({ length: count }, (_, i) =>
			Math.round((i * (clip.rows.length - 1)) / (count - 1)),
		);
	let distance = 0;
	const point = new Vector3(),
		prev = new Vector3();
	try {
		const values = indices.map((idx, i) => {
			pose(robot, clip.rows[idx]);
			point.setFromMatrixPosition(item.body.matrixWorld);
			if (i) distance += prev.distanceTo(point);
			prev.copy(point);
			if (metric === "Link bottom") return lowest(item.geometry);
			return metric === "Link X"
				? point.x
				: metric === "Link Y"
					? point.y
					: point.z;
		});
		return { indices, values, distance };
	} finally {
		robot.root.position.copy(before);
		robot.root.quaternion.copy(rotation);
		robot.joints.forEach((j, i) => {
			j.node.position.copy(saved[i][0]);
			j.node.quaternion.copy(saved[i][1]);
		});
		robot.root.updateMatrixWorld(true);
	}
}

function formatNum(v: number) {
	const a = Math.abs(v);
	if (a >= 100) return v.toFixed(1);
	if (a >= 10) return v.toFixed(2);
	return v.toFixed(3);
}

function series(
	spec: Spec,
	c: Clip,
	robot: Robot | undefined,
	items: Item[],
	color: string,
	limitConfig?: RobotLimitConfig,
	liveProbe?: Probe,
	savedProbes?: Probe[],
): Line {
	const { source, name, metric } = spec;
	let unit = "m",
		distance: number | undefined;
	let indices: number[] = [],
		values: number[] = [];
	const limits: LimitLine[] = [];
	let readFrame: Line["readFrame"];
	if (source === "Contact") {
		unit = "";
		indices = c.rows.map((_, i) => i);
		const ci = c.contacts?.names.indexOf(name) ?? -1;
		if (ci >= 0 && c.contacts) {
			values = c.contacts.values.map((r) => r[ci]);
		}
	} else if (source === "Probe") {
		const targetProbe =
			name === "Live probe"
				? liveProbe
				: savedProbes?.find((p) => p.name === name);
		if (targetProbe) {
			({ indices, values } = sampleProbe(targetProbe, c, robot, items));
		}
	} else if (source === "Link" && robot) {
		const item = items.find((i) => i.link && i.name === name);
		if (item) {
			({ indices, values, distance } = linkSamples(robot, c, item, metric));
			if (indices.length < c.rows.length)
				readFrame = (frame) => {
					const speed = metric === "Link Z speed";
					const center = Math.min(c.rows.length - 2, Math.max(1, frame));
					const frames = speed ? [center - 1, center, center + 1] : [frame];
					const sample = linkSamples(robot, c, item, metric, frames);
					return speed
						? derivative(
								sample.values,
								frames.map((i) => c.times[i]),
							)[frame - center + 1]
						: sample.values[0];
				};
		}
	} else {
		indices = c.rows.map((_, i) => i);
		if (source === "Joint") {
			const j = robot?.joints.find((j) => j.joint === name);
			if (j) {
				const angular = j.type !== "prismatic";
				unit = angular ? "°" : "m";
				const scale = angular ? 180 / Math.PI : 1;
				const eff = effectiveJointLimits(robot, j.joint, limitConfig);
				if (metric === "Recorded velocity" || metric === "Effort") {
					const effort = metric === "Effort";
					const rows = effort ? c.effort : c.velocity;
					unit = effort ? (angular ? "N·m" : "N") : `${unit}/s`;
					values =
						rows?.map((r) => r[j.index - 7] * (effort ? 1 : scale)) ?? [];
				} else {
					values = c.rows.map((r) => r[j.index] * scale);
					if (j.eulerAxis || (j.type === "continuous" && metric !== "Position"))
						for (let i = 1; i < values.length; i++)
							values[i] -= 360 * Math.round((values[i] - values[i - 1]) / 360);
				}
				if (metric === "Position" && !j.eulerAxis) {
					if (eff.min !== undefined)
						limits.push({
							value: eff.min * scale,
							kind: "min",
							label: `min ${formatNum(eff.min * scale)}${unit}`,
						});
					if (eff.max !== undefined)
						limits.push({
							value: eff.max * scale,
							kind: "max",
							label: `max ${formatNum(eff.max * scale)}${unit}`,
						});
				} else if (metric === "Velocity" || metric === "Recorded velocity") {
					const vUnit = `${angular ? "°" : "m"}/s`;
					if (eff.velMin !== undefined)
						limits.push({
							value: eff.velMin * scale,
							kind: "min",
							label: `${formatNum(eff.velMin * scale)}${vUnit}`,
						});
					if (eff.velMax !== undefined)
						limits.push({
							value: eff.velMax * scale,
							kind: "max",
							label: `+${formatNum(eff.velMax * scale)}${vUnit}`,
						});
				} else if (metric === "Effort" && eff.effortLimit !== undefined) {
					const eUnit = angular ? "N·m" : "N";
					limits.push(
						{
							value: -eff.effortLimit,
							kind: "min",
							label: `${formatNum(-eff.effortLimit)}${eUnit}`,
						},
						{
							value: eff.effortLimit,
							kind: "max",
							label: `+${formatNum(eff.effortLimit)}${eUnit}`,
						},
					);
				}
			}
		} else if (source === "Object") {
			const track = c.tracks[objectLabels(c).indexOf(name)];
			if (track) values = c.rows.map((r) => r[track.index + 2]);
		} else if (metric === "Root spin") {
			unit = "rad/s";
			values = rootSpin(c);
		} else if (metric === "Root speed") {
			unit = "m/s";
			const components = [0, 1, 2].map((axis) =>
				derivative(
					c.rows.map((row) => row[axis]),
					c.times,
				),
			);
			values = indices.map((i) =>
				Math.hypot(components[0][i], components[1][i], components[2][i]),
			);
		} else
			values = c.rows.map(
				(r) => r[metric === "Root X" ? 0 : metric === "Root Y" ? 1 : 2],
			);
	}
	if (
		["Velocity", "Acceleration", "Link Z speed", "Distance speed"].includes(
			metric,
		)
	) {
		const times = indices.map((i) => c.times[i]);
		values = derivative(values, times, metric === "Acceleration" ? 2 : 1);
		unit += metric === "Acceleration" ? "/s²" : "/s";
	}
	return { spec, unit, indices, values, distance, color, limits, readFrame };
}

type ScaleInfo = {
	unit: string;
	min: number;
	max: number;
	zero: number;
	y: (v: number) => number;
	limits: { value: number; y: number; label: string; kind: "min" | "max" }[];
	color: string;
};

// Retain both extrema of each pixel bucket so brief spikes survive downsampling.
function buildScale(lines: Line[], showLimits: boolean): ScaleInfo {
	let min = Infinity,
		max = -Infinity;
	for (const line of lines) {
		for (const v of line.values) {
			if (!Number.isFinite(v)) continue;
			min = Math.min(min, v);
			max = Math.max(max, v);
		}
		if (showLimits) {
			for (const lim of line.limits) {
				min = Math.min(min, lim.value);
				max = Math.max(max, lim.value);
			}
		}
	}
	if (!Number.isFinite(min) || !Number.isFinite(max)) {
		min = 0;
		max = 1;
	}
	const y = (v: number) =>
		min === max ? 50 : 92 - (84 * (v - min)) / (max - min);
	const deduped: {
		value: number;
		y: number;
		label: string;
		kind: "min" | "max";
	}[] = [];
	if (showLimits) {
		for (const line of lines) {
			for (const lim of line.limits) {
				if (
					deduped.some(
						(d) => d.kind === lim.kind && Math.abs(d.value - lim.value) < 1e-4,
					)
				)
					continue;
				deduped.push({
					value: lim.value,
					y: y(lim.value),
					label: lim.label,
					kind: lim.kind,
				});
			}
		}
	}
	return {
		unit: lines[0].unit,
		min,
		max,
		zero: y(0),
		y,
		limits: deduped,
		color: lines[0].color,
	};
}

function tracePath(
	line: Line,
	start: number,
	end: number,
	width: number,
	y: (v: number) => number,
) {
	const { values, indices } = line;
	if (!values.length) return "";
	const span = Math.max(1, end - start);
	const first = Math.max(0, locate(indices, start) - 1);
	const stop = Math.min(values.length - 1, locate(indices, end) + 1);
	const visible = stop - first + 1;
	let path = "";
	let open = false;
	const add = (i: number) => {
		const v = values[i];
		if (!Number.isFinite(v)) {
			open = false;
			return;
		}
		path +=
			(open ? "L" : "M") +
			(((indices[i] - start) * 1000) / span).toFixed(2) +
			"," +
			y(v).toFixed(2);
		open = true;
	};
	const step = Math.max(1, Math.ceil(visible / width));
	for (let i = first; i <= stop; i += step) {
		let low = -1,
			high = -1;
		let hasGap = false;
		const chunkEnd = Math.min(stop + 1, i + step);
		for (let k = i; k < chunkEnd; k++) {
			const v = values[k];
			if (!Number.isFinite(v)) {
				hasGap = true;
				continue;
			}
			if (low < 0 || v < values[low]) low = k;
			if (high < 0 || v > values[high]) high = k;
		}
		if (low < 0) {
			open = false;
			continue;
		}
		if (hasGap && step > 1) {
			for (let k = i; k < chunkEnd; k++) add(k);
			continue;
		}
		if (
			i === first &&
			low !== first &&
			high !== first &&
			Number.isFinite(values[first])
		)
			add(first);
		add(Math.min(low, high));
		if (low !== high) add(Math.max(low, high));
	}
	if (Number.isFinite(values[stop])) add(stop);
	return path;
}

function exceedsLimit(line: Line, val: number) {
	for (const lim of line.limits) {
		if (lim.kind === "min" && val < lim.value - 1e-4) return true;
		if (lim.kind === "max" && val > lim.value + 1e-4) return true;
	}
	return false;
}

function Plot({
	axisId,
	lines,
	last,
	viewStart,
	viewEnd,
	onZoom,
	onPan,
	onResetZoom,
	times,
	frame,
	hover,
	setHover,
	seek,
	large,
	showLimits,
	onAddToAxis,
	canAdd,
}: {
	axisId: number;
	lines: Line[];
	last: number;
	viewStart: number;
	viewEnd: number;
	onZoom: (factor: number, pivot: number) => void;
	onPan: (deltaFrames: number) => void;
	onResetZoom: () => void;
	times: number[];
	frame: number;
	hover?: number;
	setHover: (i?: number) => void;
	seek: (i: number) => void;
	large: boolean;
	showLimits: boolean;
	onAddToAxis?: () => void;
	canAdd: boolean;
}) {
	const { t } = useLang();
	const plotRef = useRef<HTMLButtonElement>(null);
	const panRef = useRef<{ lastX: number } | null>(null);
	const viewRef = useRef({ viewStart, viewEnd, last, onZoom, onPan });
	viewRef.current = { viewStart, viewEnd, last, onZoom, onPan };
	useEffect(() => {
		const el = plotRef.current;
		if (!el) return;
		const handleWheel = (e: WheelEvent) => {
			const {
				viewStart: s,
				viewEnd: en,
				last: maxF,
				onZoom: zoom,
				onPan: pan,
			} = viewRef.current;
			if (maxF <= 1) return;
			const rect = el.getBoundingClientRect();
			if (!rect.width) return;
			e.preventDefault();
			const span = Math.max(1, en - s);
			if (e.shiftKey || Math.abs(e.deltaX) > Math.abs(e.deltaY)) {
				const delta =
					Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : e.deltaY;
				pan((delta / rect.width) * span);
				return;
			}
			const frac = Math.max(
				0,
				Math.min(1, (e.clientX - rect.left) / rect.width),
			);
			const pivot = s + frac * span;
			zoom(e.deltaY < 0 ? 0.78 : 1 / 0.78, pivot);
		};
		el.addEventListener("wheel", handleWheel, { passive: false });
		return () => el.removeEventListener("wheel", handleWheel);
	}, []);
	const metricLabel = (m: string) => {
		const k = `metric:${m}` as Key;
		return t(k);
	};
	const span = Math.max(1, viewEnd - viewStart);
	const { scales, paths, allLimits } = useMemo(() => {
		const byUnit = new Map<string, Line[]>();
		for (const l of lines) {
			const bucket = byUnit.get(l.unit) ?? [];
			bucket.push(l);
			byUnit.set(l.unit, bucket);
		}
		const unitEntries = [...byUnit.values()];
		const built = unitEntries.map((group) => buildScale(group, showLimits));
		const scaleByUnit = new Map(built.map((s) => [s.unit, s]));
		const width = large ? 1400 : 400;
		const traced = lines.map((l) => {
			const sc = scaleByUnit.get(l.unit) ?? built[0];
			return tracePath(l, viewStart, viewEnd, width, sc.y);
		});
		const combinedLimits = built.flatMap((sc, si) =>
			sc.limits.map((lim) => ({
				...lim,
				side: si === 0 ? ("left" as const) : ("right" as const),
			})),
		);
		return { scales: built, paths: traced, allLimits: combinedLimits };
	}, [lines, viewStart, viewEnd, large, showLimits]);

	const leftScale = scales[0];
	const rightScale = scales.length > 1 ? scales[1] : undefined;
	const cursor = Math.max(0, Math.min(last, hover ?? frame));
	const cursorTime = times[cursor];
	const read = (el: HTMLElement, x: number) => {
		const rect = el.getBoundingClientRect();
		if (!rect.width) return 0;
		const frac = (x - rect.left) / rect.width;
		return Math.max(0, Math.min(last, Math.round(viewStart + frac * span)));
	};
	const xPos = (f: number) => ((f - viewStart) * 1000) / span;
	const unitSummary = scales.map((s) => s.unit).join(" · ");
	const midLeft = (leftScale.min + leftScale.max) / 2;
	const midRight = rightScale ? (rightScale.min + rightScale.max) / 2 : 0;

	return (
		<div className="curve-group">
			<div className="between axis-header">
				<small>
					<strong>
						{t("AxisLabel")} {axisId}
					</strong>{" "}
					· {formatNum(leftScale.min)} – {formatNum(leftScale.max)}{" "}
					{leftScale.unit}
					{rightScale && (
						<>
							{" "}
							| {formatNum(rightScale.min)} – {formatNum(rightScale.max)}{" "}
							{rightScale.unit}
						</>
					)}
				</small>
				<div className="row">
					<small>
						#{cursor}
						{cursorTime !== undefined ? ` · ${cursorTime.toFixed(2)}s` : ""}
					</small>
					{onAddToAxis && (
						<button
							type="button"
							className="axis-add"
							title={`${t("Add curve")} (${t("AxisLabel")} ${axisId})`}
							disabled={!canAdd}
							onClick={onAddToAxis}
						>
							<Plus />
						</button>
					)}
				</div>
			</div>
			<div className={`xy-frame ${rightScale ? "dual-y" : ""}`}>
				<div className="y-ticks y-left" aria-hidden="true">
					<span>{formatNum(leftScale.max)}</span>
					<span>{formatNum(midLeft)}</span>
					<span>{formatNum(leftScale.min)}</span>
				</div>
				<button
					ref={plotRef}
					type="button"
					className="plot"
					title={`${t("Seek to frame")} (${unitSummary})`}
					onClick={(e) => {
						if (e.shiftKey) return;
						seek(read(e.currentTarget, e.clientX));
					}}
					onDoubleClick={onResetZoom}
					onPointerDown={(e) => {
						if (e.button === 1 || (e.button === 0 && e.shiftKey)) {
							e.preventDefault();
							panRef.current = { lastX: e.clientX };
							e.currentTarget.setPointerCapture(e.pointerId);
						}
					}}
					onPointerMove={(e) => {
						if (panRef.current) {
							const rect = e.currentTarget.getBoundingClientRect();
							if (rect.width) {
								const dx = e.clientX - panRef.current.lastX;
								panRef.current.lastX = e.clientX;
								onPan((-dx / rect.width) * span);
							}
							return;
						}
						const idx = read(e.currentTarget, e.clientX);
						setHover(idx);
						if (e.buttons & 1) seek(idx);
					}}
					onPointerUp={(e) => {
						if (panRef.current) {
							panRef.current = null;
							e.currentTarget.releasePointerCapture(e.pointerId);
						}
					}}
					onPointerCancel={() => {
						panRef.current = null;
					}}
					onPointerLeave={() => setHover(undefined)}
				>
					<svg
						viewBox="0 0 1000 100"
						preserveAspectRatio="none"
						aria-hidden="true"
						fill="none"
					>
						<path
							d="M250 0v100M500 0v100M750 0v100M0 25h1000M0 50h1000M0 75h1000"
							stroke={large ? "#ffffff1a" : "#ffffff10"}
						/>
						{leftScale.min < 0 && leftScale.max > 0 && (
							<path d={`M0 ${leftScale.zero}h1000`} stroke="#ffffff38" />
						)}
						{allLimits.map((lim) => (
							<path
								key={`${lim.side}-${lim.kind}-${lim.value.toFixed(4)}`}
								className="limit-line"
								d={`M0 ${lim.y.toFixed(2)}h1000`}
								stroke="#ff5c5c"
								strokeWidth="1.4"
								strokeDasharray="6 4"
							/>
						))}
						{paths.map((d, i) => (
							<path
								key={lines[i].spec.id}
								d={d}
								stroke={lines[i].color}
								strokeWidth="1.6"
							/>
						))}
						{frame >= viewStart && frame <= viewEnd && (
							<path d={`M${xPos(frame)} 0v100`} stroke="var(--text)" />
						)}
						{hover !== undefined && hover >= viewStart && hover <= viewEnd && (
							<path
								d={`M${xPos(hover)} 0v100`}
								stroke="var(--text)"
								strokeDasharray="4 3"
							/>
						)}
					</svg>
					{allLimits.length > 0 && (
						<div className="limit-tags" aria-hidden="true">
							{allLimits.map((lim) => (
								<span
									key={`${lim.side}-${lim.kind}-${lim.value.toFixed(4)}`}
									className={`limit-tag ${lim.side === "right" ? "right" : ""}`}
									style={{ top: `${Math.max(4, Math.min(92, lim.y))}%` }}
								>
									{lim.label}
								</span>
							))}
						</div>
					)}
				</button>
				{rightScale && (
					<div
						className="y-ticks y-right"
						style={{ color: rightScale.color }}
						aria-hidden="true"
					>
						<span>{formatNum(rightScale.max)}</span>
						<span>{formatNum(midRight)}</span>
						<span>{formatNum(rightScale.min)}</span>
					</div>
				)}
			</div>
			<div className={`x-ticks ${rightScale ? "dual-y" : ""}`}>
				<small>{Math.round(viewStart)}</small>
				{large && (
					<>
						<small>{Math.round(viewStart + span * 0.25)}</small>
						<small>{Math.round(viewStart + span * 0.5)}</small>
						<small>{Math.round(viewStart + span * 0.75)}</small>
					</>
				)}
				<small>
					{t("Frame")} {Math.round(viewEnd)}
				</small>
			</div>
			{lines.map((l) => {
				const i = locate(l.indices, cursor);
				const sampled = l.indices[i] !== cursor;
				const val =
					l.readFrame && (sampled || l.spec.metric === "Link Z speed")
						? l.readFrame(cursor)
						: l.values[i];
				const finite = Number.isFinite(val);
				const overNow = finite && showLimits && exceedsLimit(l, val);
				const overAny =
					showLimits &&
					l.limits.length > 0 &&
					l.values.some((v) => Number.isFinite(v) && exceedsLimit(l, v));
				const nameText =
					l.spec.name === "Live probe" ? t("Live probe") : l.spec.name;
				const mText = metricLabel(l.spec.metric);
				const label = nameText
					? `${nameText} · ${mText}`
					: l.spec.metric.startsWith("Root")
						? mText
						: `Root · ${mText}`;
				return (
					<div
						key={l.spec.id}
						className={`curve-value ${overNow ? "over-limit" : ""}`}
						style={{ color: l.color }}
					>
						<span>
							{label}
							{sampled && !l.readFrame ? ` (#${l.indices[i]})` : ""}
							{overAny && <em className="limit-badge">{t("limit")}</em>}
						</span>
						<code>{finite ? `${val.toFixed(3)} ${l.unit}` : t("No hit")}</code>
					</div>
				);
			})}
		</div>
	);
}

function defaultFloatingRect(): Rect {
	const vw = typeof window !== "undefined" ? window.innerWidth : 1440;
	const vh = typeof window !== "undefined" ? window.innerHeight : 900;
	const w = Math.min(980, Math.max(420, vw - 80));
	const h = Math.min(640, Math.max(320, vh - 190));
	return {
		x: Math.max(16, vw - w - 24),
		y: Math.max(68, Math.round((vh - h) / 2) - 20),
		w,
		h,
	};
}

function clampRect(r: Rect): Rect {
	const vw = typeof window !== "undefined" ? window.innerWidth : 1440;
	const vh = typeof window !== "undefined" ? window.innerHeight : 900;
	const w = Math.max(360, Math.min(vw - 16, r.w));
	const h = Math.max(240, Math.min(vh - 16, r.h));
	const x = Math.max(8, Math.min(vw - Math.min(w, 120), r.x));
	const y = Math.max(8, Math.min(vh - 48, r.y));
	return { x, y, w, h };
}

export function Analysis({
	stage,
	target,
	frame,
	seek,
	limitConfig,
	loadLimits,
	clearLimits,
	savedProbes = [],
	recordRequest,
	onRecordHandled,
}: {
	stage: Stage;
	target: Item;
	frame: number;
	seek: (i: number) => void;
	limitConfig?: RobotLimitConfig;
	loadLimits?: () => void;
	clearLimits?: () => void;
	savedProbes?: Probe[];
	recordRequest?: { key: number; name: string };
	onRecordHandled?: (key: number) => void;
}) {
	const { t } = useLang();
	const { robot, items, clip: c, probe } = stage;
	const [large, expand] = useState(false);
	const [maximized, setMaximized] = useState(false);
	const [rect, setRect] = useState<Rect>(defaultFloatingRect);
	const savedRect = useRef<Rect>(rect);
	const [popup, setPopup] = useState<{ win: Window; container: HTMLElement }>();
	const [popupSize, setPopupSize] = useState({ w: 980, h: 640 });
	const [popupBlocked, setPopupBlocked] = useState(false);
	const popupWinRef = useRef<Window | undefined>(undefined);
	const detached = Boolean(popup);
	const expanded = large || detached;
	const [layout, setLayout] = useState<"grid" | "stack">(
		stage.curves?.preset?.layout ?? "grid",
	);
	const [showPicker, setShowPicker] = useState(true);
	const [showLimits, setShowLimits] = useState(
		stage.curves?.preset?.limits ?? true,
	);
	const [hover, setHover] = useState<number>();
	const [viewRange, setViewRange] = useState<[number, number] | null>(null);
	const [custom, set] = useState<Spec[] | undefined>(() =>
		stage.curves?.preset?.specs?.map((s) => ({ ...s, id: ++curveSequence })),
	);
	const edited = useRef(false);
	const prev = useRef({ custom, layout, showLimits });
	useEffect(() => {
		const changed =
			prev.current.custom !== custom ||
			prev.current.layout !== layout ||
			prev.current.showLimits !== showLimits;
		prev.current = { custom, layout, showLimits };
		if (changed) edited.current = true;
		if (edited.current)
			stage.curves?.change({ specs: custom, layout, limits: showLimits });
	}, [custom, layout, showLimits, stage.curves]);
	useEffect(() => {
		if (c) {
			setHover(undefined);
			setViewRange(null);
		}
	}, [c]);
	const lastFrame = Math.max(0, c.rows.length - 1);
	const minSpan = Math.min(lastFrame, 10);
	const prevFrameRef = useRef(frame);
	useEffect(() => {
		const prevFrame = prevFrameRef.current;
		prevFrameRef.current = frame;
		if (frame === prevFrame || lastFrame <= minSpan) return;
		setViewRange((old) => {
			if (!old) return null;
			const [s, en] = old;
			const curSpan = Math.max(minSpan, en - s);
			if (curSpan >= lastFrame - 0.5) return null;
			const delta = frame - prevFrame;
			const playingStep = delta > 0 && delta <= Math.max(5, curSpan * 0.1);
			if (playingStep) {
				const lead = s + curSpan * 0.6;
				if (frame >= s && frame <= lead) return old;
				const ns = Math.max(
					0,
					Math.min(lastFrame - curSpan, frame - curSpan * 0.6),
				);
				return Math.abs(ns - s) < 1e-6 ? old : [ns, ns + curSpan];
			}
			if (frame >= s && frame <= en) return old;
			const ns =
				frame < s && frame <= curSpan * 0.2
					? 0
					: Math.max(0, Math.min(lastFrame - curSpan, frame - curSpan * 0.5));
			return [ns, ns + curSpan];
		});
	}, [frame, lastFrame, minSpan]);
	const viewStart = viewRange
		? Math.max(0, Math.min(lastFrame - minSpan, viewRange[0]))
		: 0;
	const viewEnd = viewRange
		? Math.max(viewStart + minSpan, Math.min(lastFrame, viewRange[1]))
		: lastFrame;
	const isZoomed =
		lastFrame > minSpan && (viewStart > 0.5 || viewEnd < lastFrame - 0.5);
	const zoomFactor =
		lastFrame > 0 ? lastFrame / Math.max(1, viewEnd - viewStart) : 1;

	function zoomAxis(factor: number, pivot: number) {
		if (lastFrame <= minSpan) return;
		setViewRange((old) => {
			const s = old ? old[0] : 0;
			const en = old ? old[1] : lastFrame;
			const curSpan = Math.max(minSpan, en - s);
			const nextSpan = Math.max(minSpan, Math.min(lastFrame, curSpan * factor));
			if (nextSpan >= lastFrame - 0.5) return null;
			const frac = curSpan > 0 ? (pivot - s) / curSpan : 0.5;
			const nextStart = Math.max(
				0,
				Math.min(lastFrame - nextSpan, pivot - frac * nextSpan),
			);
			return [nextStart, nextStart + nextSpan];
		});
	}

	function panAxis(deltaFrames: number) {
		if (lastFrame <= minSpan) return;
		setViewRange((old) => {
			if (!old) return null;
			const curSpan = old[1] - old[0];
			if (curSpan >= lastFrame - 0.5) return null;
			const nextStart = Math.max(
				0,
				Math.min(lastFrame - curSpan, old[0] + deltaFrames),
			);
			return [nextStart, nextStart + curSpan];
		});
	}

	function startRangeDrag(
		mode: "move" | "left" | "right",
		e: React.PointerEvent<HTMLDivElement>,
	) {
		if (lastFrame <= minSpan || e.button !== 0) return;
		e.preventDefault();
		e.stopPropagation();
		const track = e.currentTarget.closest(".x-zoom-track");
		if (!track) return;
		const rect = track.getBoundingClientRect();
		if (!rect.width) return;
		const startX = e.clientX;
		const origStart = viewStart;
		const origEnd = viewEnd;
		const origSpan = origEnd - origStart;
		const el = e.currentTarget;
		el.setPointerCapture(e.pointerId);
		const onMove = (ev: PointerEvent) => {
			const df = ((ev.clientX - startX) / rect.width) * lastFrame;
			if (mode === "move") {
				const ns = Math.max(0, Math.min(lastFrame - origSpan, origStart + df));
				setViewRange([ns, ns + origSpan]);
			} else if (mode === "left") {
				const ns = Math.max(0, Math.min(origEnd - minSpan, origStart + df));
				setViewRange(
					ns <= 0.5 && origEnd >= lastFrame - 0.5 ? null : [ns, origEnd],
				);
			} else {
				const ne = Math.min(
					lastFrame,
					Math.max(origStart + minSpan, origEnd + df),
				);
				setViewRange(
					origStart <= 0.5 && ne >= lastFrame - 0.5 ? null : [origStart, ne],
				);
			}
		};
		const onUp = () => {
			el.removeEventListener("pointermove", onMove);
			el.removeEventListener("pointerup", onUp);
			el.removeEventListener("pointercancel", onUp);
		};
		el.addEventListener("pointermove", onMove);
		el.addEventListener("pointerup", onUp);
		el.addEventListener("pointercancel", onUp);
	}
	const specs = useMemo(
		() => custom ?? [fromItem(target, c)],
		[custom, target, c],
	);
	const names = useMemo(
		() => ({
			Joint: robot?.joints.map((j) => j.joint) ?? [],
			Link: items.filter((i) => i.link).map((i) => i.name),
			Root: [""],
			Object: objectLabels(c),
			Probe: [
				...(probe ? ["Live probe"] : []),
				...savedProbes.map((p) => p.name),
			],
			Contact: c.contacts?.names ?? [],
		}),
		[robot, items, c, probe, savedProbes],
	);

	const handledRecord = useRef(0);
	const activePointerCleanup = useRef<(() => void) | undefined>(undefined);
	useEffect(() => {
		if (!recordRequest || recordRequest.key === handledRecord.current) return;
		handledRecord.current = recordRequest.key;
		onRecordHandled?.(recordRequest.key);
		set((old) => {
			const base = old ?? [fromItem(target, c)];
			if (base.length >= colors.length) return base;
			const color =
				colors.find((col) => !base.some((s) => s.color === col)) ??
				colors[base.length % colors.length];
			const existingMeterAxis = base.find(
				(s) => unitFor(s.source, s.name, s.metric, robot) === "m",
			)?.axis;
			const maxAx = Math.max(0, ...base.map((s) => s.axis));
			return [
				...base,
				{
					id: ++curveSequence,
					color,
					axis: existingMeterAxis ?? maxAx + 1,
					source: "Probe",
					name: recordRequest.name,
					metric: "Distance",
				},
			];
		});
	}, [recordRequest, onRecordHandled, target, robot, c]);

	const axesList = useMemo(
		() => [...new Set(specs.map((s) => s.axis))].sort((a, b) => a - b),
		[specs],
	);
	const nextAxisId = (axesList.at(-1) ?? 0) + 1;

	const groups = useMemo(() => {
		const byAxis = new Map<number, Line[]>(),
			missing: { id: number; label: string }[] = [];
		for (const spec of specs) {
			const l = series(
				spec,
				c,
				robot,
				items,
				spec.color,
				limitConfig,
				probe,
				savedProbes,
			);
			if (!l.values.length || !l.values.some(Number.isFinite)) {
				missing.push({ id: spec.id, label: spec.name || spec.metric });
				continue;
			}
			const list = byAxis.get(spec.axis) ?? [];
			list.push(l);
			byAxis.set(spec.axis, list);
		}
		return {
			axes: [...byAxis.entries()].sort(([a], [b]) => a - b),
			missing,
		};
	}, [specs, c, robot, items, limitConfig, probe, savedProbes]);

	useEffect(() => {
		if (!large) {
			activePointerCleanup.current?.();
			return;
		}
		const close = (e: KeyboardEvent) => {
			if (e.key === "Escape" && !document.querySelector(".shade")) {
				e.stopImmediatePropagation();
				expand(false);
				setMaximized(false);
			}
		};
		const onResize = () => setRect((r) => clampRect(r));
		window.addEventListener("keydown", close, true);
		window.addEventListener("resize", onResize);
		return () => {
			activePointerCleanup.current?.();
			window.removeEventListener("keydown", close, true);
			window.removeEventListener("resize", onResize);
		};
	}, [large]);

	useEffect(() => {
		if (!popup) return;
		popup.win.document.title = `${t("Analysis")} · Motion Viewer`;
	}, [popup, t]);

	useEffect(() => {
		const closeOnUnload = () => {
			if (popupWinRef.current && !popupWinRef.current.closed)
				popupWinRef.current.close();
		};
		window.addEventListener("beforeunload", closeOnUnload);
		return () => {
			window.removeEventListener("beforeunload", closeOnUnload);
			closeOnUnload();
		};
	}, []);

	function closePopout() {
		const win = popupWinRef.current;
		popupWinRef.current = undefined;
		setPopup(undefined);
		if (win && !win.closed) win.close();
	}

	function openPopout() {
		setPopupBlocked(false);
		if (popupWinRef.current && !popupWinRef.current.closed) {
			popupWinRef.current.focus();
			return;
		}
		const w = Math.max(640, Math.round(rect.w));
		const h = Math.max(460, Math.round(rect.h));
		const win = window.open(
			"",
			"zsp-motion-analysis",
			`popup=yes,width=${w},height=${h},resizable=yes`,
		);
		if (!win) {
			setPopupBlocked(true);
			return;
		}
		const doc = win.document;
		doc.title = `${t("Analysis")} · Motion Viewer`;
		doc.documentElement.className = document.documentElement.className;
		doc.documentElement.style.cssText = document.documentElement.style.cssText;
		doc.head.innerHTML = "";
		for (const el of document.head.querySelectorAll(
			'link[rel="stylesheet"], style',
		)) {
			if (el instanceof HTMLLinkElement) {
				const link = doc.createElement("link");
				link.rel = "stylesheet";
				link.href = el.href;
				doc.head.appendChild(link);
			} else if (el instanceof HTMLStyleElement) {
				const style = doc.createElement("style");
				style.textContent = el.textContent;
				doc.head.appendChild(style);
			}
		}
		doc.body.className = "analysis-popup-body";
		doc.body.innerHTML = "";
		const container = doc.createElement("div");
		container.className = "analysis-popup-root";
		doc.body.appendChild(container);
		const syncSize = () =>
			setPopupSize({
				w: Math.max(360, win.innerWidth || w),
				h: Math.max(240, win.innerHeight || h),
			});
		const onClosed = () => {
			win.removeEventListener("resize", syncSize);
			win.removeEventListener("pagehide", onClosed);
			win.removeEventListener("beforeunload", onClosed);
			if (popupWinRef.current === win) {
				popupWinRef.current = undefined;
				setPopup(undefined);
			}
		};
		win.addEventListener("resize", syncSize);
		win.addEventListener("pagehide", onClosed);
		win.addEventListener("beforeunload", onClosed);
		popupWinRef.current = win;
		setPopupSize({ w: win.innerWidth || w, h: win.innerHeight || h });
		expand(false);
		setMaximized(false);
		setPopup({ win, container });
		win.focus();
	}

	function toggleFloat() {
		if (!large) {
			setRect(clampRect(defaultFloatingRect()));
			setMaximized(false);
			expand(true);
		} else {
			setMaximized(false);
			expand(false);
		}
	}

	function toggleMaximize() {
		if (!maximized) {
			savedRect.current = rect;
			setRect({
				x: 12,
				y: 66,
				w: Math.max(420, window.innerWidth - 24),
				h: Math.max(320, window.innerHeight - 170),
			});
			setMaximized(true);
		} else {
			setRect(clampRect(savedRect.current));
			setMaximized(false);
		}
	}

	function startDrag(e: React.PointerEvent<HTMLDivElement>) {
		if (!large || e.button !== 0) return;
		if ((e.target as HTMLElement).closest("button, select, input")) return;
		if (e.detail === 2) {
			toggleMaximize();
			return;
		}
		e.preventDefault();
		const el = e.currentTarget;
		const startX = e.clientX;
		const startY = e.clientY;
		const origin = { ...rect };
		activePointerCleanup.current?.();
		el.setPointerCapture(e.pointerId);
		const move = (ev: PointerEvent) => {
			setMaximized(false);
			setRect(
				clampRect({
					...origin,
					x: origin.x + (ev.clientX - startX),
					y: origin.y + (ev.clientY - startY),
				}),
			);
		};
		const stop = () => {
			el.removeEventListener("pointermove", move);
			el.removeEventListener("pointerup", stop);
			el.removeEventListener("pointercancel", stop);
			el.removeEventListener("lostpointercapture", stop);
			if (activePointerCleanup.current === stop)
				activePointerCleanup.current = undefined;
		};
		activePointerCleanup.current = stop;
		el.addEventListener("pointermove", move);
		el.addEventListener("pointerup", stop);
		el.addEventListener("pointercancel", stop);
		el.addEventListener("lostpointercapture", stop);
	}

	function startResize(edge: Edge, e: React.PointerEvent<HTMLDivElement>) {
		if (!large || e.button !== 0) return;
		e.preventDefault();
		e.stopPropagation();
		const el = e.currentTarget;
		const startX = e.clientX;
		const startY = e.clientY;
		const o = { ...rect };
		const minW = 360,
			minH = 240;
		activePointerCleanup.current?.();
		el.setPointerCapture(e.pointerId);
		const move = (ev: PointerEvent) => {
			setMaximized(false);
			const dx = ev.clientX - startX;
			const dy = ev.clientY - startY;
			let { x, y, w, h } = o;
			if (edge.includes("e")) w = Math.max(minW, o.w + dx);
			if (edge.includes("s")) h = Math.max(minH, o.h + dy);
			if (edge.includes("w")) {
				const nw = Math.max(minW, o.w - dx);
				x = o.x + (o.w - nw);
				w = nw;
			}
			if (edge.includes("n")) {
				const nh = Math.max(minH, o.h - dy);
				y = o.y + (o.h - nh);
				h = nh;
			}
			setRect(clampRect({ x, y, w, h }));
		};
		const stop = () => {
			el.removeEventListener("pointermove", move);
			el.removeEventListener("pointerup", stop);
			el.removeEventListener("pointercancel", stop);
			el.removeEventListener("lostpointercapture", stop);
			if (activePointerCleanup.current === stop)
				activePointerCleanup.current = undefined;
		};
		activePointerCleanup.current = stop;
		el.addEventListener("pointermove", move);
		el.addEventListener("pointerup", stop);
		el.addEventListener("pointercancel", stop);
		el.addEventListener("lostpointercapture", stop);
	}

	function addCurve(targetAxis?: number) {
		if (specs.length >= colors.length) return;
		const ref =
			(targetAxis !== undefined
				? [...specs].reverse().find((s) => s.axis === targetAxis)
				: undefined) ?? specs[specs.length - 1];
		const color =
			colors.find((col) => !specs.some((s) => s.color === col)) ??
			colors[specs.length % colors.length];
		const name = names[ref.source].find(
			(n) =>
				!specs.some(
					(s) =>
						s.source === ref.source && s.name === n && s.metric === ref.metric,
				),
		);
		const available = metricsFor(ref.source, c, ref.name, robot);
		const metric =
			available.find(
				(m) =>
					!specs.some(
						(s) =>
							s.source === ref.source && s.name === ref.name && s.metric === m,
					),
			) ??
			available[1] ??
			available[0];
		const nextSpec: Spec = {
			...ref,
			id: ++curveSequence,
			color,
			axis: targetAxis ?? ref.axis,
			pinned: targetAxis !== undefined,
			...(name !== undefined
				? {
						name,
						metric: metricsFor(ref.source, c, name, robot).includes(ref.metric)
							? ref.metric
							: signals[ref.source][0],
					}
				: { metric }),
		};
		if (targetAxis === undefined) {
			const nextUnit = unitFor(
				nextSpec.source,
				nextSpec.name,
				nextSpec.metric,
				robot,
			);
			const refUnit = unitFor(ref.source, ref.name, ref.metric, robot);
			if (nextUnit !== refUnit) {
				const matchAxis = specs.find(
					(s) => unitFor(s.source, s.name, s.metric, robot) === nextUnit,
				)?.axis;
				nextSpec.axis = matchAxis ?? nextAxisId;
			}
		}
		set([...specs, nextSpec]);
	}

	function updateSpec(i: number, next: Spec, manualAxis = false) {
		const updated = { ...next };
		if (!manualAxis && !updated.pinned) {
			const nextUnit = unitFor(
				updated.source,
				updated.name,
				updated.metric,
				robot,
			);
			const peers = specs.filter((_, j) => j !== i);
			const sameAxisPeers = peers.filter((s) => s.axis === updated.axis);
			if (
				sameAxisPeers.length > 0 &&
				!sameAxisPeers.some(
					(s) => unitFor(s.source, s.name, s.metric, robot) === nextUnit,
				)
			) {
				const matching = peers.find(
					(s) => unitFor(s.source, s.name, s.metric, robot) === nextUnit,
				);
				updated.axis = matching ? matching.axis : nextAxisId;
			}
		}
		set(specs.map((s, j) => (j === i ? updated : s)));
	}

	function defaultName(nextSource: Source, current: Spec) {
		if (nextSource === "Joint" && current.source === "Link") {
			const paired = items.find((it) => it.link && it.name === current.name)
				?.link?.joint;
			if (paired && names.Joint.includes(paired)) return paired;
		}
		if (nextSource === "Link" && current.source === "Joint") {
			const paired = items.find((it) => it.link?.joint === current.name)?.name;
			if (paired && names.Link.includes(paired)) return paired;
		}
		return names[nextSource][0] ?? "";
	}

	const multiAxes = axesList.length > 1;
	const hasAnyLimits = groups.axes.some(([, lines]) =>
		lines.some((l) => l.limits.length > 0),
	);
	const activeW = detached ? popupSize.w : rect.w;
	const effectiveWidth = expanded
		? activeW -
			(showPicker && activeW >= 600 ? Math.min(280, activeW * 0.27) : 0)
		: 0;
	const useGrid =
		expanded &&
		layout === "grid" &&
		groups.axes.length > 1 &&
		effectiveWidth >= 480;
	const gridCols = useGrid
		? groups.axes.length >= 5 && effectiveWidth >= 880
			? 3
			: 2
		: 1;
	const edges: Edge[] = ["n", "s", "e", "w", "ne", "nw", "se", "sw"];

	const panel = (
		<section
			className={`analysis ${expanded ? "analysis-large" : ""} ${detached ? "analysis-detached" : ""} ${expanded && activeW < 600 ? "narrow" : ""} ${expanded && !showPicker ? "picker-hidden" : ""}`}
			style={
				large && !detached
					? {
							left: rect.x,
							top: rect.y,
							width: rect.w,
							height: rect.h,
						}
					: undefined
			}
		>
			{large &&
				!detached &&
				edges.map((edge) => (
					<div
						key={edge}
						className={`win-resize win-${edge}`}
						onPointerDown={(e) => startResize(edge, e)}
					/>
				))}
			<div
				className={`between analysis-head ${large && !detached ? "draggable" : ""}`}
				onPointerDown={detached ? undefined : startDrag}
			>
				<h4>
					{t("Analysis")}
					{expanded && limitConfig && (
						<small className="limit-pill" title={limitConfig.source}>
							{limitConfig.source}
						</small>
					)}
				</h4>
				<div className="row">
					{expanded && (
						<button
							type="button"
							title={showPicker ? t("Hide curve list") : t("Show curve list")}
							aria-pressed={showPicker}
							onClick={() => setShowPicker(!showPicker)}
						>
							<PanelLeft />
						</button>
					)}
					{expanded && groups.axes.length > 1 && (
						<button
							type="button"
							title={
								layout === "grid"
									? t("Switch to vertically stacked axes")
									: t("Switch to side-by-side grid axes")
							}
							onClick={() => setLayout(layout === "grid" ? "stack" : "grid")}
						>
							{layout === "grid" ? <Rows3 /> : <LayoutGrid />}
						</button>
					)}
					{custom && (
						<button
							type="button"
							title={t("Follow viewport selection")}
							onClick={() => set(undefined)}
						>
							{t("FollowBtn")}
						</button>
					)}
					{specs.length > 1 && (
						<button
							type="button"
							title={
								multiAxes
									? t("Combine all curves into one XY axis")
									: t("Split each curve into its own XY axis")
							}
							onClick={() =>
								set(
									specs.map((s, idx) => ({
										...s,
										axis: multiAxes ? 1 : idx + 1,
										pinned: true,
									})),
								)
							}
						>
							{multiAxes ? <Layers /> : <Columns2 />}
						</button>
					)}
					<button
						type="button"
						title={t("Add curve")}
						disabled={specs.length >= colors.length}
						onClick={() => addCurve()}
					>
						<Plus />
					</button>
					<button
						type="button"
						title={t("Add new XY axis")}
						disabled={specs.length >= colors.length}
						onClick={() => addCurve(nextAxisId)}
					>
						{t("+Axis")}
					</button>
					{hasAnyLimits && (
						<button
							type="button"
							title={t("Toggle red dashed limit lines")}
							aria-pressed={showLimits}
							onClick={() => setShowLimits(!showLimits)}
						>
							{t("Limits")}
						</button>
					)}
					{lastFrame > minSpan && (
						<>
							<button
								type="button"
								title={t("Zoom out X axis")}
								disabled={!isZoomed}
								onClick={() => zoomAxis(1 / 0.65, frame)}
							>
								<ZoomOut />
							</button>
							<button
								type="button"
								title={t("Zoom in X axis")}
								disabled={viewEnd - viewStart <= minSpan + 0.5}
								onClick={() => zoomAxis(0.65, frame)}
							>
								<ZoomIn />
							</button>
							{isZoomed && (
								<button
									type="button"
									className="zoom-reset"
									title={t("Reset X axis zoom")}
									onClick={() => setViewRange(null)}
								>
									<RotateCcw /> {zoomFactor.toFixed(1)}×
								</button>
							)}
						</>
					)}
					{expanded && loadLimits && (
						<button
							type="button"
							title={t("Load .py joint order and limits")}
							onClick={loadLimits}
						>
							<FileCode2 />
						</button>
					)}
					{expanded && clearLimits && (
						<button
							type="button"
							title={t("Clear .py joint order and limits")}
							onClick={clearLimits}
						>
							<X />
						</button>
					)}
					{large && !detached && (
						<button
							type="button"
							title={
								maximized ? t("Restore window size") : t("Maximize window")
							}
							onClick={toggleMaximize}
						>
							<Maximize2 />
						</button>
					)}
					{!detached && (
						<button
							type="button"
							title={t("Pop out to separate window")}
							onClick={openPopout}
						>
							<AppWindow />
						</button>
					)}
					<button
						type="button"
						title={
							detached || large ? t("Collapse analysis") : t("Expand analysis")
						}
						onClick={detached ? closePopout : toggleFloat}
					>
						{detached || large ? <Minimize2 /> : <ExternalLink />}
					</button>
				</div>
			</div>
			{popupBlocked && !detached && (
				<small className="warning">{t("Popup window blocked")}</small>
			)}
			{(!expanded || showPicker) && (
				<div className="curve-options">
					{specs.map((spec, i) => {
						const { id, color, axis, source, name, metric } = spec;
						const metrics = metricsFor(source, c, name, robot);
						if (!metrics.includes(metric)) metrics.push(metric);
						return (
							<div
								className="curve-picker"
								key={id}
								style={{ borderColor: color }}
							>
								<select
									aria-label={`Curve ${i + 1} source`}
									value={source}
									onChange={(e) => {
										const nextSource = e.target.value as Source;
										updateSpec(i, {
											...spec,
											source: nextSource,
											name: defaultName(nextSource, spec),
											metric: signals[nextSource][0],
										});
									}}
								>
									{(Object.keys(names) as Source[])
										.filter((s) => names[s].length || s === source)
										.map((s) => (
											<option key={s} value={s}>
												{t(`src:${s}` as Key)}
											</option>
										))}
								</select>
								<select
									aria-label={`Curve ${i + 1} metric`}
									value={metric}
									onChange={(e) =>
										updateSpec(i, { ...spec, metric: e.target.value })
									}
								>
									{metrics.map((m) => (
										<option key={m} value={m}>
											{t(`metric:${m}` as Key)}
										</option>
									))}
								</select>
								{specs.length > 1 && (
									<button
										type="button"
										title={`Remove curve ${i + 1}`}
										onClick={() => set(specs.filter((_, j) => j !== i))}
									>
										<X />
									</button>
								)}
								{source !== "Root" && (
									<select
										className="curve-name"
										aria-label={`Curve ${i + 1} name`}
										value={name}
										onChange={(e) =>
											updateSpec(i, {
												...spec,
												name: e.target.value,
												metric: metricsFor(
													source,
													c,
													e.target.value,
													robot,
												).includes(metric)
													? metric
													: signals[source][0],
											})
										}
									>
										{name && !names[source].includes(name) && (
											<option value={name} disabled>
												{name === "Live probe" ? t("Live probe") : name}
											</option>
										)}
										{names[source].map((n) => (
											<option key={n} value={n}>
												{n === "Live probe" ? t("Live probe") : n}
											</option>
										))}
									</select>
								)}
								{(specs.length > 1 || expanded) && (
									<select
										className="curve-axis"
										aria-label={`Curve ${i + 1} axis`}
										value={String(axis)}
										onChange={(e) => {
											const val = e.target.value;
											const chosen = val === "new" ? nextAxisId : Number(val);
											updateSpec(
												i,
												{ ...spec, axis: chosen, pinned: true },
												true,
											);
										}}
									>
										{axesList.map((ax) => (
											<option key={ax} value={String(ax)}>
												{t("AxisLabel")} {ax}
											</option>
										))}
										<option value="new">
											{t("NewAxisOption")} ({t("AxisLabel")} {nextAxisId})
										</option>
									</select>
								)}
							</div>
						);
					})}
				</div>
			)}
			<div className="curve-plots">
				<div
					className={`axis-area ${useGrid ? "axis-grid" : "axis-stack"}`}
					style={
						useGrid
							? { gridTemplateColumns: `repeat(${gridCols}, minmax(0, 1fr))` }
							: undefined
					}
				>
					{groups.axes.map(([axisId, lines]) => (
						<Plot
							key={axisId}
							axisId={axisId}
							lines={lines}
							frame={frame}
							last={lastFrame}
							viewStart={viewStart}
							viewEnd={viewEnd}
							onZoom={zoomAxis}
							onPan={panAxis}
							onResetZoom={() => setViewRange(null)}
							times={c.times}
							hover={hover}
							setHover={setHover}
							seek={seek}
							large={expanded}
							showLimits={showLimits}
							canAdd={specs.length < colors.length}
							onAddToAxis={expanded ? () => addCurve(axisId) : undefined}
						/>
					))}
				</div>
				{lastFrame > minSpan && (expanded || isZoomed) && (
					<div className="x-zoom-bar">
						<div
							className="x-zoom-track"
							title={t("Drag to pan or stretch X axis")}
						>
							<div
								className="x-zoom-thumb"
								style={{
									left: `${(viewStart / lastFrame) * 100}%`,
									width: `${Math.max(3, ((viewEnd - viewStart) / lastFrame) * 100)}%`,
								}}
								onPointerDown={(e) => startRangeDrag("move", e)}
							>
								<div
									className="x-zoom-handle x-zoom-left"
									onPointerDown={(e) => startRangeDrag("left", e)}
								/>
								<div
									className="x-zoom-handle x-zoom-right"
									onPointerDown={(e) => startRangeDrag("right", e)}
								/>
							</div>
						</div>
						<small className="x-zoom-info">
							{Math.round(viewStart)}–{Math.round(viewEnd)} / {lastFrame}
						</small>
					</div>
				)}
				<div className="analysis-notes">
					{groups.missing.map((m) => (
						<small className="warning" key={m.id}>
							{t("No data")} · {m.label}
						</small>
					))}
					{groups.axes
						.flatMap(([, lines]) => lines)
						.map(
							(l) =>
								l.distance !== undefined && (
									<small key={l.spec.id}>
										{l.spec.name} · {t("path")} ≈ {l.distance.toFixed(3)} m ·{" "}
										{l.indices.length} {t("samples")}
									</small>
								),
						)}
					{specs.some((s) =>
						[
							"Velocity",
							"Acceleration",
							"Link Z speed",
							"Distance speed",
							"Root speed",
							"Root spin",
						].includes(s.metric),
					) && <small>{t("Estimated from sample times")}</small>}
					{showLimits && hasAnyLimits && (
						<small className="limit-legend">
							<span className="limit-swatch" /> {t("Red dashed")} ·{" "}
							{limitConfig
								? `${robot?.format === "mjcf" ? "MJCF" : "URDF"} + ${limitConfig.source}`
								: t(
										robot?.format === "mjcf"
											? "MJCF joint limits"
											: "URDF joint limits",
									)}
						</small>
					)}
				</div>
			</div>
		</section>
	);

	if (popup) {
		return (
			<>
				<section className="analysis analysis-placeholder">
					<div className="between analysis-head">
						<h4>{t("Analysis")}</h4>
					</div>
					<small>{t("Open in separate window")}</small>
					<div className="row">
						<button type="button" onClick={() => popup.win.focus()}>
							<AppWindow /> {t("Focus window")}
						</button>
						<button type="button" onClick={closePopout}>
							<Minimize2 /> {t("Collapse analysis")}
						</button>
					</div>
				</section>
				{createPortal(panel, popup.container)}
			</>
		);
	}

	return panel;
}
