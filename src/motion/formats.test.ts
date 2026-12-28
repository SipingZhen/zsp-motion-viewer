import { expect, it } from "vitest";
import { zipSync } from "fflate";
import { convert, inspect, mapping } from "../motion";
import { jsonData, normalizeFields } from "./adapters";
import { decodeTypedArray, encodeNpy, numpy } from "./numpy";
import { decodeTorchZip, unpickle } from "./pickle";
import type { Robot } from "../robot";

const bot = {
	rest: [0, 0, 0.8, 0, 0, 0, 1, 0, 0],
	joints: [
		{ joint: "a", index: 7, type: "revolute" },
		{ joint: "b", index: 8, type: "revolute" },
	],
} as unknown as Robot;

function read(d: Record<string, unknown>) {
	const norm = normalizeFields(d);
	const o = inspect(norm, bot);
	return convert("test", norm, bot, o, mapping(norm, bot, o).map);
}

it("auto-detects OmniRetarget quat-first qpos with trailing 7D interaction object", () => {
	// 2-DoF robot: [qw, qx, qy, qz, x, y, z, j0, j1, obj_qw, obj_qx, obj_qy, obj_qz, obj_x, obj_y, obj_z] = 16D
	const c = read({
		fps: 30,
		qpos: [
			[1, 0, 0, 0, 1.5, 2.0, 0.8, 0.25, -0.5, 1, 0, 0, 0, 3.0, 4.0, 0.5],
			[0, 0, 0, 1, 1.6, 2.1, 0.85, 0.35, -0.4, 1, 0, 0, 0, 3.1, 4.0, 0.6],
		],
	});
	expect(c.fps).toBe(30);
	expect(c.tracks).toEqual([{ name: "Object 1", index: 9 }]);
	// Frame 0: root pos [1.5, 2.0, 0.8], root quat xyzw [0, 0, 0, 1], joints [0.25, -0.5], obj pos [3, 4, 0.5]
	expect(c.rows[0].slice(0, 3)).toEqual([1.5, 2.0, 0.8]);
	expect(c.rows[0].slice(3, 7)).toEqual([0, 0, 0, 1]);
	expect(c.rows[0].slice(7, 9)).toEqual([0.25, -0.5]);
	expect(c.rows[0].slice(9, 12)).toEqual([3.0, 4.0, 0.5]);
	// Frame 1: wxyz [0, 0, 0, 1] -> xyzw [0, 0, 1, 0] (180° Z rotation)
	expect(c.rows[1].slice(3, 7)).toEqual([0, 0, 1, 0]);
	expect(c.rows[1].slice(9, 12)).toEqual([3.1, 4.0, 0.6]);
});

it("reads Isaac AMP root_rot as wxyz when xyzw would roll the body over", () => {
	const yaw = Math.PI / 3;
	const half = yaw / 2;
	const wxyz = [Math.cos(half), 0.02, -0.01, Math.sin(half)];
	const c = read({
		fps: 30,
		root_pos: [
			[0, 0, 0.9],
			[0.1, 0, 0.9],
		],
		root_rot: [wxyz, wxyz],
		dof_pos: [
			[0.1, -0.2],
			[0.1, -0.2],
		],
	});
	const got = c.rows[0].slice(3, 7);
	[wxyz[1], wxyz[2], wxyz[3], wxyz[0]].forEach((v, i) => {
		expect(got[i]).toBeCloseTo(v, 2);
	});
	// An explicit xyzw label still wins, and a real xyzw yaw stays xyzw.
	const labeled = read({
		fps: 30,
		quat_order: "xyzw",
		root_pos: [[0, 0, 0.9]],
		root_rot: [[0, 0, Math.sin(half), Math.cos(half)]],
		dof_pos: [[0, 0]],
	});
	expect(labeled.rows[0].slice(3, 7)[2]).toBeCloseTo(Math.sin(half), 5);
	const gmr = read({
		fps: 30,
		root_pos: [[0, 0, 0.9]],
		root_rot: [[0, 0, Math.sin(half), Math.cos(half)]],
		dof_pos: [[0, 0]],
	});
	expect(gmr.rows[0][6]).toBeCloseTo(Math.cos(half), 5);
});

it("supports axis-angle (rotvec) root rotations and contact tracks", () => {
	const halfPi = Math.PI / 2;
	const c = read({
		fps: 50,
		root_pos: [
			[0, 0, 0.8],
			[1, 0, 0.8],
		],
		root_rot_aa: [
			[0, 0, 0],
			[0, 0, halfPi],
		],
		dof_pos: [
			[0.1, 0.2],
			[0.3, 0.4],
		],
		foot_contact: [
			[1, 0],
			[0, 1],
		],
	});
	expect(c.rows[0].slice(3, 7)).toEqual([0, 0, 0, 1]);
	expect(c.rows[1][5]).toBeCloseTo(Math.SQRT1_2, 5);
	expect(c.rows[1][6]).toBeCloseTo(Math.SQRT1_2, 5);
	expect(c.contacts).toEqual({
		names: ["Left foot", "Right foot"],
		values: [
			[1, 0],
			[0, 1],
		],
	});
});

