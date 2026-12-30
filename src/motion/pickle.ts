import { Gunzip, Unzlib, unzipSync } from "fflate";
import {
	decodeStridedTypedArray,
	decodeTypedArray,
	dtypeByteWidth,
	maxMotionBytes,
} from "./numpy";

// Safe data-only Python Pickle (protocols 0-5), joblib & PyTorch .pt/.motion unpickler.
// Never executes arbitrary code; reconstructs plain Python containers,
// NumPy ndarrays/scalars, joblib NumpyArrayWrappers, and PyTorch tensor storages.

const MARK = Symbol("MARK");

type DictObj = Record<string, unknown>;
type GlobalRef = { __global: string };
type NdArrayShell = {
	__ndarray: true;
	shape?: number[];
	dtype?: string;
	data?: unknown;
};
type JoblibArrayShell = {
	__joblibArray: true;
};
type DtypeRef = { __dtype: string };
type StorageRef = {
	__storage: true;
	dtype: string;
	key: string;
	size: number;
};

function isGlobal(v: unknown): v is GlobalRef {
	return typeof v === "object" && v !== null && "__global" in v;
}
function isNdShell(v: unknown): v is NdArrayShell {
	return typeof v === "object" && v !== null && "__ndarray" in v;
}
function isJoblibArray(v: unknown): v is JoblibArrayShell {
	return typeof v === "object" && v !== null && "__joblibArray" in v;
}
function isDtype(v: unknown): v is DtypeRef {
	return typeof v === "object" && v !== null && "__dtype" in v;
}
function isStorage(v: unknown): v is StorageRef {
	return typeof v === "object" && v !== null && "__storage" in v;
}

function inflateBounded(
	bytes: Uint8Array,
	stream: Gunzip | Unzlib,
): Uint8Array {
	const chunks: Uint8Array[] = [];
	let total = 0;
	stream.ondata = (chunk) => {
		total += chunk.byteLength;
		if (total > maxMotionBytes) throw Error("Pickle expands beyond 128 MB");
		chunks.push(chunk);
	};
	stream.push(bytes, true);
	const out = new Uint8Array(total);
	let offset = 0;
	for (const chunk of chunks) {
		out.set(chunk, offset);
		offset += chunk.byteLength;
	}
	return out;
}

function maybeDecompressPickle(bytes: Uint8Array): Uint8Array {
	if (bytes.length >= 2 && bytes[0] === 0x1f && bytes[1] === 0x8b)
		return inflateBounded(bytes, new Gunzip());
	if (
		bytes.length >= 2 &&
		bytes[0] === 0x78 &&
		((bytes[0] << 8) | bytes[1]) % 31 === 0
	)
		return inflateBounded(bytes, new Unzlib());
	if (
		(bytes.length >= 3 &&
			bytes[0] === 0x42 &&
			bytes[1] === 0x5a &&
			bytes[2] === 0x68) ||
		(bytes.length >= 6 &&
			bytes[0] === 0xfd &&
			bytes[1] === 0x37 &&
			bytes[2] === 0x7a &&
			bytes[3] === 0x58 &&
			bytes[4] === 0x5a &&
			bytes[5] === 0x00)
	)
		throw Error("Compressed pickle (bz2/lzma) is not supported");
	return bytes;
}

function isContiguousStride(size: number[], stride: number[]) {
	if (size.length !== stride.length) return false;
	let expected = 1;
	for (let i = size.length - 1; i >= 0; i--) {
		if (size[i] > 1 && stride[i] !== expected) return false;
		expected *= size[i];
	}
	return true;
}

function normalizeNumpyDtype(spec: unknown): string {
	if (typeof spec !== "string") return "<f4";
	const s = spec.trim();
	if (/^[<>|=]?[fiubSU]\d+$/.test(s)) return /^[<>|=]/.test(s) ? s : `<${s}`;
	const map: Record<string, string> = {
		float16: "<f2",
		half: "<f2",
		float32: "<f4",
		float: "<f8",
		float64: "<f8",
		double: "<f8",
		int8: "|i1",
		uint8: "|u1",
		int16: "<i2",
		uint16: "<u2",
		int32: "<i4",
		uint32: "<u4",
		int64: "<i8",
		uint64: "<u8",
		bool: "|b1",
		"?": "|b1",
		f2: "<f2",
		f4: "<f4",
		f8: "<f8",
		i1: "|i1",
		u1: "|u1",
		i2: "<i2",
		u2: "<u2",
		i4: "<i4",
		u4: "<u4",
		i8: "<i8",
		u8: "<u8",
		b1: "|b1",
	};
	return map[s] ?? s;
}

