import { isMotionSeries } from "./fields";
import { unzipSync, zipSync, strToU8 } from "fflate";
import { unpickle } from "./pickle";

function float16(bits: number) {
	const sign = bits & 0x8000 ? -1 : 1;
	const exp = (bits >> 10) & 0x1f;
	const frac = bits & 0x03ff;
	if (exp === 0) return sign * 2 ** -14 * (frac / 1024);
	if (exp === 31) return frac ? Number.NaN : sign * Infinity;
	return sign * 2 ** (exp - 15) * (1 + frac / 1024);
}

export function decodeTypedArray(
	bytes: Uint8Array,
	dtype: string,
	shape: number[],
	fortran: boolean,
): unknown {
	const little = dtype[0] !== ">",
		kind = dtype[1],
		length = Number(dtype.slice(2));
	const width = length * (kind === "U" ? 4 : 1),
		count = shape.reduce((a, b) => a * b, 1);
	if (
		!/^[<>|=]([fiubSU])\d+$/.test(dtype) ||
		!width ||
		width * count > bytes.byteLength ||
		count > 8000000 ||
		shape.some((x) => x < 0 || !Number.isInteger(x)) ||
		shape.length > 8 ||
		(shape[0] ?? 0) > 250000
	)
		throw Error(`Unsupported NumPy array ${dtype}`);
	if (count === 0) return [];
	const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
	function get(i: number) {
		if (fortran && shape.length > 1) {
			let index = 0;
			for (let k = shape.length - 1; k >= 0; k--) {
				index = index * shape[k] + (i % shape[k]);
				i = Math.floor(i / shape[k]);
			}
			i = index;
		}
		const p = i * width;
		if (kind === "S")
			return new TextDecoder()
				.decode(bytes.subarray(p, p + width))
				.replaceAll("\0", "");
		if (kind === "U") {
			let s = "";
			for (let k = p; k < p + width; k += 4) {
				const cp = view.getUint32(k, little);
				if (cp) s += String.fromCodePoint(cp);
			}
			return s;
		}
		if (kind === "f" && width === 2) return float16(view.getUint16(p, little));
		if (kind === "f" && width === 4) return view.getFloat32(p, little);
		if (kind === "f" && width === 8) return view.getFloat64(p, little);
		if (kind === "b" && width === 1) return view.getUint8(p) ? 1 : 0;
		if (kind !== "f") {
			const signed = kind === "i";
			if (width === 1) return signed ? view.getInt8(p) : view.getUint8(p);
			if (width === 2)
				return signed ? view.getInt16(p, little) : view.getUint16(p, little);
			if (width === 4)
				return signed ? view.getInt32(p, little) : view.getUint32(p, little);
			if (width === 8)
				return Number(
					signed ? view.getBigInt64(p, little) : view.getBigUint64(p, little),
				);
		}
		throw Error(`Unsupported dtype ${dtype}`);
	}
	if (!shape.length) return get(0);
	if (shape.length === 1)
		return Array.from({ length: count }, (_, i) => get(i));
	const cols = count / shape[0];
	return Array.from({ length: shape[0] }, (_, i) =>
		Array.from({ length: cols }, (_, j) => get(i * cols + j)),
	);
}

export function npyWithShape(bytes: Uint8Array): {
	value: unknown;
	shape: number[];
} {
	const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
	if (
		bytes[0] !== 147 ||
		new TextDecoder().decode(bytes.subarray(1, 6)) !== "NUMPY"
	)
		throw Error("Invalid NPY header");
	const v = bytes[6],
		start = v === 1 ? 10 : 12;
	const offset =
		start + (v === 1 ? view.getUint16(8, true) : view.getUint32(8, true));
	const header = new TextDecoder().decode(bytes.subarray(start, offset));
	const shape =
		header
			.match(/'shape':\s*\(([^)]*)/)?.[1]
			.split(",")
			.filter((s) => s.trim())
			.map(Number) || [];
	const dtype = header.match(/'descr':\s*'([^']+)'/)?.[1] || "";
	if (/^[<>|=]?O$/.test(dtype)) {
		return { value: unpickle(bytes.subarray(offset)), shape };
	}
	const fortran = /fortran_order':\s*True/.test(header);
	const payload = bytes.subarray(offset);
	const length = Number(dtype.slice(2));
	const width = length * (dtype[1] === "U" ? 4 : 1);
	const count = shape.reduce((a, b) => a * b, 1);
	if (width * count !== payload.byteLength)
		throw Error(`Unsupported NumPy array ${dtype}`);
	return { value: decodeTypedArray(payload, dtype, shape, fortran), shape };
}

export function npy(bytes: Uint8Array) {
	return npyWithShape(bytes).value;
}

export function numpy(
	bytes: Uint8Array,
	zip: boolean,
): Record<string, unknown> {
	if (!zip) {
		const { value, shape } = npyWithShape(bytes);
		return { motion: value, __shapes: { motion: shape } };
	}
	let size = 0;
	const data = unzipSync(bytes, {
		filter: (f) => {
			size += f.originalSize;
			if (size > 128000000) throw Error("NPZ expands beyond 128 MB");
			return f.name.endsWith(".npy");
		},
	});
	const fields: Record<string, unknown> = Object.create(null);
	const shapes: Record<string, number[]> = Object.create(null);
	let decoded = 0;
	let firstError: unknown;
	for (const [k, b] of Object.entries(data)) {
		const key = k.slice(0, -4);
		try {
			const { value, shape } = npyWithShape(b);
			if (value === undefined) throw Error("Empty array");
			fields[key] = value;
			shapes[key] = shape;
			decoded++;
		} catch (e) {
			// Skip auxiliary unsupported metadata arrays when valid arrays exist.
			const error = Error(`${k} · ${String(e)}`);
			if (
				isMotionSeries(key) ||
				["joint_names", "dof_names", "jointNames"].includes(key)
			)
				throw error;
			firstError ??= error;
		}
	}
	if (!decoded && firstError) throw firstError;
	fields.__shapes = shapes;
	return fields;
}

export function encodeNpy(rows: number[][] | string[]) {
	const str = typeof rows[0] === "string",
		width = str
			? Math.max(1, ...(rows as string[]).map((s) => Array.from(s).length))
			: (rows[0] as number[]).length;
	const h =
		"{'descr': '" +
		(str ? `<U${width}` : "<f8") +
		"', 'fortran_order': False, 'shape': (" +
		rows.length +
		", " +
		(str ? "" : width) +
		"), }";
	const offset = Math.ceil((11 + h.length) / 64) * 64;
	const b = new Uint8Array(offset + rows.length * width * (str ? 4 : 8)),
		v = new DataView(b.buffer);
	b.set([147, 78, 85, 77, 80, 89, 1, 0]);
	v.setUint16(8, offset - 10, true);
	b.set(strToU8(`${h.padEnd(offset - 11)}\n`), 10);
	rows.forEach((row, i) => {
		if (typeof row === "string")
			Array.from(row).forEach((s, j) => {
				v.setUint32(offset + 4 * (i * width + j), s.codePointAt(0) || 0, true);
			});
		else
			row.forEach((x, j) => {
				v.setFloat64(offset + 8 * (i * width + j), x, true);
			});
	});
	return b;
}
export function archive(fields: Record<string, number[][] | string[]>) {
	return zipSync(
		Object.fromEntries(
			Object.entries(fields).map(([key, rows]) => [
				`${key}.npy`,
				encodeNpy(rows),
			]),
		),
	);
}
