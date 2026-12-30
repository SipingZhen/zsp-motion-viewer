import { isMotionSeries } from "./fields";
import { unzipSync, zipSync, strToU8 } from "fflate";
import { unpickle } from "./pickle";

export const maxMotionBytes = 128_000_000;
const maxFrames = 250_000;

function float16(bits: number) {
	const sign = bits & 0x8000 ? -1 : 1;
	const exp = (bits >> 10) & 0x1f;
	const frac = bits & 0x03ff;
	if (exp === 0) return sign * 2 ** -14 * (frac / 1024);
	if (exp === 31) return frac ? Number.NaN : sign * Infinity;
	return sign * 2 ** (exp - 15) * (1 + frac / 1024);
}

const bf16Buf = new ArrayBuffer(4);
const bf16U32 = new Uint32Array(bf16Buf);
const bf16F32 = new Float32Array(bf16Buf);

function bfloat16(bits: number) {
	bf16U32[0] = bits << 16;
	return bf16F32[0];
}

function readScalar(
	bytes: Uint8Array,
	view: DataView,
	index: number,
	dtype: string,
) {
	const isBf16 = /^[<>|=]?bf2$/.test(dtype);
	const little = dtype[0] !== ">";
	const kind = isBf16 ? "bf" : dtype[1];
	const length = isBf16 ? 2 : Number(dtype.slice(2));
	const width = length * (kind === "U" ? 4 : 1);
	const p = index * width;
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
	if (isBf16) return bfloat16(view.getUint16(p, little));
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

export function dtypeByteWidth(dtype: string) {
	if (/^[<>|=]?bf2$/.test(dtype)) return 2;
	if (!/^[<>|=]([fiubSU])\d+$/.test(dtype)) return 0;
	const kind = dtype[1];
	const length = Number(dtype.slice(2));
	return length * (kind === "U" ? 4 : 1);
}

export function decodeTypedArray(
	bytes: Uint8Array,
	dtype: string,
	shape: number[],
	fortran: boolean,
): unknown {
	const isBf16 = /^[<>|=]?bf2$/.test(dtype);
	const kind = isBf16 ? "bf" : dtype[1];
	const width = dtypeByteWidth(dtype);
	const count = shape.reduce((a, b) => a * b, 1);
	if (
		!width ||
		width * count > bytes.byteLength ||
		// A 250k-frame G1 export has 9M doubles. Bound floating point
		// matrices by their decoded size, keeping the other array limits.
		count >
			((kind === "f" || isBf16) && shape.length === 2
				? maxMotionBytes / 8
				: 8_000_000) ||
		shape.some((x) => x < 0 || !Number.isInteger(x)) ||
		shape.length > 8 ||
		(shape[0] ?? 0) > maxFrames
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
		return readScalar(bytes, view, i, dtype);
	}
	if (!shape.length) return get(0);
	if (shape.length === 1)
		return Array.from({ length: count }, (_, i) => get(i));
	const cols = count / shape[0];
	return Array.from({ length: shape[0] }, (_, i) =>
		Array.from({ length: cols }, (_, j) => get(i * cols + j)),
	);
}

export function decodeStridedTypedArray(
	bytes: Uint8Array,
	dtype: string,
	shape: number[],
	stride: number[],
	storageOffset: number,
): unknown {
	const isBf16 = /^[<>|=]?bf2$/.test(dtype);
	const kind = isBf16 ? "bf" : dtype[1];
	const width = dtypeByteWidth(dtype);
	const count = shape.reduce((a, b) => a * b, 1);
	if (
		!width ||
		shape.length !== stride.length ||
		!Number.isInteger(storageOffset) ||
		storageOffset < 0 ||
		shape.some((x) => x < 0 || !Number.isInteger(x)) ||
		stride.some((s) => s < 0 || !Number.isInteger(s)) ||
		shape.length > 8 ||
		(shape[0] ?? 0) > maxFrames ||
		count >
			((kind === "f" || isBf16) && shape.length === 2
				? maxMotionBytes / 8
				: 8_000_000)
	)
		throw Error(`Unsupported NumPy array ${dtype}`);
	if (count === 0) return [];
	let maxIndex = storageOffset;
	for (let d = 0; d < shape.length; d++) maxIndex += (shape[d] - 1) * stride[d];
	if ((maxIndex + 1) * width > bytes.byteLength)
		throw Error(`Unsupported NumPy array ${dtype}`);
	const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
	if (!shape.length) return readScalar(bytes, view, storageOffset, dtype);
	if (shape.length === 1)
		return Array.from({ length: shape[0] }, (_, i) =>
			readScalar(bytes, view, storageOffset + i * stride[0], dtype),
		);
	const cols = count / shape[0];
	const innerShape = shape.slice(1);
	const innerStride = stride.slice(1);
	return Array.from({ length: shape[0] }, (_, i) => {
		const rowBase = storageOffset + i * stride[0];
		return Array.from({ length: cols }, (_, j) => {
			let rem = j;
			let offset = rowBase;
			for (let d = innerShape.length - 1; d >= 0; d--) {
				const dim = innerShape[d];
				offset += (rem % dim) * innerStride[d];
				rem = Math.floor(rem / dim);
			}
			return readScalar(bytes, view, offset, dtype);
		});
	});
}

export function npyWithShape(bytes: Uint8Array): {
	value: unknown;
	shape: number[];
} {
	const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
	if (
		bytes.byteLength < 10 ||
		bytes[0] !== 147 ||
		new TextDecoder().decode(bytes.subarray(1, 6)) !== "NUMPY"
	)
		throw Error("Invalid NPY header");
	const v = bytes[6];
	if (v < 1 || v > 3) throw Error("Invalid NPY header");
	const start = v === 1 ? 10 : 12;
	if (bytes.byteLength < start) throw Error("Invalid NPY header");
	const offset =
		start + (v === 1 ? view.getUint16(8, true) : view.getUint32(8, true));
	if (offset > bytes.byteLength) throw Error("Invalid NPY header");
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
			if (size > maxMotionBytes) throw Error("NPZ expands beyond 128 MB");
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
	// Empty name lists are 1D Unicode arrays. A zero-joint pose matrix
	// still has one empty row per frame and keeps its (frames, 0) shape.
	const str = rows.length === 0 || typeof rows[0] === "string",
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
	const size = offset + rows.length * width * (str ? 4 : 8);
	if (size > maxMotionBytes) throw Error("Motion file exceeds 128 MB");
	if (rows.length > maxFrames)
		throw Error("Select a numeric joint or root field (1–250,000 frames).");
	const b = new Uint8Array(size),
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
	let size = 0;
	const files: Record<string, Uint8Array> = {};
	for (const [key, rows] of Object.entries(fields)) {
		const data = encodeNpy(rows);
		size += data.byteLength;
		if (size > maxMotionBytes) throw Error("NPZ expands beyond 128 MB");
		files[`${key}.npy`] = data;
	}
	const bytes = zipSync(files);
	if (bytes.byteLength > maxMotionBytes)
		throw Error("Motion file exceeds 128 MB");
	return bytes;
}
