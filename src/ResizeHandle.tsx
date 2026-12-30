import { useRef } from "react";
import { useLang } from "./i18n";

export function ResizeHandle({
	left = false,
	change,
}: {
	left?: boolean;
	change: (n?: number) => void;
}) {
	const { lang } = useLang(),
		zh = lang === "zh";
	const start = useRef<{ x: number; width: number } | null>(null);
	const sign = left ? 1 : -1;
	function width(target: HTMLElement) {
		return (
			(left
				? target.previousElementSibling
				: target.nextElementSibling
			)?.getBoundingClientRect().width ?? 280
		);
	}
	function resize(value: number) {
		change(
			Math.round(
				Math.max(
					left ? 240 : 260,
					Math.min(left ? 540 : 720, innerWidth * 0.36, value),
				),
			),
		);
	}
	return (
		<button
			type="button"
			className="panel-resize"
			aria-label={
				left
					? zh
						? "调整左侧面板宽度"
						: "Resize left panel"
					: zh
						? "调整右侧面板宽度"
						: "Resize right panel"
			}
			title={
				zh
					? "拖动或按左右键调整宽度，双击重置"
					: "Drag or use arrow keys to resize · Double-click to reset"
			}
			onDoubleClick={() => change(undefined)}
			onKeyDown={(e) => {
				if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
				e.preventDefault();
				e.stopPropagation();
				resize(
					width(e.currentTarget) + sign * (e.key === "ArrowRight" ? 24 : -24),
				);
			}}
			onPointerDown={(e) => {
				if (e.button !== 0) return;
				start.current = { x: e.clientX, width: width(e.currentTarget) };
				e.currentTarget.setPointerCapture(e.pointerId);
			}}
			onPointerMove={(e) => {
				if (start.current && e.currentTarget.hasPointerCapture(e.pointerId))
					resize(start.current.width + sign * (e.clientX - start.current.x));
			}}
			onLostPointerCapture={() => {
				start.current = null;
			}}
		/>
	);
}