function torchStorageDtype(typeName: string): string {
	const name = typeName.split(".").pop() || typeName;
	const map: Record<string, string> = {
		BFloat16Storage: "<bf2",
		HalfStorage: "<f2",
		FloatStorage: "<f4",
		DoubleStorage: "<f8",
		CharStorage: "|i1",
		ByteStorage: "|u1",
		BoolStorage: "|b1",
		ShortStorage: "<i2",
		IntStorage: "<i4",
		LongStorage: "<i8",
	};
	return map[name] ?? "<f4";
}

function readBigIntSigned(bytes: Uint8Array): number {
	if (!bytes.length) return 0;
	let val = 0n;
	for (let i = bytes.length - 1; i >= 0; i--) {
		val = (val << 8n) | BigInt(bytes[i]);
	}
	const bits = BigInt(bytes.length * 8);
	if (bytes[bytes.length - 1] & 0x80) val -= 1n << bits;
	return Number(val);
}

function bytesOf(v: unknown): Uint8Array | undefined {
	if (v instanceof Uint8Array) return v;
	if (typeof v === "string") {
		// Python 2 pickle / latin1-encoded binary buffer
		const out = new Uint8Array(v.length);
		for (let i = 0; i < v.length; i++) out[i] = v.charCodeAt(i) & 0xff;
		return out;
	}
	return undefined;
}

export function unpickle(
	rawBytes: Uint8Array,
	storages?: Map<string, Uint8Array>,
): unknown {
	const bytes = maybeDecompressPickle(rawBytes);
	return unpickleAt(bytes, 0, storages).value;
}

