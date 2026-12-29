import { ChevronRight, FileUp, FolderOpen, Play } from "lucide-react";
import { useId } from "react";
import { useLang } from "../i18n";
import type { Demo } from "../preload";

export function Welcome({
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
