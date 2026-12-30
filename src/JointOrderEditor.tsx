import { GripVertical } from "lucide-react";
import { useState } from "react";
import { useLang } from "./i18n";
import type { JointOrder } from "./motion/jointOrder";
import type { Robot } from "./robot";

type Props = {
	robot: Robot;
	order: { choices: JointOrder[]; selected: JointOrder };
	columns: number;
	actual: number[];
	change: (map?: number[]) => void;
};

export function JointOrderEditor({
	robot,
	order,
	columns,
	actual,
	change,
}: Props) {
	const { t } = useLang();
	const [drag, setDrag] = useState<{ from: number; to: number }>();
	const matches = (choice: JointOrder) =>
		choice.map.every((v, i) => v === actual[i]);
	const preset =
		actual === order.selected.map
			? "auto"
			: (order.choices.find(matches)?.name ?? "custom");
	const list = Array.from({ length: columns }, (_, i) => actual.indexOf(i));
	const complete = actual.every((v, i) => list[v] === i);
	function move(from: number, to: number) {
		if (from === to || to < 0 || to >= columns) return;
		const next = list.slice();
		next.splice(to, 0, ...next.splice(from, 1));
		change(actual.map((_, i) => next.indexOf(i)));
	}
	return (
		<div className="joint-order">
			<label className="between">
				{t("Joint order")}
				<select
					value={preset}
					onChange={(e) =>
						change(
							order.choices.find((c) => c.name === e.target.value)?.map.slice(),
						)
					}
				>
					<option value="auto">
						{t("Automatic")} · {t(order.selected.name)}
					</option>
					{order.choices.map((c) => (
						<option key={c.name} value={c.name}>
							{t(c.name)}
						</option>
					))}
					{preset === "custom" && (
						<option value="custom" disabled>
							{t("Custom order")}
						</option>
					)}
				</select>
			</label>
			{complete && (
				<details>
					<summary>
						{t("Reorder joints")} · {columns}
					</summary>
					<small>
						{t("Columns stay fixed. Drag a joint or use ↑ / ↓ to move it.")}
					</small>
					<div className="joint-order-list">
						{list.map((joint, i) => {
							const name = robot.joints[joint]?.joint ?? t("Unused");
							return (
								<button
									type="button"
									key={joint < 0 ? `empty${i}` : joint}
									title={name}
									className={
										drag?.to === i ? "target" : drag?.from === i ? "moving" : ""
									}
									onKeyDown={(e) => {
										if (e.key === "ArrowUp" || e.key === "ArrowDown") {
											e.preventDefault();
											move(i, i + (e.key === "ArrowDown" ? 1 : -1));
										}
									}}
									onPointerDown={(e) => {
										if (e.button !== 0 || !e.isPrimary) return;
										e.currentTarget.setPointerCapture(e.pointerId);
										setDrag({ from: i, to: i });
									}}
									onPointerMove={(e) => {
										if (
											!drag ||
											!e.currentTarget.hasPointerCapture(e.pointerId)
										)
											return;
										const box = e.currentTarget.parentElement;
										if (!box) return;
										const rect = box.getBoundingClientRect();
										if (e.clientY < rect.top + 20) box.scrollTop -= 10;
										if (e.clientY > rect.bottom - 20) box.scrollTop += 10;
										const to = Math.floor(
											(e.clientY - rect.top + box.scrollTop) /
												e.currentTarget.offsetHeight,
										);
										setDrag({
											...drag,
											to: Math.max(0, Math.min(columns - 1, to)),
										});
									}}
									onPointerUp={() => {
										if (drag) move(drag.from, drag.to);
										setDrag(undefined);
									}}
									onLostPointerCapture={() => setDrag(undefined)}
								>
									<span>{i + 1}</span>
									<GripVertical size={15} />
									<strong>{name}</strong>
								</button>
							);
						})}
					</div>
				</details>
			)}
		</div>
	);
}
