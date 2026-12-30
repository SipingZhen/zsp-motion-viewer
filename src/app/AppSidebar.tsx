import {
	Activity,
	Bone,
	Box,
	Eye,
	EyeOff,
	FolderOpen,
	Plus,
	RefreshCcw,
	Scan,
	X,
} from "lucide-react";
import type { ReactNode } from "react";
import { type GhostSettings, Ghosts } from "../Ghosts";
import { useLang } from "../i18n";
import { diagnostic } from "../i18n/diagnostics";
import type { RobotLimitConfig } from "../limits";
import { MotionSettings } from "../MotionSettings";
import { MotionTree } from "../MotionTree";
import type { Clip } from "../motion";
import type { Fields } from "../motion/adapters";
import { type Library, libraryKey, type Take } from "../motion/library";
import type { ModelOption } from "../motion/roster";
import type { Folders, MotionInput, Preferences } from "../motion/settings";
import type { BatchSettings } from "../motion/useBatch";
import { RobotSelect } from "../RobotSelect";
import { MeshList, type Source } from "../RobotTools";
import type { Robot } from "../robot";
import type { Item } from "../scene";

export type MotionIssue = {
	id: number;
	name: string;
	data?: Fields;
	error: string;
};

export function AppSidebar({
	tab,
	setTab,
	robot,
	skeleton,
	models,
	activeKey,
	urdfChoices,
	busy,
	limitConfig,
	hasBvh,
	bvhMode,
	robotItems,
	takes,
	current,
	active,
	clip,
	stageRow,
	mode,
	libraries,
	batchSettings,
	ghosts,
	setGhosts,
	folders,
	issues,
	extras,
	selected,
	multiButton,
	onSwitchModel,
	onLoadLimits,
	onClearLimits,
	onSwitchBvhMode,
	onResetCustomHuman,
	onShowWarnings,
	onOpenMesh,
	onOpenFolder,
	onOpenFiles,
	onOpenBatch,
	onExportQuality,
	onActivateTake,
	onDeleteTake,
	onOpenLibrary,
	onBindMotion,
	onChangeSettings,
	onMapFields,
	onDismissIssue,
	onRestoreOriginal,
	onAddShape,
	onAnimateItem,
	onReplaceTrackedShape,
	onSelectItem,
	onFocusItem,
	onToggleVisibility,
	onRemoveItem,
}: {
	tab: string;
	setTab: (tab: string) => void;
	robot?: Robot;
	skeleton?: Robot;
	models: ModelOption[];
	activeKey: string;
	urdfChoices: Map<string, string>;
	busy: string;
	limitConfig?: RobotLimitConfig;
	hasBvh: boolean;
	bvhMode: "skeleton" | "skin";
	robotItems: Item[];
	takes: Take[];
	current: number;
	active: Take;
	clip: Clip;
	stageRow: number[];
	mode: string;
	libraries: Map<string, Library>;
	batchSettings: BatchSettings;
	ghosts: GhostSettings;
	setGhosts: (v: GhostSettings) => void;
	folders: Folders;
	issues: MotionIssue[];
	extras: Item[];
	selected?: Item;
	multiButton: ReactNode;
	onSwitchModel: (key: string, motionTab?: boolean) => void;
	onLoadLimits: () => void;
	onClearLimits: () => void;
	onSwitchBvhMode: (nextMode: "skeleton" | "skin") => void;
	onResetCustomHuman?: () => void;
	onShowWarnings: (warnings: string[]) => void;
	onOpenMesh: (src: Source) => void;
	onOpenFolder: () => void;
	onOpenFiles: () => void;
	onOpenBatch: () => void;
	onExportQuality: () => void;
	onActivateTake: (index: number) => void;
	onDeleteTake: (take: Take, index: number) => void;
	onOpenLibrary: (entry: Library) => void;
	onBindMotion: (key: string) => void;
	onChangeSettings: (scope: string | null, values: Preferences) => void;
	onMapFields: (name: string, data: Fields, input?: MotionInput) => void;
	onDismissIssue: (issue: MotionIssue) => void;
	onRestoreOriginal: () => void;
	onAddShape: (ball: boolean) => void;
	onAnimateItem: (item: Item) => void;
	onReplaceTrackedShape: (target: Item) => void;
	onSelectItem: (item: Item) => void;
	onFocusItem: (item: Item) => void;
	onToggleVisibility: (item: Item, branch: boolean) => void;
	onRemoveItem: (item: Item) => void;
}) {
	const { lang, t } = useLang();
	const limitSource =
		limitConfig?.source ?? (robot?.format === "mjcf" ? "MJCF" : "URDF");

	function itemRow(o: Item) {
		return (
			<div
				className={`asset ${selected === o ? "active" : ""}`}
				key={o.body.uuid}
			>
				<button
					title={o.link?.joint || o.name}
					style={{ paddingLeft: 8 + Math.min(6, o.link?.depth || 0) * 9 }}
					onClick={() => onSelectItem(o)}
					onDoubleClick={() => onFocusItem(o)}
				>
					{o.link && o.index >= 0 ? <Bone /> : <Box />}
					<span>{o.name}</span>
				</button>
				<button
					title={t("Toggle geometry · Shift for branch")}
					onClick={(e) => onToggleVisibility(o, e.shiftKey)}
				>
					{o.geometry.visible && o.body.visible ? <Eye /> : <EyeOff />}
				</button>
				{o.source && (
					<button
						title={t("Preview mesh")}
						onClick={() => {
							if (o.source) onOpenMesh(o.source);
						}}
					>
						<Scan />
					</button>
				)}
				{!o.link && o.index < 0 && (
					<button title={t("Remove object")} onClick={() => onRemoveItem(o)}>
						<X />
					</button>
				)}
			</div>
		);
	}

	return (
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
					change={(key) => onSwitchModel(key)}
				/>
			)}
			{robot &&
				(tab === "Robot" || tab === "Motion") &&
				urdfChoices.size > 1 && (
					<label className="robot-select">
						{t("Select robot")}
						<select
							aria-label={t("Select robot")}
							title={t(
								"This folder contains more than one robot model. Choose which robot to open.",
							)}
							value={robot.path}
							disabled={!!busy}
							onChange={(e) => {
								const key = urdfChoices.get(e.target.value);
								if (key) onSwitchModel(key, tab === "Motion");
							}}
						>
							{[...urdfChoices.keys()].map((path) => (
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
								<small title={limitSource}>
									{t("Limits")} · {limitSource}
								</small>
								<div className="row">
									<button
										title={t("Load Isaac Lab .py limit config")}
										onClick={onLoadLimits}
									>
										.py
									</button>
									{limitConfig && (
										<button
											title={t("Clear .py limits and restore model limits")}
											onClick={onClearLimits}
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
											onClick={() => onSwitchBvhMode("skeleton")}
										>
											{t("Skeleton")}
										</button>
										<button
											title={t("Switch BVH to SMPL skinned human")}
											aria-pressed={bvhMode === "skin"}
											onClick={() => onSwitchBvhMode("skin")}
										>
											{t("SMPL Skin")}
										</button>
									</div>
								</div>
							)}
							{onResetCustomHuman && (
								<button
									className="secondary"
									title={
										lang === "zh"
											? "清除浏览器本地保存的自定义人体模型并恢复内置 CC0 人体"
											: "Clear locally cached custom human model and restore bundled CC0 human"
									}
									onClick={onResetCustomHuman}
								>
									<RefreshCcw />
									{lang === "zh" ? "恢复默认 CC0 人体" : "Restore CC0 human"}
								</button>
							)}
							{robot.warnings.length > 0 && (
								<button
									className="warning"
									onClick={() => onShowWarnings(robot.warnings)}
								>
									{robot.warnings.length} {t("warnings")}
								</button>
							)}
						</section>
						<div className="row clip-shortcuts">{multiButton}</div>
						<MeshList key={robot.path} robot={robot} preview={onOpenMesh} />
						<div className="structure-label">{t("Structure")}</div>
						<div className="list">{robotItems.map(itemRow)}</div>
					</>
				) : (
					<button onClick={onOpenFolder}>
						<FolderOpen />
						{t("Robot folder")}
					</button>
				))}
			{tab === "Motion" && (
				<>
					<section className="between clip-header">
						<h3>{t("Clips")}</h3>
						{takes.length > 1 && (
							<button className="secondary" onClick={onOpenBatch}>
								{lang === "zh" ? "重采样 / 批量" : "Resample / Batch"}
							</button>
						)}
						<button title={t("Add motion")} onClick={onOpenFiles}>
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
										(item, i) => i > 0 && !batchSettings.excluded.has(item.id),
									)
								}
								onClick={onExportQuality}
							>
								{lang === "zh" ? "质检 CSV" : "Quality CSV"}
							</button>
							{multiButton}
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
								<button title={v.clip.name} onClick={() => onActivateTake(i)}>
									<Activity />
									<span>
										{name}
										{v.past.length ? " *" : ""}
									</span>
								</button>
								{i > 0 && (
									<button
										title={t("Delete motion")}
										onClick={() => onDeleteTake(v, i)}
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
								onClick={() => onOpenLibrary(entry)}
							>
								{lang === "zh" ? "切换到" : "Switch to"} {entry.robot.name} ·{" "}
								{entry.takes.length - 1}
							</button>
						))}
						<div className={`asset ${current === 0 ? "active" : ""}`}>
							<button
								title={takes[0].clip.name}
								onClick={() => onActivateTake(0)}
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
							label={lang === "zh" ? "动作绑定机器人" : "Bind motion to robot"}
							options={models.filter(
								(o) =>
									o.key === activeKey ||
									(!o.key.startsWith("bvh:") &&
										o.key !== "builtin://smpl-human"),
							)}
							value={activeKey}
							change={onBindMotion}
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
							update={onChangeSettings}
							map={() => {
								if (active.input)
									onMapFields(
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
											onClick={() => onDismissIssue(issue)}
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
												if (issue.data) onMapFields(issue.name, issue.data);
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
							{clip.rows.length} {t("frames")} · {+clip.fps.toFixed(3)} FPS
						</p>
						<p>{lang === "zh" ? "Z 轴向上" : "Z-up"} · m · rad · XYZW</p>
						<small>{diagnostic(clip.source, lang)}</small>
						<h4>{lang === "zh" ? "根位置 XYZ · m" : "Root XYZ · m"}</h4>
						<code data-testid="root-xyz">
							{stageRow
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
						{(active.past.length > 0 || active.clip !== active.original) && (
							<button onClick={onRestoreOriginal}>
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
						<button onClick={() => onAddShape(false)}>
							<Plus />
							{t("Box")}
						</button>
						<button onClick={() => onAddShape(true)}>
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
									onClick={() => onAnimateItem(selected)}
								>
									{t("Animate in a copy")}
								</button>
								{active.objects.length > 0 && (
									<h4>{t("Replace tracked shape")}</h4>
								)}
								{active.objects.map((o) => (
									<button
										key={o.body.uuid}
										onClick={() => onReplaceTrackedShape(o)}
									>
										{t("Bind to")} {o.name}
									</button>
								))}
							</section>
						)}
					<button onClick={onOpenFiles}>
						<FolderOpen />
						{t("Import mesh")}
					</button>
				</>
			)}
		</aside>
	);
}
