import {
	Activity,
	Crosshair,
	Focus,
	Plus,
	RotateCcw,
	Ruler,
	ScanLine,
	X,
} from "lucide-react";
import { useRef, useState } from "react";
import { Box3, Euler, Quaternion, Vector3 } from "three";
import { lazyTool } from "./LazyTool";
import { loadAnalysis } from "./loadModule";
import { rpy } from "./motion";
import { type Blend, type Change, transitionRange } from "./motion/editor";

const Analysis = lazyTool(loadAnalysis);

import { useLang } from "./i18n";
import {
	effectiveJointLimits,
	jointBounds,
	type RobotLimitConfig,
} from "./limits";
import { axisDirs, castProbe, type Probe } from "./probe";
import { lowest } from "./robot";
import {
	type Item,
	type Mark,
	type MeasureMode,
	point,
	type Stage,
} from "./scene";

const deg = 180 / Math.PI;
function vector(v: Vector3) {
	return v
		.toArray()
		.map((x) => x.toFixed(3))
		.join("  ");
}
function Num({
	value,
	label,
	on,
}: {
	value: number;
	label: string;
	on: (n: number) => void;
}) {
	const [draft, set] = useState<string>();
	return (
		<label>
			{label}
			<input
				type="number"
				step="any"
				value={draft ?? +value.toFixed(4)}
				onChange={(e) => set(e.target.value)}
				onBlur={() => {
					if (draft && Number.isFinite(+draft)) on(+draft);
					set(undefined);
				}}
				onKeyDown={(e) => {
					if (e.key === "Enter") e.currentTarget.blur();
					if (e.key === "Escape") {
						e.stopPropagation();
						set(undefined);
					}
				}}
			/>
		</label>
	);
}
type Props = {
	joints?: () => void;
	width?: number;
	limitConfig?: RobotLimitConfig;
	loadLimits?: () => void;
	clearLimits?: () => void;
	stage: Stage;
	pause: () => void;
	frame: number;
	seek: (n: number) => void;
	update: (o: Item, ops: Change[], finish: boolean) => void;
	blend: Blend;
	setBlend: (b: Blend) => void;
	reapply?: () => void;
	mark: (m: Mark) => void;
	clear: () => void;
	setMeasure: (m: MeasureMode) => void;
	placeProbe: (m: Mark) => void;
	updateProbe: (patch: Partial<Probe>) => void;
	clearProbe: () => void;
	savedProbes: Probe[];
	recordProbe: () => void;
	removeSavedProbe: (id: number) => void;
	recordRequest?: { key: number; name: string };
	onRecordHandled?: (key: number) => void;
	focus: () => void;
	select: (i: Item) => void;
};
export function Inspector({
	stage: s,
	joints,
	width,
	limitConfig,
	loadLimits,
	clearLimits,
	pause,
	frame,
	seek,
	update,
	blend,
	setBlend,
	reapply,
	mark,
	clear,
	setMeasure,
	placeProbe,
	updateProbe,
	clearProbe,
	savedProbes,
	recordProbe,
	removeSavedProbe,
	recordRequest,
	onRecordHandled,
	focus,
	select,
}: Props) {
	const { lang, t } = useLang();
	const draggingSlider = useRef(false);
	const { clip: c, selected, items, row, marks, measure, probe } = s;
	const probeResult = probe ? castProbe(probe, items) : undefined;
	const target = selected || items[0];
	const range = transitionRange(c.rows.length, frame, blend);
	const link = target?.link;
	const joint = link && link.index >= 0 ? link : undefined;
	const jointLimits = joint
		? effectiveJointLimits(s.robot, joint.joint, limitConfig)
		: undefined;
	const bounds = joint ? jointBounds(s.robot, joint, limitConfig) : undefined;
	const k = joint?.index ?? (target?.link ? 2 : target?.index + 2);
	const angle = joint && joint.type !== "prismatic";
	const scale = angle ? deg : 1,
		unit = angle ? "°" : "m";
	const root = items.find((o) => o.link?.type === "root");
	const base = link ? 0 : target?.index;
	const data =
		base < 0
			? [...target.body.position.toArray(), ...target.body.quaternion.toArray()]
			: row;
	const rot = rpy(data, Math.max(0, base));
	const feet = items.filter(
		(i) => i.link && /(ankle_roll_link|foot_link|sole_link)$/.test(i.name),
	);
	function adjust(value: number, finish = true) {
		if (joint)
			update(target, [{ index: k, value: value / scale, ...bounds }], finish);
	}
	return (
		<aside
			className="inspector"
			style={width ? { width } : undefined}
			onFocusCapture={(e) => {
				if (e.target instanceof HTMLInputElement) pause();
			}}
		>
			<div className="between heading">
				{t("Inspector")}
				{joints && <button onClick={joints}>{t("Joints")}</button>}
				<button title={t("Focus selection")} onClick={focus}>
					<Focus />
				</button>
			</div>
			{target && (
				<>
					<section>
						<h3>{target.name}</h3>
						{link ? (
							<>
								<div className="between">
									<small>{t("Parent")}</small>
									{link.parent || (lang === "zh" ? "世界 (World)" : "World")}
								</div>
								<div className="between">
									<small>{t("Joint")}</small>
									{link.type}
								</div>
								{link.joint && <p>{link.joint}</p>}
								{link.inertial && (
									<>
										<div className="between">
											<small>{t("Mass")}</small>
											{link.inertial.mass} kg
										</div>
										<p>{t("Local center of mass · m")}</p>
										<code>{vector(link.inertial.frame.position)}</code>
										{link.inertial.moments && (
											<>
												<p>{t("Principal moments · kg·m²")}</p>
												<code>
													{link.inertial.moments
														.map((v) => +v.toPrecision(3))
														.join("  ")}
												</code>
											</>
										)}
									</>
								)}
								{joint && (
									<>
										<div className="between">
											<small>{t("Axis")}</small>
											<code>{joint.axis.toArray().join("  ")}</code>
										</div>
										<div className="between">
											<small>{t("Limits")}</small>
											{((jointLimits?.min ?? joint.min) * scale).toFixed(2)} …{" "}
											{((jointLimits?.max ?? joint.max) * scale).toFixed(2)}{" "}
											{unit}
										</div>
										{jointLimits?.velMax !== undefined && (
											<div className="between">
												<small>{t("Vel limit")}</small>±
												{(jointLimits.velMax * scale).toFixed(1)} {unit}/s
											</div>
										)}
									</>
								)}
							</>
						) : (
							<>
								<small>
									{target.index < 0 ? t("Static geometry") : t("Motion object")}
								</small>
								<p>{t("World bounds · m")}</p>
								<code>
									{vector(
										new Box3()
											.setFromObject(target.geometry)
											.getSize(new Vector3()),
									)}
								</code>
							</>
						)}
						<p>{t("World XYZ · m")}</p>
						<code>{vector(target.body.getWorldPosition(new Vector3()))}</code>
						{s.robot && (
							<>
								<p>{t("Robot XYZ · m")}</p>
								<code>
									{vector(
										s.robot.root.worldToLocal(
											target.body.getWorldPosition(new Vector3()),
										),
									)}
								</code>
							</>
						)}
					</section>
					{joint && (
						<section>
							<h4>{t("Joint position")}</h4>
							<Num label={unit} value={row[k] * scale} on={(v) => adjust(v)} />
							<input
								aria-label={t("Joint position")}
								type="range"
								min={
									bounds && Number.isFinite(bounds.min)
										? bounds.min * scale
										: -360
								}
								max={
									bounds && Number.isFinite(bounds.max)
										? bounds.max * scale
										: 360
								}
								step="any"
								value={row[k] * scale}
								onPointerDown={(e) => {
									if (e.button !== 0) return;
									draggingSlider.current = true;
									e.currentTarget.setPointerCapture(e.pointerId);
								}}
								onChange={(e) =>
									adjust(+e.target.value, !draggingSlider.current)
								}
								onPointerUp={(e) => {
									if (!draggingSlider.current) return;
									draggingSlider.current = false;
									adjust(+e.currentTarget.value);
								}}
								onPointerCancel={(e) => {
									if (!draggingSlider.current) return;
									draggingSlider.current = false;
									adjust(+e.currentTarget.value);
								}}
								onLostPointerCapture={(e) => {
									if (!draggingSlider.current) return;
									draggingSlider.current = false;
									adjust(+e.currentTarget.value);
								}}
							/>
							{Number.isFinite(c.velocity?.[frame]?.[k - 7]) && (
								<p>
									{t("Velocity")}{" "}
									{((c.velocity?.[frame]?.[k - 7] ?? 0) * scale).toFixed(3)}{" "}
									{unit}/s
								</p>
							)}
							{Number.isFinite(c.effort?.[frame]?.[k - 7]) && (
								<p>
									{t("Effort")} {(c.effort?.[frame]?.[k - 7] ?? 0).toFixed(3)}{" "}
									{angle ? "N·m" : "N"}
								</p>
							)}
						</section>
					)}
					{!joint && (
						<section>
							<h4>{link ? t("Robot root") : t("Object pose")}</h4>
							<div className="triple">
								{["X", "Y", "Z"].map((a, i) => (
									<Num
										key={a}
										label={`${a} · m`}
										value={data[Math.max(0, base) + i]}
										on={(value) =>
											update(
												link && root ? root : target,
												[{ index: base + i, value }],
												true,
											)
										}
									/>
								))}
								{["Roll", "Pitch", "Yaw"].map((a, i) => (
									<Num
										key={a}
										label={`${a} °`}
										value={rot[i] * deg}
										on={(v) => {
											const angles = [...rot];
											angles[i] = v / deg;
											update(
												link && root ? root : target,
												[
													{
														index: base + 3,
														value: new Quaternion().setFromEuler(
															new Euler(angles[0], angles[1], angles[2], "ZYX"),
														),
													},
												],
												true,
											);
										}}
									/>
								))}
							</div>
						</section>
					)}
					{c.rows.length > 1 && base >= 0 && (
						<>
							<section>
								<h4>{t("Keyframe transition")}</h4>
								<div className="triple">
									{(["before", "after"] as const).map((key) => (
										<label key={key}>
											{t(key)}
											<input
												type="number"
												min={0}
												value={blend[key]}
												onChange={(e) =>
													setBlend({
														...blend,
														[key]: Math.max(
															0,
															Math.round(+e.target.value) || 0,
														),
													})
												}
											/>
										</label>
									))}
									<label>
										{t("Blend")}
										<select
											value={blend.mode}
											onChange={(e) =>
												setBlend({ ...blend, mode: e.target.value })
											}
										>
											<option value="Cubic">{t("Cubic")}</option>
											<option value="Linear">{t("Linear")}</option>
										</select>
									</label>
								</div>
								<div className="hold-range">
									<Num
										label={t("Apply offset through frame")}
										value={range.end}
										on={(n) =>
											setBlend({
												...blend,
												hold: Math.max(
													0,
													Math.min(c.rows.length - 1, Math.round(n)) - frame,
												),
											})
										}
									/>
								</div>
								<small data-testid="transition-range">
									{t("Next edit")} ·{" "}
									{lang === "zh"
										? range.start === range.stop
											? `第 ${range.start} 帧`
											: `第 ${range.start}–${range.stop} 帧`
										: range.start === range.stop
											? `frame ${range.start}`
											: `frames ${range.start}–${range.stop}`}{" "}
									· {t("full offset")} {frame}
									{range.end > frame && `–${range.end}`}
								</small>
								{reapply && (
									<button className="secondary" onClick={reapply}>
										{t("Reapply last transition")}
									</button>
								)}
							</section>

							<Analysis
								stage={s}
								target={target}
								frame={frame}
								seek={seek}
								limitConfig={limitConfig}
								loadLimits={loadLimits}
								clearLimits={clearLimits}
								savedProbes={savedProbes}
								recordRequest={recordRequest}
								onRecordHandled={onRecordHandled}
							/>
						</>
					)}
					<section>
						<div className="between">
							<h4>
								<Ruler />
								{t("Measure")}
							</h4>
							<button type="button" onClick={clear}>
								{t("Clear")}
							</button>
						</div>
						<div className="row measure-modes">
							<button
								type="button"
								aria-pressed={measure === "points"}
								onClick={() =>
									setMeasure(measure === "points" ? "off" : "points")
								}
							>
								<Ruler />
								{t("2-Point")}
							</button>
							<button
								type="button"
								aria-pressed={measure === "ray" || !!probe}
								onClick={() => setMeasure(measure === "ray" ? "off" : "ray")}
							>
								<Crosshair />
								{t("Ray Axis")}
							</button>
						</div>
						<div className="row">
							<button
								type="button"
								onClick={() => mark({ item: target, local: new Vector3() })}
							>
								<Plus />
								{t("Origin")}
							</button>
							<button
								type="button"
								onClick={() => {
									const v = target.body.getWorldPosition(new Vector3());
									v.z = 0;
									mark({ local: v });
								}}
							>
								{t("Ground")}
							</button>
						</div>
						{marks.map((m, i) => (
							<p key={i ? "end" : "start"}>
								{i ? "B" : "A"} · {vector(point(m))}
							</p>
						))}
						{marks.length === 2 && (
							<strong>
								{point(marks[0]).distanceTo(point(marks[1])).toFixed(4)} m
							</strong>
						)}
						{(measure === "ray" || probe || savedProbes.length > 0) && (
							<div className="probe-panel">
								<div className="between">
									<strong>{t("Spatial Ray Probe")}</strong>
									<div className="row">
										<button
											type="button"
											title={t("Place probe at selected item origin")}
											onClick={() =>
												placeProbe({ item: target, local: new Vector3() })
											}
										>
											<Plus />
											{t("At selection")}
										</button>
										{probe && (
											<button
												type="button"
												title={t("Remove active ray probe")}
												onClick={clearProbe}
											>
												<X />
											</button>
										)}
									</div>
								</div>
								{!probe && (
									<small>
										{t(
											"Click any surface or ground in the 3D view, or click + Origin.",
										)}
									</small>
								)}
								{probe && probeResult && (
									<>
										<div className="probe-dirs">
											{axisDirs.map((dir) => (
												<button
													type="button"
													key={dir}
													className={`dir-${dir[1].toLowerCase()}`}
													aria-pressed={probe.dir === dir}
													onClick={() => updateProbe({ dir })}
												>
													{dir}
												</button>
											))}
										</div>
										<div className="triple">
											{["Roll", "Pitch", "Yaw"].map((axisLabel, i) => (
												<Num
													key={axisLabel}
													label={`${axisLabel} °`}
													value={probe.rotation[i] * deg}
													on={(v) => {
														const next = [...probe.rotation] as [
															number,
															number,
															number,
														];
														next[i] = v / deg;
														updateProbe({ rotation: next });
													}}
												/>
											))}
										</div>
										<div className="between">
											<button
												type="button"
												title={t("Reset probe rotation")}
												onClick={() => updateProbe({ rotation: [0, 0, 0] })}
											>
												<RotateCcw />
												0°
											</button>
											{probe.origin.item && (
												<button
													type="button"
													title={t("Toggle world vs link-attached orientation")}
													onClick={() =>
														updateProbe({
															frame:
																probe.frame === "world" ? "local" : "world",
														})
													}
												>
													{probe.frame === "world"
														? t("Frame: World")
														: t("Frame: Local")}
												</button>
											)}
										</div>
										<div className="probe-checks">
											<label>
												<input
													type="checkbox"
													checked={probe.includeGround}
													onChange={(e) =>
														updateProbe({ includeGround: e.target.checked })
													}
												/>
												{t("Hit ground (Z=0)")}
											</label>
											{probe.origin.item && (
												<label>
													<input
														type="checkbox"
														checked={probe.skipOrigin}
														onChange={(e) =>
															updateProbe({ skipOrigin: e.target.checked })
														}
													/>
													{t("Skip origin part")}
												</label>
											)}
										</div>
										<div className="probe-readout">
											<div className="between">
												<small>
													{t("Distance")} ({probe.dir})
												</small>
												<strong>
													{probeResult.hit
														? `${probeResult.hit.distance.toFixed(4)} m`
														: t("No hit")}
												</strong>
											</div>
											{probeResult.hit && (
												<div className="between">
													<small>{t("Hit target")}</small>
													<span>
														{probeResult.hit.target === "Ground"
															? t("Ground")
															: probeResult.hit.target}
													</span>
												</div>
											)}
											<small>
												{t("Origin")} ·{" "}
												<code>{vector(probeResult.origin)}</code>
											</small>
											{probeResult.hit && (
												<small>
													{t("Hit")} ·{" "}
													<code>{vector(probeResult.hit.point)}</code>
												</small>
											)}
										</div>
										{c.rows.length > 1 && (
											<button
												type="button"
												className="secondary"
												onClick={recordProbe}
											>
												<Activity />
												{t("Record to curve")}
											</button>
										)}
									</>
								)}
								{savedProbes.length > 0 && (
									<div className="saved-probes">
										<small>{t("Recorded probes")}</small>
										{savedProbes.map((sp) => (
											<div key={sp.id} className="between saved-probe-row">
												<span title={sp.name}>{sp.name}</span>
												<button
													type="button"
													title={`${t("Clear")} ${sp.name}`}
													onClick={() => removeSavedProbe(sp.id)}
												>
													<X />
												</button>
											</div>
										))}
									</div>
								)}
							</div>
						)}
					</section>
					{feet.length > 0 && (
						<section>
							<h4>
								<ScanLine />
								{t("Feet · Z (m)")}
							</h4>
							<small>{t("Link center / lowest visual vertex")}</small>
							{feet.map((f) => {
								const z = lowest(f.geometry);
								return (
									<button
										className="between full"
										key={f.name}
										onClick={() => select(f)}
									>
										{f.name.split("_")[0]}
										<code>
											{f.body.getWorldPosition(new Vector3()).z.toFixed(4)} /{" "}
											{Number.isFinite(z) ? z.toFixed(4) : "—"}
										</code>
									</button>
								);
							})}
						</section>
					)}
				</>
			)}
		</aside>
	);
}
