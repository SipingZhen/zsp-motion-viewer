import { translate } from "../i18n/labels";
import { seriesKeys } from "./fields";
import { recordedRate, sourceJointNames } from "./index";
import type { MotionInput } from "./settings";

export function summary(input: MotionInput, zh: boolean) {
	const tr = (a: string, b: string) => (zh ? a : b);
	const { name, data, columns, applied: o, rateSource, unused } = input;
	const source = sourceJointNames(data, o.packed, columns.size);
	const missing = [...columns].filter(([, k]) => k < 0).map(([key]) => key);
	const aliases = [...columns].filter(
		([key, k]) => Array.isArray(source) && k >= 0 && source[k] !== key,
	);
	const defaults = tr("默认", "Default"),
		inferred = tr("推断", "Inferred"),
		file = tr("文件", "File");
	const notes: string[] = [];
	if (missing.length)
		notes.push(
			`${tr("未映射，使用初始姿态", "Unmapped, using rest pose")} · ${missing.join(", ")}`,
		);
	if (unused.length)
		notes.push(`${tr("未使用列", "Unused columns")} · ${unused.join(", ")}`);
	if (aliases.length && Array.isArray(source))
		notes.push(
			`${tr("别名映射", "Alias mapping")} · ${aliases.map(([joint, k]) => `${source[k]} → ${joint}`).join(", ")}`,
		);
	if (o.joint && !Array.isArray(source))
		notes.push(
			tr("无关节名，请核对列顺序", "No joint names. Verify column order."),
		);
	if (rateSource === "Default")
		notes.push(
			tr("缺少有效时间信息，默认 60 FPS", "No valid timing. Assuming 60 FPS."),
		);
	for (const [key, list] of Object.entries(seriesKeys)) {
		const candidates = list.filter((k) => o.keys.includes(k));
		if (candidates.length > 1)
			notes.push(
				`${tr("多个候选字段", "Multiple candidates")} · ${key} · ${candidates.join(", ")}`,
			);
	}
	const rate = recordedRate(data);
	const time = data[o.time];
	if (
		rate &&
		Array.isArray(time) &&
		time.length > 1 &&
		Math.abs(
			(rate.fps * (Number(time.at(-1)) - Number(time[0]))) / (time.length - 1) -
				1,
		) > 0.01
	)
		notes.push(tr("帧率与时间戳不一致", "FPS conflicts with timestamps"));
	if (!o.packed && (!o.pos || !o.rot))
		notes.push(
			tr(
				"缺失的根位姿分量取自初始姿态",
				"Missing root components use the rest pose",
			),
		);
	if (
		(o.packed || o.rot) &&
		!data.quat_order &&
		["xyzw", "wxyz"].includes(o.order) &&
		input.overrides.order === undefined
	)
		notes.push(
			`${tr("请确认四元数顺序", "Verify quaternion order")} · ${o.order}`,
		);
	function field(label: string, key: string) {
		const v = data[key];
		const shape = Array.isArray(v)
			? `${v.length} × ${Array.isArray(v[0]) ? v[0].length : 1}`
			: "";
		const header = (data.__headers as Record<string, string> | undefined)?.[
			key
		];
		const derived =
			Array.isArray(data.__derived) && data.__derived.includes(key);
		const shapeInfo = (data.__shapes as Record<string, number[]> | undefined)?.[
			key
		];
		const size = Array.isArray(shapeInfo) ? shapeInfo.join(" × ") : shape;
		return `${label} · ${key ? `${derived ? inferred : file} · ${key} ${size}${typeof header === "string" ? ` ← ${header}` : ""}` : defaults}`;
	}
	const setting = tr("设置", "Settings");
	const origin = (
		key: "order" | "packedOrder" | "unit" | "scale" | "up" | "left",
		recorded: unknown,
		fallback = defaults,
	) =>
		input.overrides[key] !== undefined || input.base[key] !== o[key]
			? setting
			: recorded
				? file
				: fallback;
	const info = [
		`${name.includes(".") ? name.split(".").pop()?.toUpperCase() : name} · ${columns.size - missing.length}/${columns.size} ${tr("关节已映射", "joints mapped")}`,
		field(tr("关节", "Joints"), o.joint),
		...(o.packed
			? [
					`${origin("packedOrder", data.packed_order, inferred)} · ${
						o.order === "rotvec" || o.order === "rpy"
							? `pos + ${o.order}`
							: o.packedOrder
					}`,
				]
			: [
					field(tr("根位置", "Root position"), o.pos),
					field(tr("根旋转", "Root rotation"), o.rot),
				]),
		...(o.obj
			? [
					field(tr("物体", "Objects"), o.obj),
					field(tr("旋转", "Rotation"), o.objRot),
				]
			: []),
		o.time
			? field(tr("时间", "Time"), o.time)
			: `${rateLabel(rateSource, zh)} · ${o.fps} FPS`,
		`${origin("order", data.quat_order, inferred)} · ${o.order}`,
		`${origin("up", data.up_axis)} · ${o.up} ↑`,
		`${origin("left", data.handedness ?? data.coordinates)} · ${o.left ? tr("左手系", "Left-handed") : tr("右手系", "Right-handed")}`,
		`${origin("unit", data.angle_unit ?? data.units ?? data.unit)} · ${o.unit}`,
		`${origin("scale", data.length_unit)} · × ${o.scale} m`,
	];
	return { notes, info };
}
export function rateLabel(s: string, zh: boolean) {
	if (!zh) return s;
	return (
		(
			{
				"File override": translate("zh", "File override"),
				Folder: translate("zh", "Rate folder"),
				Timestamps: "时间戳",
				Default: "默认值",
			} as Record<string, string>
		)[s] ?? s.replace(/^File/, translate("zh", "Rate file"))
	);
}
