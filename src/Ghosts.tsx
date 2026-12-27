import { useLang } from "./i18n";
import type { Robot } from "./robot";
export const initialGhosts = {
	count: 0,
	step: 5,
	direction: "both",
	link: "",
	branch: false,
};
export type GhostSettings = typeof initialGhosts;
export function Ghosts({
	robot,
	value,
	change,
}: {
	robot: Robot;
	value: GhostSettings;
	change: (v: GhostSettings) => void;
}) {
	const { lang } = useLang(),
		tr = (cn: string, en: string) => (lang === "zh" ? cn : en);
	return (
		<section className="motion-settings">
			<details open={value.count > 0 || undefined}>
				<summary>{tr("多帧残影", "Motion ghosts")}</summary>
				<label>
					{tr("每侧数量", "Poses per side")}
					<select
						value={value.count}
						onChange={(e) => change({ ...value, count: +e.target.value })}
					>
						{[0, 1, 2, 3, 4].map((i) => (
							<option key={i} value={i}>
								{i || tr("关闭", "Off")}
							</option>
						))}
					</select>
				</label>
				<label>
					{tr("间隔（帧）", "Interval (frames)")}
					<input
						type="number"
						min={1}
						max={500}
						value={value.step}
						onChange={(e) =>
							change({
								...value,
								step: Math.max(1, Math.min(500, Math.round(+e.target.value))),
							})
						}
					/>
				</label>
				<label>
					{tr("显示范围", "Range")}
					<select
						value={value.direction}
						onChange={(e) => change({ ...value, direction: e.target.value })}
					>
						<option value="both">{tr("前后", "Both")}</option>
						<option value="past">{tr("过去 · 青色", "Past · cyan")}</option>
						<option value="future">
							{tr("未来 · 橙色", "Future · orange")}
						</option>
					</select>
				</label>
				<label>
					{tr("连杆", "Link")}
					<select
						value={value.link}
						onChange={(e) => change({ ...value, link: e.target.value })}
					>
						<option value="">{tr("全身", "Full body")}</option>
						{robot.links.map((l) => (
							<option key={l.name}>{l.name}</option>
						))}
					</select>
				</label>
				{value.link && (
					<label>
						<input
							type="checkbox"
							checked={value.branch}
							onChange={(e) => change({ ...value, branch: e.target.checked })}
						/>
						{tr("包含子连杆", "Include descendants")}
					</label>
				)}
			</details>
		</section>
	);
}
