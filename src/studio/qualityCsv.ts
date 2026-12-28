import type { Take } from "../motion/library";
import type { Report } from "./quality";

export const names = {
	limit: ["位置超限", "Position limit"],
	velocity: ["速度超限", "Velocity limit"],
	jump: ["异常跳变", "Jump"],
	ground: ["穿地", "Below ground"],
	slide: ["疑似滑动", "Slip"],
	self: ["自碰撞", "Self-collision"],
};

function cell(value: string | number | undefined) {
	if (typeof value !== "string") return value ?? "";
	// Spreadsheet readers may evaluate filenames and joint names as formulas.
	const safe = /^\s*[=+@-]/.test(value) ? `'${value}` : value;
	return `"${safe.replaceAll('"', '""')}"`;
}

export function qualityCsv(zh: boolean) {
	const parts: string[] = ["\uFEFF"];
	function row(...values: (string | number | undefined)[]) {
		parts.push(`${values.map(cell).join(",")}\r\n`);
	}
	row(
		...(zh
			? [
					"文件路径",
					"状态",
					"帧率",
					"总帧数",
					"异常类型",
					"对象",
					"起始帧（从0开始）",
					"结束帧（含）",
					"起始秒",
					"结束秒",
					"峰值",
					"单位",
					"错误原因",
				]
			: [
					"File path",
					"Status",
					"FPS",
					"Frames",
					"Event",
					"Target",
					"Start frame (0-based)",
					"End frame (inclusive)",
					"Start (s)",
					"End (s)",
					"Peak",
					"Unit",
					"Error",
				]),
	);
	return {
		add(
			{ clip, input }: Pick<Take, "clip" | "input">,
			result: Report | string,
		) {
			const path = input?.name ?? clip.name;
			const meta = [clip.fps, clip.rows.length];
			if (typeof result === "string" || !result.events.length) {
				const failed = typeof result === "string";
				row(
					path,
					failed ? (zh ? "检查失败" : "Error") : zh ? "通过" : "Pass",
					...meta,
					...Array<string>(8).fill(""),
					failed ? result : "",
				);
				return;
			}
			for (const e of result.events) {
				row(
					path,
					zh ? "异常" : "Finding",
					...meta,
					names[e.kind][zh ? 0 : 1],
					e.name,
					e.frame,
					e.end,
					clip.times[e.frame],
					clip.times[e.end],
					e.peak,
					e.unit,
					"",
				);
			}
		},
		blob: () => new Blob(parts, { type: "text/csv;charset=utf-8" }),
	};
}