it("unwraps nested PHC-style dicts, 7D object_pose, and DeepMimic dt frames", () => {
	// Nested PHC dict + packed 7D object_pose (pos-first)
	const phc = read({
		clip_01: {
			fps: 30,
			root_trans_offset: [
				[0, 0, 1],
				[0.5, 0, 1],
			],
			root_rot: [
				[0, 0, 0, 1],
				[0, 0, 0, 1],
			],
			dof: [
				[0.1, 0.2],
				[0.2, 0.3],
			],
			object_pose: [
				[2, 3, 0.4, 0, 0, 0, 1],
				[2.5, 3, 0.4, 0, 0, 0, 1],
			],
		},
	});
	expect(phc.tracks.length).toBe(1);
	expect(phc.rows[1].slice(9, 12)).toEqual([2.5, 3, 0.4]);

	// DeepMimic / AMP JSON with leading dt column
	const amp = read(
		jsonData({
			Loop: "wrap",
			Frames: [
				[0.05, 0, 0, 0.8, 0, 0, 0, 1, 0.5, -0.5],
				[0.05, 0.2, 0, 0.8, 0, 0, 0, 1, 0.6, -0.4],
			],
		}),
	);
	expect(amp.times).toEqual([0, 0.05]);
	expect(amp.rows[1][0]).toBeCloseTo(0.2);
	expect(amp.rows[1].slice(7, 9)).toEqual([0.6, -0.4]);
});

it("decodes float16/bool typed arrays and tolerates unsupported auxiliary npz entries", () => {
	// float16: 0x3c00 = 1.0, 0xc000 = -2.0
	const f16 = new Uint8Array([0x00, 0x3c, 0x00, 0xc0]);
	expect(decodeTypedArray(f16, "<f2", [2], false)).toEqual([1, -2]);
	expect(decodeTypedArray(new Uint8Array([1, 0, 1]), "|b1", [3], false)).toEqual([
		1, 0, 1,
	]);

	const badNpy = new Uint8Array([1, 2, 3, 4]);
	const npzBytes = zipSync({
		"joint_pos.npy": encodeNpy([
			[0.1, 0.2],
			[0.3, 0.4],
		]),
		"meta_broken.npy": badNpy,
	});
	const fields = numpy(npzBytes, true);
	expect(fields.joint_pos).toEqual([
		[0.1, 0.2],
		[0.3, 0.4],
	]);
	expect(fields.meta_broken).toBeUndefined();
});

it("unpickles protocol-4 Python dicts with NumPy ndarrays and PyTorch zip tensors", () => {
	// Build a minimal protocol-4 pickle: {"fps": 50, "dof_pos": [[0.25, 0.5]]}
	const enc = new TextEncoder();
	const bytes: number[] = [];
	const push = (...a: number[]) => bytes.push(...a);
	const pushStr = (s: string) => {
		const b = enc.encode(s);
		push(0x8c, b.length, ...b); // SHORT_BINUNICODE
	};
	push(0x80, 0x04); // PROTO 4
	push(0x7d, 0x28); // EMPTY_DICT, MARK
	pushStr("fps");
	push(0x4b, 50); // BININT1 50
	pushStr("dof_pos");
	// Reconstruct 1x2 float32 ndarray via numpy.core.multiarray._reconstruct
	pushStr("numpy.core.multiarray");
	pushStr("_reconstruct");
	push(0x93); // STACK_GLOBAL
	push(0x29, 0x52); // EMPTY_TUPLE, REDUCE -> NdArrayShell
	// State tuple: (1, (1, 2), dtype('<f4'), False, rawbytes)
	push(0x28); // MARK
	push(0x4b, 1); // version 1
	push(0x4b, 1, 0x4b, 2, 0x86); // shape (1, 2)
	pushStr("numpy");
	pushStr("dtype");
	push(0x93); // STACK_GLOBAL
	pushStr("f4");
	push(0x85, 0x52); // TUPLE1, REDUCE -> dtype('<f4')
	push(0x89); // NEWFALSE (fortran=False)
	const f32 = new Uint8Array(new Float32Array([0.25, 0.5]).buffer);
	push(0x43, f32.length, ...f32); // SHORT_BINBYTES
	push(0x74, 0x62); // TUPLE, BUILD
	push(0x75, 0x2e); // SETITEMS, STOP

	const obj = unpickle(new Uint8Array(bytes)) as Record<string, unknown>;
	expect(obj.fps).toBe(50);
	expect(obj.dof_pos).toEqual([[0.25, 0.5]]);

	// Also test PyTorch .pt zip decoding (data.pkl referencing storage "0")
	const ptPkl: number[] = [];
	const p = (...a: number[]) => ptPkl.push(...a);
	const ps = (s: string) => {
		const b = enc.encode(s);
		p(0x8c, b.length, ...b);
	};
	p(0x80, 0x04, 0x7d, 0x28); // PROTO 4, EMPTY_DICT, MARK
	ps("dof_pos");
	ps("torch._utils");
	ps("_rebuild_tensor_v2");
	p(0x93); // STACK_GLOBAL
	// args: (storage, offset=0, size=(1,2), stride=(2,1))
	p(0x28); // MARK
	p(0x28); // MARK for persistent id tuple
	ps("storage");
	ps("torch");
	ps("FloatStorage");
	p(0x93);
	ps("0");
	ps("cpu");
	p(0x4b, 2);
	p(0x74, 0x51); // TUPLE, BINPERSID -> StorageRef
	p(0x4b, 0); // offset 0
	p(0x4b, 1, 0x4b, 2, 0x86); // size (1, 2)
	p(0x74, 0x52); // TUPLE, REDUCE
	p(0x75, 0x2e); // SETITEMS, STOP

	const ptBytes = zipSync({
		"archive/data.pkl": new Uint8Array(ptPkl),
		"archive/data/0": new Uint8Array(new Float32Array([1.25, -0.75]).buffer),
	});
	const ptObj = decodeTorchZip(ptBytes) as Record<string, unknown>;
	expect(ptObj.dof_pos).toEqual([[1.25, -0.75]]);
});
