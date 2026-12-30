import {
	CircleHelp,
	Download,
	FilePlus2,
	FileUp,
	FolderOpen,
	Languages,
	PanelLeft,
	PanelRight,
	Redo2,
	ShieldCheck,
	Undo2,
} from "lucide-react";
import type { ReactNode } from "react";
import { useLang } from "../i18n";

export function AppHeader({
	empty,
	canUndo,
	canRedo,
	canCompare,
	compare,
	robotName,
	motionWorkspace,
	recordingButton,
	toolsButton,
	onNewSession,
	onOpen,
	onOpenFolder,
	onUndo,
	onRedo,
	onToggleCompare,
	onToggleAssets,
	onToggleInspector,
	onExport,
	onHelp,
}: {
	empty: boolean;
	canUndo: boolean;
	canRedo: boolean;
	canCompare: boolean;
	compare: boolean;
	robotName?: string;
	motionWorkspace: boolean;
	recordingButton: ReactNode;
	toolsButton: ReactNode;
	onNewSession: () => void;
	onOpen: () => void;
	onOpenFolder: () => void;
	onUndo: () => void;
	onRedo: () => void;
	onToggleCompare: () => void;
	onToggleAssets: () => void;
	onToggleInspector: () => void;
	onExport: () => void;
	onHelp: () => void;
}) {
	const { lang, setLang, t } = useLang();
	return (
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
					<button title={t("New session")} onClick={onNewSession}>
						<FilePlus2 />
						<span>{t("New")}</span>
					</button>
					<button title={t("Open files")} onClick={onOpen}>
						<FileUp />
						<span>{t("Open")}</span>
					</button>
					<button title={t("Open folder")} onClick={onOpenFolder}>
						<FolderOpen />
					</button>
					<i />
					<button disabled={!canUndo} title={t("Undo")} onClick={onUndo}>
						<Undo2 />
					</button>
					<button title={t("Redo")} disabled={!canRedo} onClick={onRedo}>
						<Redo2 />
					</button>
					{canCompare && (
						<button
							title={t("Compare original")}
							aria-pressed={compare}
							onClick={onToggleCompare}
						>
							{t("Original")}
						</button>
					)}
				</>
			)}
			<div className="grow" />
			{recordingButton}
			{toolsButton}
			{robotName && (
				<span className="workspace-mode">
					{motionWorkspace ? t("Motion") : t("Robot")} · {robotName}
				</span>
			)}
			{empty ? (
				<span className="privacy">
					<ShieldCheck />
					{t("Local files only")}
				</span>
			) : (
				<>
					<button title={t("Assets")} onClick={onToggleAssets}>
						<PanelLeft />
					</button>
					<button title={t("Inspector")} onClick={onToggleInspector}>
						<PanelRight />
					</button>
					{robotName && (
						<button className="primary" title={t("Export")} onClick={onExport}>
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
			<button title={t("Help")} onClick={onHelp}>
				<CircleHelp />
				<span>{t("Help")}</span>
			</button>
		</header>
	);
}
