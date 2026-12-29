import { MotionTree } from "../MotionTree";
import { diagnostic } from "../i18n/diagnostics";
import { useState, useEffect, useRef, useMemo } from "react";
import { zip, strToU8 } from "fflate";
import type { Take } from "../motion/library";
import type { Robot } from "../robot";
import type { Clip } from "../motion";
import { useLang } from "../i18n";
import { archiveName, convertBatch } from "../motion/batch";
import { frameCount, resample } from "../motion/resample";
import { summary } from "../motion/summary";
import { runWorker, WorkerUnavailable } from "../motion/importer";
import { download } from "./video";

type Props = {
	settings: import("../motion/useBatch").BatchSettings;
	downloads: import("../motion/units").PlainExports;
	expanded: boolean;
	robot: Robot;
	takes: Take[];
	current: number;
	disabled: boolean;
	preview?: (fn: (a: Clip) => Clip) => void;
	scan: (ids: number[], csv?: boolean) => void;
};
export default function Batch({
	settings,
	downloads,
	expanded,
	robot,
	takes,
	current,
	disabled,
	preview,
	scan,
}: Props) {
	const { lang } = useLang(),
		zh = lang === "zh",
		tr = (cn: string, en: string) => (zh ? cn : en);
	const { fps, ext, axis, alphabetic, excluded, update } = settings;
	const [results, setResults] = useState(new Map<number, string>()),
		[busy, setBusy] = useState(false),
		[error, fail] = useState("");
	const controller = useRef<AbortController | null>(null);
	useEffect(() => () => controller.current?.abort(), []);
	const list = takes.slice(1),
		selected = list.filter((t) => !excluded.has(t.id));
	const reports = useMemo(
		() => new Map(takes.map((t) => [t.id, t.input && summary(t.input, zh)])),
		[takes, zh],
	);
	const up = ext === "csv" ? "Z" : axis;
	const order = robot.joints.map((j) => j.joint);
	if (alphabetic) order.sort();
	async function save() {
		const job = new AbortController();
		controller.current = job;
		const files: Record<string, Uint8Array> = Object.create(null),
			used = new Set<string>();
		const model = {
			path: robot.path,
			bvhHierarchy: robot.bvhHierarchy,
			joints: robot.joints.map(({ joint, type, index, eulerAxis }) => ({
				joint,
				type,
				index,
				eulerAxis,
			})),
		};
		const options = { fps, ext, alphabetic, up };
		let useWorkers = typeof Worker === "function";
		async function convert(clip: Clip) {
			if (useWorkers) {
				let worker: Worker | undefined;
				try {
					worker = new Worker(
						new URL("../motion/batchWorker.ts", import.meta.url),
						{ type: "module" },
					);
					return await runWorker<string | Uint8Array>(
						worker,
						{ clip, model, options },
						job.signal,
					);
				} catch (error) {
					if (worker && !(error instanceof WorkerUnavailable)) throw error;
					useWorkers = false;
				}
			}
			// Let cancellation and progress updates run between local conversions.
			await new Promise((resolve) => setTimeout(resolve, 0));
			job.signal.throwIfAborted();
			return convertBatch(clip, model, options);
		}
		setBusy(true);
		setResults(new Map());
		fail("");
		try {
			for (const { id, clip, input } of selected) {
				if (job.signal.aborted) return;
				setResults((prev) => new Map(prev).set(id, "…"));
				try {
					const data = await convert(clip);
					if (job.signal.aborted) return;
					const path = archiveName(input?.name ?? clip.name, ext, used);
					files[path] = typeof data === "string" ? strToU8(data) : data;
					setResults((prev) => new Map(prev).set(id, `✓ ${path}`));
				} catch (e) {
					if (job.signal.aborted) return;
					setResults((prev) => new Map(prev).set(id, `⚠ · ${String(e)}`));
				}
			}
			if (Object.keys(files).length && !job.signal.aborted) {
				// fflate also creates workers to compress large entries.
				const stop = zip(
					files,
					{ level: !useWorkers || ext === "npz" ? 0 : 4 },
					(err, data) => {
						if (job.signal.aborted) return;
						if (err) fail(String(err));
						else {
							download(
								new Blob([new Uint8Array(data)], { type: "application/zip" }),
								"motions.zip",
							);
							if (ext === "csv")
								for (const csv of Object.values(files))
									downloads.remember(new Blob([new Uint8Array(csv)]));
						}
						setBusy(false);
					},
				);
				job.signal.addEventListener("abort", stop, { once: true });
				return;
			}
		} catch (e) {
			fail(String(e));
		}
		setBusy(false);
	}
	return (
		<details className="batch" open={expanded || undefined}>
			<summary>{tr("重采样与批量转换", "Resample & batch convert")}</summary>
			<small>
				{tr("当前骨架", "Current rig")} · {robot.name}
			</small>
			<fieldset
				disabled={busy || disabled}
				onChange={() => setResults(new Map())}
			>
				<label>
					{tr("目标帧率", "Target FPS")}
					<select
						value={fps}
						onChange={(e) => update({ fps: +e.target.value })}
					>
						<option value={0}>{tr("保持原始帧率", "Keep original FPS")}</option>
						{[30, 50, 60, 100, 120].map((n) => (
							<option key={n} value={n}>
								{n} FPS
							</option>
						))}
					</select>
				</label>
				<button
					disabled={!current || !fps || !preview}
					onClick={() => preview?.((c) => resample(c, robot, fps))}
				>
					{tr("预览当前动作副本", "Preview current as a copy")}
				</button>
				<label>
					{tr("格式", "Format")}
					<select value={ext} onChange={(e) => update({ ext: e.target.value })}>
						{["npz", "csv", "json"].map((x) => (
							<option key={x} value={x}>
								{x.toUpperCase()}
							</option>
						))}
					</select>
				</label>
				<label>
					{tr("右手系 · m · rad · XYZW", "Right-handed · m · rad · XYZW")}
					<select
						value={up}
						disabled={ext === "csv"}
						onChange={(e) => update({ axis: e.target.value })}
					>
						{["Z", "Y"].map((x) => (
							<option key={x} value={x}>
								{x} ↑
							</option>
						))}
					</select>
				</label>
				{ext === "csv" && (
					<small>
						{tr(
							"CSV 仅写入时间、位姿与关节位置，不含接触、速度及力矩。",
							"CSV stores time, poses and joint positions only. No contacts, velocities or efforts.",
						)}
					</small>
				)}
				<select
					aria-label={tr("关节顺序", "Joint order")}
					value={+alphabetic}
					onChange={(e) => update({ alphabetic: !!+e.target.value })}
				>
					<option value={0}>{tr("当前模型顺序", "Current rig order")}</option>
					<option value={1}>
						{tr("按关节名称排序", "Sort by joint name")}
					</option>
				</select>
				<details>
					<summary>
						{tr("输出关节", "Output joints")} · {order.length}
					</summary>
					{order.join(", ")}
				</details>
				<MotionTree
					takes={takes}
					settings={settings}
					renderFile={({ id, clip: c }, _index, name) => {
						const report = reports.get(id);
						return (
							<div>
								<strong>{name}</strong>
								<small>
									{+c.fps.toFixed(3)} FPS · {c.rows.length} {tr("帧", "frames")}{" "}
									→ {fps || +c.fps.toFixed(3)} FPS ·{" "}
									{fps ? frameCount(c, fps) : c.rows.length}{" "}
									{tr("帧", "frames")}
								</small>
								{report && (
									<details>
										<summary>
											{report.notes.length
												? tr("⚠ 请确认映射", "⚠ Verify mapping")
												: tr("输入字段", "Input fields")}
										</summary>
										{[...report.notes, ...report.info].map((s) => (
											<small key={s}>{s}</small>
										))}
									</details>
								)}
								<output>{diagnostic(results.get(id) ?? "", lang)}</output>
							</div>
						);
					}}
				/>

				<button
					disabled={!selected.length}
					onClick={() => scan(selected.map((t) => t.id))}
				>
					{tr("检查所选动作", "Scan selected")}
				</button>
				<button
					disabled={!selected.length}
					onClick={() =>
						scan(
							selected.map((t) => t.id),
							true,
						)
					}
				>
					{tr("检查并导出质检 CSV", "Scan & export quality CSV")}
				</button>
				<button disabled={!selected.length} onClick={save}>
					{tr("确认并下载 ZIP", "Confirm & download ZIP")}
				</button>
			</fieldset>
			{busy && (
				<button
					onClick={() => {
						controller.current?.abort();
						setBusy(false);
						setResults(new Map());
					}}
				>
					{tr("取消", "Cancel")}
				</button>
			)}
			{error && <small>{diagnostic(error, lang)}</small>}
		</details>
	);
}
