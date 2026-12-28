import type { ModelOption } from "./motion/roster";
export function RobotSelect({
	label,
	options,
	value,
	change,
	disabled,
}: {
	label: string;
	options: ModelOption[];
	value: string;
	change: (key: string) => void;
	disabled?: boolean;
}) {
	return (
		<label className="robot-select">
			{label}
			<select
				aria-label={label}
				value={value}
				disabled={disabled}
				onChange={(e) => change(e.target.value)}
			>
				{options.map((o) => (
					<option key={o.key} value={o.key}>
						{o.name}
					</option>
				))}
			</select>
		</label>
	);
}
