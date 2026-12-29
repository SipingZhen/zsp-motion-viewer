import {
	Bone,
	CircleDot,
	Crosshair,
	Hand,
	Maximize,
	Minimize,
	Orbit,
	Ruler,
	Scan,
} from "lucide-react";
import { useLang } from "../i18n";
import type { Probe } from "../probe";
import { Display } from "../RobotTools";
import type { MeasureMode, ModelView, Stage } from "../scene";

export function ViewportDock({
	mode,
	setMode,
	display,
	toggleDisplay,
	displaySide,
	hasRobot,
	hasBvh,
	bvhMode,
	switchBvhMode,
	motionWorkspace,
	stage,
	flags,
	displayFlags,
	measure,
	compare,
	playing,
	probe,
	wide,
	onFocus,
	onOrient,
	onTogglePoseDrag,
	onToggleOrbitDrag,
	onToggleMeasurePoints,
	onToggleMeasureRay,
	onToggleWide,
}: {
	mode: string;
	setMode: (mode: string) => void;
	display: ModelView;
	toggleDisplay: (layer: string) => void;
	displaySide?: string;
	hasRobot: boolean;
	hasBvh: boolean;
	bvhMode: "skeleton" | "skin";
	switchBvhMode: (nextMode: "skeleton" | "skin") => void;
	motionWorkspace: boolean;
	stage: Stage;
	flags: string[];
	displayFlags: string[];
	measure: MeasureMode;
	compare: boolean;
	playing: boolean;
	probe?: Probe;
	wide: boolean;
	onFocus: () => void;
	onOrient: (direction: string) => void;
	onTogglePoseDrag: () => void;
	onToggleOrbitDrag: () => void;
	onToggleMeasurePoints: () => void;
	onToggleMeasureRay: () => void;
	onToggleWide: () => void;
}) {
	const { lang, t } = useLang();
	return (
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
				<button title={t("Reset View")} onClick={onFocus}>
					<Scan />
				</button>
				<i />
				<Display stage={display} toggle={toggleDisplay} side={displaySide} />
				{hasRobot && (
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
							onClick={() => switchBvhMode("skeleton")}
						>
							<Bone />
							{t("Skeleton")}
						</button>
						<button
							title={t("Switch BVH to SMPL skinned human")}
							aria-pressed={bvhMode === "skin"}
							onClick={() => switchBvhMode("skin")}
						>
							{t("SMPL Skin")}
						</button>
					</>
				)}
				{motionWorkspace ? (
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
						disabled={measure !== "off" || compare || playing}
						onClick={onTogglePoseDrag}
					>
						<Hand />
						{stage.ik ? "IK" : t("Drag pose")}
					</button>
				) : (
					<button
						title={t("Orbit over links")}
						aria-pressed={flags.includes("Orbit drag")}
						disabled={measure !== "off" || mode === "Locked"}
						onClick={onToggleOrbitDrag}
					>
						<Orbit />
					</button>
				)}
				<select
					aria-label={t("View direction")}
					value=""
					onChange={(e) => onOrient(e.target.value)}
				>
					<option disabled value="">
						{t("View")}
					</option>
					{(["Front", "Back", "Left", "Right", "Top", "Bottom"] as const).map(
						(n) => (
							<option key={n} value={n}>
								{t(n)}
							</option>
						),
					)}
				</select>
				<i />
				<button
					title={t("Measure two points")}
					aria-pressed={measure === "points"}
					onClick={onToggleMeasurePoints}
				>
					<Ruler />
				</button>
				<button
					title={t("Ray distance probe")}
					aria-pressed={measure === "ray"}
					onClick={onToggleMeasureRay}
				>
					<Crosshair />
				</button>
				<button title={t("Expand")} onClick={onToggleWide}>
					{wide ? <Minimize /> : <Maximize />}
				</button>
			</div>
			{!playing && (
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
										: displayFlags.includes("Orbit drag") && mode !== "Locked"
											? t(
													"Drag anywhere to orbit · Turn off orbit over links to pose",
												)
											: t("Drag a joint to pose　·　Shift + drag base to lift")}
				</div>
			)}
		</>
	);
}
