import { numpy } from "./numpy";
import { decodeTorchZip, unpickle } from "./pickle";

export type Fields = Record<string, unknown>;
const rootKeys = ["root_x", "root_y", "root_z"],
	rotKeys = ["root_qx", "root_qy", "root_qz", "root_qw"];
export const rootHeader = [...rootKeys, ...rotKeys];

function isNumericRow(v: unknown): v is number[] {
	return (
		Array.isArray(v) &&
		v.length > 0 &&
		v.every((x) => typeof x === "number" && Number.isFinite(x))
	);
}

function isUnitNorm4(rows: number[][], start: number) {
	if (!rows.length || rows[0].length < start + 4) return false;
	const step = Math.max(1, Math.floor(rows.length / 20));
	let ok = 0,
		total = 0;
	for (let i = 0; i < rows.length; i += step) {
		const r = rows[i];
		const n = Math.hypot(r[start], r[start + 1], r[start + 2], r[start + 3]);
		if (Math.abs(n - 1) < 0.08) ok++;
		total++;
	}
	return total > 0 && ok / total >= 0.9;
}

function unpackPose7(d: Fields) {
	for (const key of ["object_pose", "obj_pose", "object_qpos", "obj_qpos"]) {
		const raw = d[key];
		if (
			!Array.isArray(raw) ||
			!raw.length ||
			!isNumericRow(raw[0]) ||
			raw[0].length % 7 !== 0
		)
			continue;
		const rows = raw as number[][];
		const count = rows[0].length / 7;
		const quatFirst = isUnitNorm4(rows, 0) && !isUnitNorm4(rows, 3);
		for (let j = 0; j < count; j++) {
			const off = j * 7;
			const pOff = quatFirst ? off + 4 : off;
			const qOff = quatFirst ? off : off + 3;
			if (!d[`object${j}_pos`])
				d[`object${j}_pos`] = rows.map((r) => r.slice(pOff, pOff + 3));
			if (!d[`object${j}_quat`])
				d[`object${j}_quat`] = rows.map((r) => r.slice(qOff, qOff + 4));
		}
		if (quatFirst && !d.quat_order) d.quat_order = "wxyz";
	}
}

export type MotionEntry = { label?: string; fields: Fields; error?: string };

function record(v: unknown): v is Fields {
	return !!v && typeof v === "object" && !Array.isArray(v);
}

function containsSeries(value: Fields) {
	return Object.entries(value).some(
		([key, v]) =>
			Array.isArray(v) &&
			v.length &&
			(Array.isArray(v[0]) ||
				/^(frames|joint_pos|dof_pos|poses|motion|qpos|root_pos)$/i.test(key)),
	);
}

// Separate a clip container before normalizing individual frame arrays. Metadata
// on the container is a default, and each child can provide its own values.
export function motionEntries(raw: unknown): MotionEntry[] {
	const parent = record(raw) ? raw : {};
	const container =
		parent.clips ?? parent.motions ?? parent.sequences ?? parent.animations;
	const source = container ?? raw;
	const children: [string, Fields][] = [];
	if (Array.isArray(source)) {
		if (
			container ||
			source.some(
				(v) =>
					record(v) &&
					Object.entries(v).some(
						([key, a]) =>
							key !== "objects" &&
							Array.isArray(a) &&
							(Array.isArray(a[0]) || (/^frames$/i.test(key) && record(a[0]))),
					),
			)
		) {
			source.forEach((v, i) => {
				if (record(v)) children.push([String(v.name ?? v.id ?? i + 1), v]);
				else if (Array.isArray(v))
					children.push([String(i + 1), { frames: v }]);
			});
		}
	} else if (record(source) && (container || !containsSeries(parent))) {
		for (const [key, v] of Object.entries(source)) {
			if (
				record(v) &&
				(container || containsSeries(v)) &&
				!["metadata", "__shapes"].includes(key)
			)
				children.push([key, v]);
			else if (container && Array.isArray(v))
				children.push([key, { frames: v }]);
		}
	}
	if (!children.length) return [{ fields: normalizeFields(raw) }];
	const shared = Object.fromEntries(
		Object.entries(parent).filter(
			([, value]) => value !== container && !record(value),
		),
	);
	const seen = new Set<string>();
	return children.map(([key, child], i) => {
		const name = key.trim() || String(i + 1);
		let label = name;
		for (let suffix = 2; seen.has(label); suffix++)
			label = `${name} (${suffix})`;
		seen.add(label);
		const fields = { ...shared, ...child };
		try {
			return {
				label: children.length > 1 ? label : undefined,
				fields: normalizeFields(fields),
			};
		} catch (error) {
			return { label, fields, error: String(error) };
		}
	});
}