function decodePythonStringLiteral(raw: string): string {
	const quote = raw[0];
	const inner =
		raw.length >= 2 && (quote === "'" || quote === '"') && raw.at(-1) === quote
			? raw.slice(1, -1)
			: raw;
	return inner.replace(
		/\\(?:x([0-9a-fA-F]{2})|([0-7]{1,3})|([\\'"abfnrtv]))/g,
		(
			match,
			hex: string | undefined,
			oct: string | undefined,
			esc: string | undefined,
		) => {
			if (hex !== undefined) return String.fromCharCode(parseInt(hex, 16));
			if (oct !== undefined)
				return String.fromCharCode(parseInt(oct, 8) & 0xff);
			switch (esc) {
				case "\\":
					return "\\";
				case "'":
					return "'";
				case '"':
					return '"';
				case "a":
					return "\x07";
				case "b":
					return "\b";
				case "f":
					return "\f";
				case "n":
					return "\n";
				case "r":
					return "\r";
				case "t":
					return "\t";
				case "v":
					return "\v";
				default:
					return match;
			}
		},
	);
}

function unpickleAt(
	bytes: Uint8Array,
	startPos: number,
	storages?: Map<string, Uint8Array>,
): { value: unknown; nextPos: number } {
	const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
	const utf8 = new TextDecoder("utf-8");
	const latin1 = new TextDecoder("latin1");
	let pos = startPos;
	const stack: unknown[] = [];
	const memo = new Map<number, unknown>();
	const memoKeys = new Map<object, number[]>();

	const remember = (id: number, value: unknown) => {
		memo.set(id, value);
		if (value && typeof value === "object") {
			const keys = memoKeys.get(value);
			if (keys) keys.push(id);
			else memoKeys.set(value, [id]);
		}
	};
	const ensureAvailable = (n: number) => {
		if (!Number.isInteger(n) || n < 0 || pos + n > bytes.length)
			throw Error("Truncated or corrupt pickle stream");
	};
	const readU8 = () => {
		ensureAvailable(1);
		return bytes[pos++];
	};
	const readU16 = () => {
		ensureAvailable(2);
		const v = view.getUint16(pos, true);
		pos += 2;
		return v;
	};
	const readI32 = () => {
		ensureAvailable(4);
		const v = view.getInt32(pos, true);
		pos += 4;
		return v;
	};
	const readU32 = () => {
		ensureAvailable(4);
		const v = view.getUint32(pos, true);
		pos += 4;
		return v;
	};
	const readU64 = () => {
		ensureAvailable(8);
		const v = Number(view.getBigUint64(pos, true));
		pos += 8;
		return v;
	};
	const readF64BE = () => {
		ensureAvailable(8);
		const v = view.getFloat64(pos, false);
		pos += 8;
		return v;
	};
	const readLine = () => {
		const start = pos;
		while (pos < bytes.length && bytes[pos] !== 0x0a) pos++;
		const line = utf8.decode(bytes.subarray(start, pos)).replace(/\r$/, "");
		if (pos < bytes.length) pos++;
		return line;
	};
	const readBytes = (n: number) => {
		ensureAvailable(n);
		const slice = bytes.subarray(pos, pos + n);
		pos += n;
		return slice;
	};
	const popMark = () => {
		const idx = stack.lastIndexOf(MARK);
		if (idx < 0) throw Error("Corrupt pickle stream (missing MARK)");
		const items = stack.slice(idx + 1);
		stack.length = idx;
		return items;
	};

	function reduceCall(fn: unknown, argsRaw: unknown): unknown {
		const args = Array.isArray(argsRaw) ? argsRaw : [argsRaw];
		const ref = isGlobal(fn) ? fn.__global : "";

		if (
			ref.endsWith("._reconstruct") ||
			ref === "numpy.core.multiarray._reconstruct" ||
			ref === "numpy._core.multiarray._reconstruct"
		) {
			return { __ndarray: true } satisfies NdArrayShell;
		}
		if (
			ref === "joblib.numpy_pickle.NumpyArrayWrapper" ||
			ref === "joblib.numpy_pickle_compat.NDArrayWrapper"
		) {
			return { __joblibArray: true } satisfies JoblibArrayShell;
		}
		if (ref === "numpy.dtype") {
			return {
				__dtype: normalizeNumpyDtype(args[0]),
			} satisfies DtypeRef;
		}
		if (
			ref.endsWith(".scalar") &&
			(ref.includes("numpy.") || ref.includes("multiarray"))
		) {
			const dt = isDtype(args[0])
				? args[0].__dtype
				: normalizeNumpyDtype(args[0]);
			const raw = bytesOf(args[1]);
			if (raw) {
				try {
					return decodeTypedArray(raw, dt, [], false);
				} catch {
					return undefined;
				}
			}
			return undefined;
		}
		if (ref === "builtins.bytearray" || ref === "__builtin__.bytearray") {
			return bytesOf(args[0]) ?? new Uint8Array(0);
		}
		if (ref === "_codecs.encode") {
			return bytesOf(args[0]) ?? new Uint8Array(0);
		}
		if (ref === "collections.OrderedDict") {
			const obj: DictObj = {};
			if (Array.isArray(args[0])) {
				for (const pair of args[0]) {
					if (Array.isArray(pair) && pair.length === 2)
						obj[String(pair[0])] = pair[1];
				}
			}
			return obj;
		}
		if (ref === "builtins.set" || ref === "__builtin__.set") {
			return Array.isArray(args[0]) ? args[0] : [];
		}
		if (
			ref === "torch._utils._rebuild_tensor_v2" ||
			ref === "torch._utils._rebuild_tensor"
		) {
			const storage = args[0];
			const storageOffset = Number(args[1] ?? 0);
			const size = Array.isArray(args[2]) ? args[2].map(Number) : [];
			const stride = Array.isArray(args[3]) ? args[3].map(Number) : undefined;
			if (isStorage(storage) && storages) {
				const raw = storages.get(storage.key);
				if (raw) {
					const width = dtypeByteWidth(storage.dtype) || 4;
					if (
						stride &&
						stride.length === size.length &&
						!isContiguousStride(size, stride)
					) {
						try {
							return decodeStridedTypedArray(
								raw,
								storage.dtype,
								size,
								stride,
								storageOffset,
							);
						} catch {
							return undefined;
						}
					}
					const count = size.reduce((a, b) => a * b, 1);
					const byteStart = storageOffset * width;
					const byteEnd = byteStart + count * width;
					if (
						Number.isInteger(storageOffset) &&
						storageOffset >= 0 &&
						byteStart >= 0 &&
						byteEnd <= raw.byteLength
					) {
						try {
							return decodeTypedArray(
								raw.subarray(byteStart, byteEnd),
								storage.dtype,
								size,
								false,
							);
						} catch {
							return undefined;
						}
					}
				}
			}
			return undefined;
		}
		// Fallback for unknown class constructors (e.g. dataclass / SimpleNamespace / custom config)
		return {};
	}

	function applyBuild(obj: unknown, state: unknown): unknown {
		if (isDtype(obj)) {
			// dtype.__setstate__(version, byteorder, subok, ...)
			if (Array.isArray(state) && typeof state[1] === "string") {
				const bo = state[1];
				if ((bo === ">" || bo === "<") && obj.__dtype.length >= 2) {
					obj.__dtype = bo + obj.__dtype.slice(1);
				}
			}
			return obj;
		}
		if (
			isJoblibArray(obj) &&
			state &&
			typeof state === "object" &&
			!Array.isArray(state)
		) {
			const meta = state as DictObj;
			const shape = Array.isArray(meta.shape) ? meta.shape.map(Number) : [];
			const dt = isDtype(meta.dtype)
				? meta.dtype.__dtype
				: normalizeNumpyDtype(meta.dtype);
			const fortran = String(meta.order ?? "C").toUpperCase() === "F";
			if (/^[<>|=]?O$/.test(dt)) {
				const nested = unpickleAt(bytes, pos, storages);
				pos = nested.nextPos;
				return nested.value;
			}
			// Joblib >= 1.3 writes a 1-byte padding length followed by padding bytes
			// before the raw array payload when numpy_array_alignment_bytes is set.
			if (
				meta.numpy_array_alignment_bytes !== undefined &&
				meta.numpy_array_alignment_bytes !== null
			) {
				if (pos >= bytes.length)
					throw Error(`Truncated joblib array payload (${dt})`);
				const paddingLength = readU8();
				if (pos + paddingLength > bytes.length)
					throw Error(`Invalid joblib alignment padding (${dt})`);
				pos += paddingLength;
			}
			const width = dtypeByteWidth(dt);
			const count = shape.reduce((a, b) => a * b, 1);
			const byteCount = width * count;
			if (
				!width ||
				!Number.isInteger(byteCount) ||
				byteCount < 0 ||
				pos + byteCount > bytes.length
			)
				throw Error(`Invalid joblib array payload (${dt})`);
			const raw = readBytes(byteCount);
			return decodeTypedArray(raw, dt, shape, fortran);
		}
		if (isNdShell(obj) && Array.isArray(state)) {
			// ndarray.__setstate__(version, shape, dtype, isfortran, rawdata)
			const shape = Array.isArray(state[1]) ? state[1].map(Number) : [];
			const dt = isDtype(state[2])
				? state[2].__dtype
				: normalizeNumpyDtype(state[2]);
			const fortran = Boolean(state[3]);
			const rawData = state[4];
			if (Array.isArray(rawData)) {
				// Object array (e.g. array of strings)
				if (!shape.length) return rawData[0];
				if (shape.length === 1) return rawData;
				const cols = rawData.length / shape[0];
				return Array.from({ length: shape[0] }, (_, i) =>
					rawData.slice(i * cols, (i + 1) * cols),
				);
			}
			const raw = bytesOf(rawData);
			if (!raw) return undefined;
			try {
				return decodeTypedArray(raw, dt, shape, fortran);
			} catch {
				return undefined;
			}
		}
		if (obj && typeof obj === "object" && !Array.isArray(obj)) {
			const target = obj as DictObj;
			if (state && typeof state === "object" && !Array.isArray(state)) {
				Object.assign(target, state);
			} else if (Array.isArray(state) && state.length === 2) {
				if (state[0] && typeof state[0] === "object")
					Object.assign(target, state[0]);
				if (state[1] && typeof state[1] === "object")
					Object.assign(target, state[1]);
			}
		}
		return obj;
	}

	while (pos < bytes.length) {
		const op = readU8();
		switch (op) {
			case 0x80: // PROTO
				readU8();
				break;
			case 0x95: // FRAME (8-byte length)
				readU64();
				break;
			case 0x2e: // STOP '.'
				return { value: stack.pop(), nextPos: pos };
			case 0x28: // MARK '('
				stack.push(MARK);
				break;
			case 0x30: // POP '0'
				stack.pop();
				break;
			case 0x31: // POP_MARK '1'
				popMark();
				break;
			case 0x32: // DUP '2'
				stack.push(stack[stack.length - 1]);
				break;
			case 0x4e: // NONE 'N'
				stack.push(null);
				break;
			case 0x88: // NEWTRUE
				stack.push(true);
				break;
			case 0x89: // NEWFALSE
				stack.push(false);
				break;
			case 0x49: {
				// INT 'I'
				const line = readLine();
				if (line === "01") stack.push(true);
				else if (line === "00") stack.push(false);
				else stack.push(Number(line));
				break;
			}
			case 0x4a: // BININT 'J'
				stack.push(readI32());
				break;
			case 0x4b: // BININT1 'K'
				stack.push(readU8());
				break;
			case 0x4d: // BININT2 'M'
				stack.push(readU16());
				break;
			case 0x4c: {
				// LONG 'L'
				const line = readLine().replace(/L$/, "");
				stack.push(Number(line));
				break;
			}
			case 0x8a: // LONG1
				stack.push(readBigIntSigned(readBytes(readU8())));
				break;
			case 0x8b: // LONG4
				stack.push(readBigIntSigned(readBytes(readI32())));
				break;
			case 0x46: // FLOAT 'F'
				stack.push(Number(readLine()));
				break;
			case 0x47: // BINFLOAT 'G'
				stack.push(readF64BE());
				break;
			case 0x53: {
				// STRING 'S'
				stack.push(decodePythonStringLiteral(readLine().trim()));
				break;
			}
			case 0x54: // BINSTRING 'T'
				stack.push(latin1.decode(readBytes(readI32())));
				break;
			case 0x55: // SHORT_BINSTRING 'U'
				stack.push(latin1.decode(readBytes(readU8())));
				break;
			case 0x56: // UNICODE 'V'
				stack.push(readLine());
				break;
			case 0x58: // BINUNICODE 'X'
				stack.push(utf8.decode(readBytes(readU32())));
				break;
			case 0x8c: // SHORT_BINUNICODE
				stack.push(utf8.decode(readBytes(readU8())));
				break;
			case 0x8d: // BINUNICODE8
				stack.push(utf8.decode(readBytes(readU64())));
				break;
			case 0x42: // BINBYTES 'B'
				stack.push(readBytes(readU32()));
				break;
			case 0x43: // SHORT_BINBYTES 'C'
				stack.push(readBytes(readU8()));
				break;
			case 0x8e: // BINBYTES8
				stack.push(readBytes(readU64()));
				break;
			case 0x96: // BYTEARRAY8
				stack.push(readBytes(readU64()));
				break;
			case 0x5d: // EMPTY_LIST ']'
				stack.push([]);
				break;
			case 0x6c: // LIST 'l'
				stack.push(popMark());
				break;
			case 0x61: {
				// APPEND 'a'
				const val = stack.pop();
				const list = stack[stack.length - 1];
				if (Array.isArray(list)) list.push(val);
				break;
			}
			case 0x65: {
				// APPENDS 'e'
				const items = popMark();
				const list = stack[stack.length - 1];
				if (Array.isArray(list)) list.push(...items);
				break;
			}
			case 0x29: // EMPTY_TUPLE ')'
				stack.push([]);
				break;
			case 0x74: // TUPLE 't'
				stack.push(popMark());
				break;
			case 0x85: // TUPLE1
				stack.push([stack.pop()]);
				break;
			case 0x86: {
				// TUPLE2
				const b = stack.pop();
				const a = stack.pop();
				stack.push([a, b]);
				break;
			}
			case 0x87: {
				// TUPLE3
				const c = stack.pop();
				const b = stack.pop();
				const a = stack.pop();
				stack.push([a, b, c]);
				break;
			}
			case 0x7d: // EMPTY_DICT '}'
				stack.push({});
				break;
			case 0x64: {
				// DICT 'd'
				const items = popMark();
				const dict: DictObj = {};
				for (let i = 0; i + 1 < items.length; i += 2) {
					dict[String(items[i])] = items[i + 1];
				}
				stack.push(dict);
				break;
			}
			case 0x73: {
				// SETITEM 's'
				const val = stack.pop();
				const key = stack.pop();
				const dict = stack[stack.length - 1];
				if (dict && typeof dict === "object")
					(dict as DictObj)[String(key)] = val;
				break;
			}
			case 0x75: {
				// SETITEMS 'u'
				const items = popMark();
				const dict = stack[stack.length - 1];
				if (dict && typeof dict === "object") {
					for (let i = 0; i + 1 < items.length; i += 2) {
						(dict as DictObj)[String(items[i])] = items[i + 1];
					}
				}
				break;
			}
			case 0x8f: // EMPTY_SET
				stack.push([]);
				break;
			case 0x90: {
				// ADDITEMS
				const items = popMark();
				const setArr = stack[stack.length - 1];
				if (Array.isArray(setArr)) setArr.push(...items);
				break;
			}
			case 0x91: // FROZENSET
				stack.push(popMark());
				break;
			case 0x70: // PUT 'p'
				remember(Number(readLine()), stack[stack.length - 1]);
				break;
			case 0x71: // BINPUT 'q'
				remember(readU8(), stack[stack.length - 1]);
				break;
			case 0x72: // LONG_BINPUT 'r'
				remember(readU32(), stack[stack.length - 1]);
				break;
			case 0x94: // MEMOIZE
				remember(memo.size, stack[stack.length - 1]);
				break;
			case 0x67: // GET 'g'
				stack.push(memo.get(Number(readLine())));
				break;
			case 0x68: // BINGET 'h'
				stack.push(memo.get(readU8()));
				break;
			case 0x6a: // LONG_BINGET 'j'
				stack.push(memo.get(readU32()));
				break;
			case 0x63: {
				// GLOBAL 'c'
				const mod = readLine();
				const name = readLine();
				stack.push({ __global: `${mod}.${name}` } satisfies GlobalRef);
				break;
			}
			case 0x93: {
				// STACK_GLOBAL
				const name = String(stack.pop() ?? "");
				const mod = String(stack.pop() ?? "");
				stack.push({ __global: `${mod}.${name}` } satisfies GlobalRef);
				break;
			}
			case 0x52: {
				// REDUCE 'R'
				const args = stack.pop();
				const fn = stack.pop();
				stack.push(reduceCall(fn, args));
				break;
			}
			case 0x81: {
				// NEWOBJ
				const args = stack.pop();
				const cls = stack.pop();
				stack.push(reduceCall(cls, args));
				break;
			}
			case 0x92: {
				// NEWOBJ_EX
				stack.pop(); // kwargs
				const args = stack.pop();
				const cls = stack.pop();
				stack.push(reduceCall(cls, args));
				break;
			}
			case 0x6f: {
				// OBJ 'o'
				const items = popMark();
				stack.push(reduceCall(items[0], items.slice(1)));
				break;
			}
			case 0x69: {
				// INST 'i'
				const mod = readLine();
				const name = readLine();
				const args = popMark();
				stack.push(reduceCall({ __global: `${mod}.${name}` }, args));
				break;
			}
			case 0x62: {
				// BUILD 'b'
				const state = stack.pop();
				const obj = stack.pop();
				const built = applyBuild(obj, state);
				if (built !== obj && obj && typeof obj === "object") {
					const keys = memoKeys.get(obj);
					if (keys) {
						for (const id of keys) memo.set(id, built);
						memoKeys.delete(obj);
						if (built && typeof built === "object") memoKeys.set(built, keys);
					}
				}
				stack.push(built);
				break;
			}
			case 0x51: {
				// BINPERSID 'Q' (used by PyTorch .pt zip archives for tensor storage refs)
				const pid = stack.pop();
				if (Array.isArray(pid) && pid[0] === "storage") {
					const stType = isGlobal(pid[1]) ? pid[1].__global : String(pid[1]);
					stack.push({
						__storage: true,
						dtype: torchStorageDtype(stType),
						key: String(pid[2]),
						size: Number(pid[4] ?? 0),
					} satisfies StorageRef);
				} else {
					stack.push(null);
				}
				break;
			}
			case 0x50: // PERSID 'P'
				readLine();
				stack.push(null);
				break;
			default:
				throw Error(`Unsupported pickle opcode 0x${op.toString(16)}`);
		}
	}
	throw Error("Truncated pickle stream (missing STOP)");
}

export function decodeTorchZip(bytes: Uint8Array): unknown {
	// PyTorch .pt/.pth/.motion zip files start with PK\x03\x04
	if (
		bytes.length < 4 ||
		bytes[0] !== 0x50 ||
		bytes[1] !== 0x4b ||
		bytes[2] !== 0x03 ||
		bytes[3] !== 0x04
	) {
		return unpickle(bytes);
	}
	let total = 0;
	const entries = unzipSync(bytes, {
		filter: (f) => {
			total += f.originalSize;
			if (total > 128000000) throw Error("PyTorch archive exceeds 128 MB");
			return true;
		},
	});
	const pklEntry = Object.keys(entries).find((k) => /(^|\/)data\.pkl$/.test(k));
	if (!pklEntry) throw Error("No data.pkl found inside PyTorch archive");
	const storages = new Map<string, Uint8Array>();
	for (const [k, v] of Object.entries(entries)) {
		const m = k.match(/(?:^|\/)data\/([^/]+)$/);
		if (m) storages.set(m[1], v);
	}
	return unpickle(entries[pklEntry], storages);
}
