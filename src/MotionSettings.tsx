import { summary, rateLabel } from "./motion/summary";
import { useMemo } from "react";
import { useState } from "react";
import { File, Folder, RotateCcw } from "lucide-react";
import {
	foldersOf,
	type Folders,
	type MotionInput,
	type Preferences,
} from "./motion/settings";
import { useLang } from "./i18n";

type Props = {
	input: MotionInput;
	fps: number;
	folders: Folders;
	update: (scope: string | null, values: Preferences) => void;
	map: () => void;
};
export function MotionSettings({ input, fps, folders, update, map }: Props) {
	const { lang, t } = useLang();
	const [scope, setScope] = useState<string | null>(null);
	const [error, setError] = useState("");
	const file = scope === null;
	const values = file ? input.overrides : (folders.get(scope) ?? {});
	const paths = foldersOf(input.name).reverse();
	function change(
		key: keyof Preferences,
		value: Preferences[keyof Preferences],
	) {
		const next = { ...values };
		if (value === undefined) delete next[key];
		else Object.assign(next, { [key]: value });
		setError("");
		update(scope, next);
	}
	function select(
		key: Exclude<keyof Preferences, "fps">,
		title: string,
		choices: [string, string | number | boolean][],
	) {
		const current = choices.find(([_, v]) => v === input.applied[key])?.[0];
		return (
			<label>
				{title}
				<select
					aria-label={title}
					value={String(values[key] ?? "")}
					onChange={(e) =>
						change(
							key,
							choices.find(([_, v]) => String(v) === e.target.value)?.[1],
						)
					}
				>
					<option value="">
						{file && current ? `${t("Auto")} · ${current}` : t("Auto")}
					</option>
					{choices.map(([label, value]) => (
						<option key={label} value={String(value)}>
							{label}
						</option>
					))}
				</select>
			</label>
		);
	}
	const report = useMemo(() => summary(input, lang === "zh"), [input, lang]);
	const displayed = +fps.toFixed(4);
	return (
		<section className="motion-settings">
			<div className="between">
				<h4>{t("Motion settings")}</h4>
				<button
					title={t("Reset settings for this scope")}
					disabled={!Object.keys(values).length}
					onClick={() => {
						setError("");
						update(scope, {});
					}}
				>
					<RotateCcw /> {t("Reset")}
				</button>
			</div>
			<details className="parse-summary">
				<summary className={report.notes.length ? "review" : ""}>
					{report.notes.length
						? lang === "zh"
							? "⚠ 请确认解析设置"
							: "⚠ Verify import settings"
						: lang === "zh"
							? "解析摘要"
							: "Import summary"}
				</summary>
				{[...report.notes, ...report.info].map((line) => (
					<small key={line}>{line}</small>
				))}
			</details>
			<div className="row scope">
				<button
					aria-pressed={file}
					onClick={() => {
						setError("");
						setScope(null);
					}}
				>
					<File /> {t("File")}
				</button>
				<button
					aria-pressed={!file}
					onClick={() => {
						setError("");
						setScope(scope ?? paths[0]);
					}}
				>
					<Folder /> {t("Folder")}
				</button>
			</div>
			{!file &&
				(paths.length === 1 ? (
					<small>{scope || t("Loose files")}</small>
				) : (
					<select
						aria-label={t("Settings folder")}
						value={scope}
						onChange={(e) => {
							setError("");
							setScope(e.target.value);
						}}
					>
						{paths.map((path) => (
							<option key={path} value={path}>
								{path}
							</option>
						))}
					</select>
				))}
			<label className="between">
				FPS
				<input
					key={JSON.stringify([scope, values.fps, displayed])}
					aria-label={t("Motion FPS")}
					type="number"
					min="0"
					max="10000"
					step="any"
					defaultValue={values.fps ?? ""}
					placeholder={file ? String(displayed) : t("Auto")}
					onKeyDown={(e) => {
						if (e.key === "Enter") e.currentTarget.blur();
						if (e.key === "Escape") {
							e.stopPropagation();
							e.currentTarget.value = String(values.fps ?? "");
							e.currentTarget.blur();
						}
					}}
					onBlur={(e) => {
						const field = e.currentTarget;
						const value = field.valueAsNumber;
						if (
							!field.validity.valid ||
							(field.value && !(value > 0 && value <= 10000))
						) {
							field.value = String(values.fps ?? "");
							setError(t("Enter FPS above 0 and up to 10,000."));
							return;
						}
						setError("");
						const next = field.value ? value : undefined;
						if (next !== values.fps) change("fps", next);
					}}
				/>
			</label>
			{error && <small className="warning">{error}</small>}
			<small data-testid="rate-source">
				{!file && `${t("Current file")} · `}
				{displayed} FPS · {rateLabel(input.rateSource, lang === "zh")}
			</small>
			{!file && (
				<small>
					{t("Defaults for missing values in this folder")}
					{scope ? ` ${t("and its subfolders")}` : ""}
					{lang === "zh" ? "。" : ". "}
					{t("File settings take priority.")}
				</small>
			)}
			{file && input.base.time && (
				<small>
					{t(
						"Setting FPS replaces timestamps with uniform steps. Clear FPS to restore them.",
					)}
				</small>
			)}
			<details>
				<summary>{t("Units & orientation")}</summary>
				<div className="form">
					{select("unit", t("Angles"), [
						["rad", "rad"],
						["deg", "deg"],
					])}
					{select("scale", t("Length"), [
						["m", 1],
						["cm", 0.01],
						["mm", 0.001],
					])}
					{select("up", t("Up axis"), [
						["Z", "Z"],
						["Y", "Y"],
					])}
					{select("left", t("Handedness"), [
						[t("RightHand"), false],
						[t("LeftHand"), true],
					])}
					{select(
						"order",
						t("Rotation"),
						file && input.base.packed
							? ["rpy", "rotvec"].includes(input.base.order)
								? [
										["rotvec", "rotvec"],
										["rpy", "rpy"],
									]
								: [
										["xyzw", "xyzw"],
										["wxyz", "wxyz"],
									]
							: [
									["xyzw", "xyzw"],
									["wxyz", "wxyz"],
									...(file
										? [
												["rpy", "rpy"] as [string, string],
												["rotvec", "rotvec"] as [string, string],
											]
										: []),
								],
					)}
					{input.applied.packed &&
						!["rpy", "rotvec"].includes(input.applied.order) &&
						select("packedOrder", t("Packed layout"), [
							["pos + quat", "pos-quat"],
							["quat + pos", "quat-pos"],
						])}
				</div>
			</details>
			{file && <button onClick={map}>{t("Field mapping…")}</button>}
		</section>
	);
}