export function normalizeFields(raw: unknown): Fields {
	if (!raw || typeof raw !== "object")
		throw Error("Expected a motion object or numeric frame array");
	let d: Fields = Array.isArray(raw) ? { frames: raw } : { ...(raw as Fields) };
	if (!containsSeries(d)) {
		const nested = Object.values(d).filter(
			(v) => record(v) && containsSeries(v),
		);
		if (nested.length > 1)
			throw Error("Multiple motions require motionEntries");
		if (nested.length === 1) d = { ...d, ...(nested[0] as Fields) };
	}

	// Normalize DeepMimic / AMP capitalized "Frames" key.
	if (Array.isArray(d.Frames) && !d.frames) {
		d.frames = d.Frames;
		delete d.Frames;
	}
	// Detect DeepMimic / AMP [dt, root..., joints...] frames array.
	if (
		Array.isArray(d.frames) &&
		d.frames.length > 1 &&
		isNumericRow(d.frames[0])
	) {
		const rows = d.frames as number[][];
		const looksLikeDt =
			("Loop" in d || "loop" in d) &&
			rows.every((r) => r[0] > 0 && r[0] <= 0.5);
		if (looksLikeDt && !d.time) {
			let acc = 0;
			d.time = rows.map((_, i) => {
				if (i) acc += rows[i - 1][0];
				return acc;
			});
			d.motion = rows.map((r) => r.slice(1));
			delete d.frames;
		}
	}

	if (Array.isArray(d.frames)) {
		const rows = d.frames;
		delete d.frames;
		if (Array.isArray(rows[0])) d.motion = rows;
		else
			for (const key of Object.keys((rows[0] as Fields) || {})) {
				const first = rows[0] as Fields;
				if (
					key === "joints" &&
					first.joints &&
					typeof first.joints === "object" &&
					!Array.isArray(first.joints)
				) {
					const names = Object.keys(first.joints as Fields);
					d.joint_names = names;
					d.joint_pos = rows.map((r) =>
						names.map((k) => Number(((r as Fields).joints as Fields)[k])),
					);
				} else d[key] = rows.map((r) => (r as Fields)[key]);
			}
	}

	if (Array.isArray(d.objects))
		for (const [i, o] of d.objects.entries()) {
			if (!o || typeof o !== "object") continue;
			const obj = o as Fields;
			d[`object${i}_pos`] = obj.positions || obj.position || obj.pos;
			d[`object${i}_quat`] = obj.rotations || obj.quaternions || obj.quat;
		}

	unpackPose7(d);
	return d;
}

export function csvData(text: string): Fields {
	const lines = text.trim().split(/\r?\n/);
	const split = (line: string) =>
		line.split(",").map((s) => s.trim().replace(/^"|"$/g, ""));
	const first = split(lines[0]);
	const named = first.some((s) => Number.isNaN(Number(s)));
	if (named) lines.shift();
	const rows = lines.map((l, i) => {
		const a = split(l);
		if (
			a.length !== first.length ||
			a.some((x) => !x || !Number.isFinite(Number(x)))
		)
			throw Error(`Invalid CSV row ${i + 1 + Number(named)}`);
		return a.map(Number);
	});
	if (!named) return { motion: rows };
	if (new Set(first).size !== first.length)
		throw Error("Duplicate CSV columns");
	const data: Fields = {};
	const taken = new Set<number>();
	function extract(key: string, labels: string[]) {
		const ids = labels.map((x) => first.indexOf(x));
		if (ids.includes(-1)) return;
		data[key] = rows.map((row) => ids.map((i) => row[i]));
		for (const i of ids) taken.add(i);
	}
	for (const t of ["time", "timestamp", "time_s"]) extract("time", [t]);
	for (const key of ["fps", "FPS", "frame_rate", "dt", "frame_time"]) {
		const i = first.indexOf(key);
		if (i >= 0 && rows.length && rows.every((row) => row[i] === rows[0][i])) {
			data[key] = rows[0][i];
			taken.add(i);
		}
	}
	extract("root_pos", rootKeys);
	extract("root_quat", rotKeys);
	extract("root_pos", ["pos_x", "pos_y", "pos_z"]);
	extract("root_quat", ["qx", "qy", "qz", "qw"]);
	for (const k of first)
		if (k.startsWith("object") && k.endsWith("_x")) {
			const id = k.slice(0, -2);
			extract(
				`${id}_pos`,
				["x", "y", "z"].map((a) => `${id}_${a}`),
			);
			extract(
				`${id}_quat`,
				["qx", "qy", "qz", "qw"].map((a) => `${id}_${a}`),
			);
		}
	const ids = first.map((_, i) => i).filter((i) => !taken.has(i));
	if (ids.length) {
		data.joint_names = ids.map((i) => first[i]);
		data.joint_pos = rows.map((r) => ids.map((i) => r[i]));
	}
	return data;
}

export function jsonData(raw: unknown): Fields {
	if (!raw || typeof raw !== "object")
		throw Error("Expected a JSON object or frames");
	const d: Fields = Array.isArray(raw)
		? { frames: raw }
		: { ...(raw as Fields) };
	return normalizeFields(d);
}

export async function decode(file: File): Promise<MotionEntry[]> {
	if (file.size > 128000000) throw Error("Motion file exceeds 128 MB");
	if (/\.csv$/i.test(file.name))
		return [{ fields: csvData(await file.text()) }];
	if (/\.json$/i.test(file.name))
		return motionEntries(JSON.parse(await file.text()));
	const bytes = new Uint8Array(await file.arrayBuffer());
	if (/\.pkl$/i.test(file.name)) return motionEntries(unpickle(bytes));
	if (/\.(pt|pth)$/i.test(file.name))
		return motionEntries(decodeTorchZip(bytes));
	return [{ fields: normalizeFields(numpy(bytes, /\.npz$/i.test(file.name))) }];
}
