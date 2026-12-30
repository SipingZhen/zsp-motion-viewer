import { useMemo, useState } from "react";
import { useLang } from "./i18n";
import { diagnostic } from "./i18n/diagnostics";
import { JointOrderEditor } from "./JointOrderEditor";
import { mapping, type Options } from "./motion";
import type { Fields } from "./motion/adapters";
import type { Robot } from "./robot";
export type Request = {
	name: string;
	d: Fields;
	robot: Robot;
	options: Options;
	initialMap?: number[];
	configuredOrder?: string[];
	done: (manual?: { options: Options; map: number[] }) => void;
};
export function Mapping({ request }: { request: Request }) {
	const { t, lang } = useLang();
	const { name, d, robot, done } = request;
	const [opt, set] = useState(request.options),
		[error, fail] = useState("");
	const { joint, packed } = opt;
	const { map, labels, order } = useMemo(
		() => mapping(d, robot, opt, request.configuredOrder),
		[d, robot, opt, request.configuredOrder],
	);
	const [custom, change] = useState<number[] | undefined>(() =>
		order && request.initialMap?.every((v, i) => v === map[i])
			? undefined
			: request.initialMap,
	);
	const actual = custom || map;
	const columns = useMemo(
		() =>
			labels.map((name, index) => ({
				index,
				name:
					labels.indexOf(name) === labels.lastIndexOf(name)
						? name
						: `#${index + 1} · ${name}`,
			})),
		[labels],
	);
	function field(
		k: "joint" | "pos" | "rot" | "time" | "obj" | "objRot",
		text: string,
	) {
		return (
			<label>
				{text}
				<select
					value={opt[k]}
					onChange={(e) => {
						set({ ...opt, [k]: e.target.value });
						if (k === "joint") change(undefined);
					}}
				>
					<option value="">{t("None")}</option>
					{opt.keys.map((x) => {
						const a = d[x] as number[][];
						return (
							<option key={x} value={x}>
								{x} · {a.length} × {a[0]?.length || 1}
							</option>
						);
					})}
				</select>
			</label>
		);
	}
	function choice(k: "unit" | "up" | "order", text: string, list: string[]) {
		return (
			<label>
				{text}
				<select
					value={opt[k]}
					onChange={(e) => {
						if (k === "order" && opt.packed) change(undefined);
						set({ ...opt, [k]: e.target.value });
					}}
				>
					{list.map((v) => (
						<option key={v}>{v}</option>
					))}
				</select>
			</label>
		);
	}
	const matched = actual.filter((i) => i >= 0).length;
	const usedColumns = new Set(actual.filter((i) => i >= 0)).size;
	return (
		<>
			<h2>{t("Field mapping")}</h2>
			<p>
				{name} → {robot.name}
			</p>
			<details>
				<summary>
					{t("Source fields")} · {Object.keys(d).length}
				</summary>
				{Object.entries(d).map(([key, v]) => (
					<p key={key}>
						{key} ·{" "}
						{Array.isArray(v)
							? `${v.length} × ${Array.isArray(v[0]) ? v[0].length : 1}`
							: typeof v}{" "}
						<br />
						<code>
							{(Array.isArray(v) ? JSON.stringify(v[0]) : String(v))?.slice(
								0,
								52,
							)}
						</code>
					</p>
				))}
			</details>
			<div className="form">
				{field("joint", t("Joint positions"))}
				{field("time", t("Time (s)"))}
				{!packed && (
					<>
						{field("pos", t("Root position"))}
						{field("rot", t("Root quaternion"))}
					</>
				)}
				{field("obj", t("Object positions"))}
				{field("objRot", t("Object quaternions"))}
				<label>
					FPS
					<input
						disabled={!!opt.time}
						type="number"
						value={opt.fps}
						onChange={(e) => set({ ...opt, fps: +e.target.value })}
					/>
				</label>
				{choice("unit", t("Angles"), ["rad", "deg"])}
				{choice("up", t("Up axis"), ["Z", "Y"])}
				{choice("order", t("Quaternion"), ["xyzw", "wxyz", "rpy", "rotvec"])}
				<label>
					{t("Length")}
					<select
						value={opt.scale}
						onChange={(e) => set({ ...opt, scale: +e.target.value })}
					>
						<option value="1">m</option>
						<option value="0.01">cm</option>
						<option value="0.001">mm</option>
					</select>
				</label>
				<label>
					{t("Coordinates")}
					<select
						value={Number(opt.left)}
						onChange={(e) => set({ ...opt, left: !!+e.target.value })}
					>
						<option value="0">{t("Right-handed")}</option>
						<option value="1">{t("Left · reflect X")}</option>
					</select>
				</label>
			</div>
			<label className="row">
				<input
					type="checkbox"
					checked={opt.packed}
					onChange={(e) => {
						change(undefined);
						set({ ...opt, packed: e.target.checked });
					}}
				/>
				{t("First 7 columns are root XYZ + quaternion")}
			</label>
			{order && (
				<JointOrderEditor
					robot={robot}
					actual={actual}
					change={change}
					columns={labels.length}
					order={order}
				/>
			)}
			{joint && (
				<details
					open={matched !== robot.joints.length || matched !== labels.length}
				>
					<summary>
						{matched} / {robot.joints.length} {t("joints mapped")} ·{" "}
						{Math.max(0, labels.length - usedColumns)} {t("unused columns")}
					</summary>
					{robot.joints.map((j, i) => (
						<label className="between" key={j.joint}>
							{j.joint}
							<select
								value={actual[i]}
								onChange={(e) => {
									const next = actual.slice();
									next[i] = +e.target.value;
									change(next);
								}}
							>
								<option value={-1}>{t("Rest")}</option>
								{columns.map((column) => (
									<option key={column.index} value={column.index}>
										{column.name}
									</option>
								))}
							</select>
						</label>
					))}
				</details>
			)}
			<small>
				{t(
					"For unnamed joints, check the .py and model orders first. Prefer .py if both or neither fit. Unmapped joints stay at rest.",
				)}
			</small>
			{error && <p className="warning">{diagnostic(error, lang)}</p>}
			<div className="actions">
				<button onClick={() => done()}>{t("Cancel")}</button>
				<button
					className="primary"
					onClick={() => {
						try {
							done({ options: opt, map: actual });
						} catch (e) {
							fail(String(e));
						}
					}}
				>
					{t("Add as new clip")}
				</button>
			</div>
		</>
	);
}
