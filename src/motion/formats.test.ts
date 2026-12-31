import { gzipSync, zipSync, zlibSync } from "fflate";
import { Vector3 } from "three";
import { expect, it } from "vitest";
import { buildSmplHuman, convertSmplMotion, isSmplHumanData } from "../human";
import type { Robot } from "../robot";
import {
	csvData,
	decode,
	jsonData,
	motionEntries,
	normalizeFields,
} from "./adapters";
import { convert, inspect, mapping } from "./index";
import { archive, decodeTypedArray, encodeNpy, numpy } from "./numpy";
import { decodeTorchZip, unpickle } from "./pickle";
import { prepare } from "./settings";

const bot = {
	rest: [0, 0, 0.8, 0, 0, 0, 1, 0, 0],
	joints: [
		{ joint: "a", index: 7, type: "revolute", axis: new Vector3(0, 1, 0) },
		{ joint: "b", index: 8, type: "revolute", axis: new Vector3(1, 0, 0) },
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
	expect(
		decodeTypedArray(new Uint8Array([1, 0, 1]), "|b1", [3], false),
	).toEqual([1, 0, 1]);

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

it("auto-detects MimicKit 6+D packed frames [pos(3), exp_map(3), dof(D)]", () => {
	const halfPi = Math.PI / 2;
	const c = read({
		fps: 30,
		loop_mode: 0,
		frames: [
			[0.1, 0.2, 0.9, 0, 0, 0, 0.4, -0.3],
			[0.3, 0.2, 0.95, 0, 0, halfPi, 0.6, -0.1],
		],
	});
	expect(c.fps).toBe(30);
	expect(c.rows[0].slice(0, 3)).toEqual([0.1, 0.2, 0.9]);
	expect(c.rows[0].slice(3, 7)).toEqual([0, 0, 0, 1]);
	expect(c.rows[0].slice(7, 9)).toEqual([0.4, -0.3]);
	expect(c.rows[1][5]).toBeCloseTo(Math.SQRT1_2, 5);
	expect(c.rows[1][6]).toBeCloseTo(Math.SQRT1_2, 5);
	expect(c.rows[1].slice(7, 9)).toEqual([0.6, -0.1]);
});

it("decodes DeepMimic/AMP .txt without stripping root_x when FrameDuration is set", async () => {
	const txt = JSON.stringify({
		LoopMode: "Wrap",
		Loop: "wrap",
		FrameDuration: 0.02,
		Frames: [
			[0.15, 0.2, 0.85, 0, 0, 0, 1, 0.25, -0.5],
			[0.25, 0.2, 0.85, 0, 0, 0, 1, 0.35, -0.4],
		],
	});
	const entries = await decode(new File([txt], "amp_walk.txt"));
	expect(entries).toHaveLength(1);
	const o = inspect(entries[0].fields, bot);
	const c = convert(
		"amp_walk.txt",
		entries[0].fields,
		bot,
		o,
		mapping(entries[0].fields, bot, o).map,
	);
	expect(c.fps).toBeCloseTo(50, 5);
	expect(c.rows[0].slice(0, 3)).toEqual([0.15, 0.2, 0.85]);
	expect(c.rows[1].slice(7, 9)).toEqual([0.35, -0.4]);
});

it("decodes compressed joblib NumpyArrayWrapper pickles with and without alignment padding", async () => {
	const enc = new TextEncoder();
	function buildJoblibPickle(aligned: boolean) {
		const bytes: number[] = [];
		const push = (...a: number[]) => bytes.push(...a);
		const pushStr = (s: string) => {
			const b = enc.encode(s);
			push(0x8c, b.length, ...b);
		};
		push(0x80, 0x04, 0x7d, 0x28); // PROTO 4, EMPTY_DICT, MARK
		pushStr("fps");
		push(0x4b, 50);
		pushStr("dof_pos");
		pushStr("joblib.numpy_pickle");
		pushStr("NumpyArrayWrapper");
		push(0x93, 0x29, 0x81); // STACK_GLOBAL, EMPTY_TUPLE, NEWOBJ
		// State dict: {shape: (2, 2), order: "C", dtype: dtype("f4"), ...}
		push(0x7d, 0x28);
		pushStr("shape");
		push(0x4b, 2, 0x4b, 2, 0x86);
		pushStr("order");
		pushStr("C");
		pushStr("dtype");
		pushStr("numpy");
		pushStr("dtype");
		push(0x93);
		pushStr("f4");
		push(0x85, 0x52);
		if (aligned) {
			pushStr("numpy_array_alignment_bytes");
			push(0x4b, 16);
		}
		push(0x75, 0x62); // SETITEMS, BUILD -> immediately followed by raw payload
		if (aligned) {
			push(3, 0xff, 0xff, 0xff); // padding_length = 3 + 3 padding bytes
		}
		const payload = new Uint8Array(
			new Float32Array([0.1, 0.2, 0.3, 0.4]).buffer,
		);
		push(...payload);
		push(0x75, 0x2e); // SETITEMS, STOP
		return new Uint8Array(bytes);
	}

	const uncompressedAligned = buildJoblibPickle(true);
	const parsedAligned = unpickle(uncompressedAligned) as Record<
		string,
		unknown
	>;
	expect(parsedAligned.fps).toBe(50);
	expect((parsedAligned.dof_pos as number[][])[0][0]).toBeCloseTo(0.1, 5);
	expect((parsedAligned.dof_pos as number[][])[1][1]).toBeCloseTo(0.4, 5);

	const rawCompressed = buildJoblibPickle(false);
	for (const compressed of [zlibSync(rawCompressed), gzipSync(rawCompressed)]) {
		const entries = await decode(new File([compressed], "phc_clip.joblib"));
		expect(entries[0].fields.fps).toBe(50);
		expect((entries[0].fields.dof_pos as number[][])[1][0]).toBeCloseTo(0.3, 5);
	}

	expect(() => unpickle(new Uint8Array([0x42, 0x5a, 0x68, 0x39]))).toThrow(
		/bz2\/lzma/,
	);
});

it("decodes PyTorch .motion files with BFloat16Storage, non-contiguous stride, and ProtoMotions fields", async () => {
	const enc = new TextEncoder();
	const ptPkl: number[] = [];
	const p = (...a: number[]) => ptPkl.push(...a);
	const ps = (s: string) => {
		const b = enc.encode(s);
		p(0x8c, b.length, ...b);
	};
	const pushTensor = (
		storageClass: string,
		key: string,
		size: number[],
		stride: number[],
		offset = 0,
	) => {
		ps("torch._utils");
		ps("_rebuild_tensor_v2");
		p(0x93, 0x28);
		p(0x28);
		ps("storage");
		ps("torch");
		ps(storageClass);
		p(0x93);
		ps(key);
		ps("cpu");
		p(0x4b, 16, 0x74, 0x51); // storage pid
		p(0x4b, offset);
		p(0x28, ...size.flatMap((n) => [0x4b, n]), 0x74);
		p(0x28, ...stride.flatMap((n) => [0x4b, n]), 0x74);
		p(0x74, 0x52);
	};

	p(0x80, 0x04, 0x7d, 0x28);
	ps("fps");
	p(0x4b, 30);
	ps("dof_pos");
	// Transposed 2x2 BFloat16 tensor: logical [[1.5, -2.0], [0.5, 4.0]] stored column-major as [1.5, 0.5, -2.0, 4.0]
	pushTensor("BFloat16Storage", "0", [2, 2], [1, 2], 0);
	ps("rigid_body_pos");
	pushTensor("FloatStorage", "1", [2, 2, 3], [6, 3, 1], 0);
	ps("rigid_body_rot");
	pushTensor("FloatStorage", "2", [2, 2, 4], [8, 4, 1], 0);
	ps("rigid_body_contacts");
	pushTensor("FloatStorage", "3", [2, 2], [2, 1], 0);
	p(0x75, 0x2e);

	const f32ToBf16 = (v: number) => {
		const u = new Uint32Array(new Float32Array([v]).buffer)[0];
		return u >>> 16;
	};
	const bf16 = new Uint8Array(
		new Uint16Array([1.5, 0.5, -2.0, 4.0].map(f32ToBf16)).buffer,
	);
	const bodyPos = new Uint8Array(
		new Float32Array([0, 0, 0.9, 0.1, 0.2, 0.3, 0.5, 0, 0.92, 0.6, 0.2, 0.3])
			.buffer,
	);
	const bodyRot = new Uint8Array(
		new Float32Array([
			0,
			0,
			0,
			1,
			0,
			0,
			0,
			1,
			0,
			0,
			Math.SQRT1_2,
			Math.SQRT1_2,
			0,
			0,
			0,
			1,
		]).buffer,
	);
	const contacts = new Uint8Array(new Float32Array([1, 0, 0, 1]).buffer);

	const motionBytes = zipSync({
		"archive/data.pkl": new Uint8Array(ptPkl),
		"archive/data/0": bf16,
		"archive/data/1": bodyPos,
		"archive/data/2": bodyRot,
		"archive/data/3": contacts,
	});
	const entries = await decode(new File([motionBytes], "walk.motion"));
	expect(entries).toHaveLength(1);
	const clip = prepare("walk.motion", entries[0].fields, bot, new Map()).clip;
	expect(clip.fps).toBe(30);
	expect(clip.rows[0][0]).toBeCloseTo(0, 5);
	expect(clip.rows[0][1]).toBeCloseTo(0, 5);
	expect(clip.rows[0][2]).toBeCloseTo(0.9, 5);
	expect(clip.rows[0].slice(7, 9)).toEqual([1.5, -2]);
	expect(clip.rows[1].slice(7, 9)).toEqual([0.5, 4]);
	expect(clip.rows[1][5]).toBeCloseTo(Math.SQRT1_2, 5);
	expect(clip.contacts?.values).toEqual([
		[1, 0],
		[0, 1],
	]);
});

it("splits LocoMuJoCo trajectories by split_points and reads frequency", () => {
	const raw = {
		traj_info: { frequency: 100 },
		traj_data: {
			split_points: [0, 2, 5],
			qpos: [
				[0, 0, 0.8, 1, 0, 0, 0, 0.1, 0.2],
				[0.1, 0, 0.8, 1, 0, 0, 0, 0.2, 0.3],
				[1, 0, 0.8, 1, 0, 0, 0, 0.4, 0.5],
				[1.1, 0, 0.8, 1, 0, 0, 0, 0.5, 0.6],
				[1.2, 0, 0.8, 1, 0, 0, 0, 0.6, 0.7],
			],
		},
	};
	const entries = motionEntries(raw);
	expect(entries).toHaveLength(2);
	const c1 = prepare("loco1", entries[0].fields, bot, new Map()).clip;
	const c2 = prepare("loco2", entries[1].fields, bot, new Map()).clip;
	expect(c1.fps).toBe(100);
	expect(c1.rows).toHaveLength(2);
	expect(c2.rows).toHaveLength(3);
	expect(c2.rows[0][0]).toBeCloseTo(1);
});

it("keeps independent NPZ trajectories with restarting clocks and shared joint names", async () => {
	const bytes = archive({
		split_points: [[0], [1], [2]],
		joint_names: ["a", "b"],
		joint_pos: [
			[1, 2],
			[3, 4],
		],
		time: [[0], [0]],
	});
	const entries = await decode(new File([new Uint8Array(bytes)], "takes.npz"));
	expect(entries.map((e) => e.label)).toEqual(["1", "2"]);
	expect(entries[1].fields.__shapes).toMatchObject({ joint_pos: [1, 2] });
	expect(read(entries[1].fields).rows[0].slice(7)).toEqual([3, 4]);
});

it("supports PHC pose_aa for both SMPL humans and robot-only pose_aa clips", () => {
	// 1. Human SMPL pose_aa (24 joints -> 72 cols)
	const human = buildSmplHuman();
	const row0 = Array(72).fill(0);
	row0[0] = Math.PI / 2;
	row0[4 * 3] = 0.4; // left_knee_x
	const humanPhc = {
		fps: 30,
		root_trans_offset: [
			[0, 0, 0.95],
			[0.1, 0, 0.95],
		],
		pose_aa: [row0, row0],
	};
	expect(isSmplHumanData(humanPhc)).toBe(true);
	const humanClip = convertSmplMotion("phc_human.pkl", humanPhc, human);
	expect(humanClip.rows[0].slice(0, 3)).toEqual([0, 0, 0.95]);
	const kneeX = human.joints.find((j) => j.joint === "left_knee_x");
	expect(kneeX && humanClip.rows[0][kneeX.index]).toBeCloseTo(0.4, 4);

	// 2. Robot PHC clip carrying dof + pose_aa + betas must stay a robot motion
	expect(
		isSmplHumanData({
			fps: 30,
			dof: [[0.1, 0.2]],
			pose_aa: [row0],
			betas: Array(10).fill(0),
		}),
	).toBe(false);

	// 3. Robot pose_aa-only clip: (1 + 2 joints) * 3 = 9 cols projected onto joint axes (Y, X)
	const robotPoseAa = {
		fps: 50,
		root_trans_offset: [
			[0, 0, 0.8],
			[0.2, 0, 0.8],
		],
		pose_aa: [
			[0, 0, 0, 0, 0.5, 0, -0.25, 0, 0],
			[0, 0, Math.PI / 2, 0, 0.8, 0, 0.4, 0, 0],
		],
	};
	expect(isSmplHumanData(robotPoseAa)).toBe(false);
	const robotClip = prepare("phc_bot.pkl", robotPoseAa, bot, new Map()).clip;
	expect(robotClip.rows[0].slice(7, 9)).toEqual([0.5, -0.25]);
	expect(robotClip.rows[1].slice(7, 9)).toEqual([0.8, 0.4]);
	expect(robotClip.rows[1][5]).toBeCloseTo(Math.SQRT1_2, 5);
});

it("updates pickle memo across BUILD, unescapes protocol-0 strings, and rejects corrupt/truncated streams", () => {
	const enc = new TextEncoder();
	const bytes: number[] = [];
	const push = (...a: number[]) => bytes.push(...a);
	const pushStr = (s: string) => {
		const b = enc.encode(s);
		push(0x8c, b.length, ...b);
	};
	const be = new Uint8Array(8);
	const dv = new DataView(be.buffer);
	dv.setFloat32(0, 1.5, false);
	dv.setFloat32(4, -2.5, false);

	// Shared big-endian dtype memoized before BUILD and reused by a second array + aliased array
	push(0x80, 0x04, 0x7d, 0x28);
	pushStr("a");
	pushStr("numpy.core.multiarray");
	pushStr("_reconstruct");
	push(0x93, 0x29, 0x52, 0x71, 1); // BINPUT 1 -> ndarray shell
	push(0x28, 0x4b, 1, 0x4b, 2, 0x85); // version=1, shape=(2,)
	pushStr("numpy");
	pushStr("dtype");
	push(0x93);
	pushStr("f4");
	push(0x85, 0x52, 0x71, 2); // BINPUT 2 -> dtype before BUILD
	push(0x28, 0x4b, 3);
	pushStr(">");
	push(0x74, 0x62); // BUILD dtype -> mutates byteorder to '>'
	push(0x89, 0x43, be.length, ...be, 0x74, 0x62); // BUILD array 'a'
	pushStr("b");
	push(0x68, 1); // BINGET 1 -> aliased array 'a'
	pushStr("c");
	pushStr("numpy.core.multiarray");
	pushStr("_reconstruct");
	push(0x93, 0x29, 0x52);
	push(
		0x28,
		0x4b,
		1,
		0x4b,
		2,
		0x85,
		0x68,
		2,
		0x89,
		0x43,
		be.length,
		...be,
		0x74,
		0x62,
	);
	push(0x75, 0x2e);

	const out = unpickle(new Uint8Array(bytes)) as Record<string, unknown>;
	expect(out.a).toEqual([1.5, -2.5]);
	expect(out.b).toEqual([1.5, -2.5]);
	expect(out.c).toEqual([1.5, -2.5]);

	// Protocol-0 STRING escape sequences
	expect(unpickle(enc.encode("S'a\\x00b\\nc'\n."))).toBe("a\0b\nc");

	// Negative BINSTRING length must throw instead of looping forever
	expect(() =>
		unpickle(new Uint8Array([0x54, 0xff, 0xff, 0xff, 0xff, 0x2e])),
	).toThrow(/Truncated or corrupt pickle/);
	// Missing STOP opcode must throw instead of returning silently
	expect(() => unpickle(new Uint8Array([0x80, 0x04, 0x4b, 1]))).toThrow(
		/missing STOP/,
	);
});

it("unwraps 0-d object npy dicts cleanly, keeps named +7 clips unpacked, and handles 0-joint packed npy", () => {
	// Nested wrapper key 'motion' must be removed before inspect()
	const unwrapped = normalizeFields({
		motion: {
			fps: 30,
			root_pos: [[0, 0, 0.8]],
			dof_pos: [[0.2, -0.4]],
		},
		__shapes: { motion: [] },
	});
	expect(unwrapped.motion).toBeUndefined();
	const c = convert(
		"obj.npy",
		unwrapped,
		bot,
		inspect(unwrapped, bot),
		mapping(unwrapped, bot, inspect(unwrapped, bot)).map,
	);
	expect(c.rows[0].slice(7, 9)).toEqual([0.2, -0.4]);

	// Named joint-only clip with robot.joints.length + 7 columns must NOT trigger packed7
	const named9 = {
		joint_names: ["a", "b", "c", "d", "e", "f", "g", "h", "i"],
		joint_pos: [[0.3, -0.5, 0, 0, 0, 0, 0, 0, 0]],
	};
	const optNamed = inspect(named9, bot);
	expect(optNamed.packed).toBe(false);
	expect(mapping(named9, bot, optNamed).map).toEqual([0, 1]);

	// 0-joint floating-base robot round-trips its own 7-column packed matrix
	const rigid = {
		rest: [0, 0, 0.5, 0, 0, 0, 1],
		joints: [],
	} as unknown as Robot;
	const rigidData = { motion: [[1, 2, 3, 0, 0, 0, 1]] };
	const optRigid = inspect(rigidData, rigid);
	expect(optRigid.packed).toBe(true);
	const rigidClip = convert("rigid.npy", rigidData, rigid, optRigid, []);
	expect(rigidClip.rows[0]).toEqual([1, 2, 3, 0, 0, 0, 1]);

	// Multi-body rotvec (width 6) uses first 3 components as axis-angle
	const multiRot = read({
		fps: 30,
		root_pos: [[0, 0, 0.8]],
		root_rot_aa: [[0, 0, Math.PI / 2, 0.1, 0.2, 0.3]],
		dof_pos: [[0, 0]],
	});
	expect(multiRot.rows[0][5]).toBeCloseTo(Math.SQRT1_2, 5);
	expect(multiRot.rows[0][6]).toBeCloseTo(Math.SQRT1_2, 5);
});

it("unpacks AMP JSON with JointNames/KeyPosNames, unnamed AMP wide Frames, and CSV root_rot + dot-side aliases", () => {
	// 1. AMP JSON with JointNames in reversed order vs robot, KeyPosNames, joint_vel, and tail columns
	const ampNamed = read(
		jsonData({
			FrameDuration: 0.02,
			JointNames: ["b", "a"],
			KeyPosNames: ["base_link", "foot_link"],
			MotionWeight: 0.5,
			Frames: [
				[
					0.1, 0.2, 0.53, 0, 0, 0, 1, -0.4, 0.25, 0, 0, 0, 0, 0.1, -0.5, 0.5, 0,
					0, 0, 0, 0, 1.2, -0.8, 0, 0,
				],
				[
					0.15,
					0.2,
					0.54,
					0,
					0,
					Math.SQRT1_2,
					Math.SQRT1_2,
					-0.3,
					0.35,
					0,
					0,
					0,
					0,
					0.1,
					-0.5,
					0.5,
					0,
					0,
					0,
					0,
					0,
					1.5,
					-0.6,
					0,
					0,
				],
			],
		}),
	);
	expect(ampNamed.fps).toBe(50);
	expect(ampNamed.tracks).toEqual([]);
	expect(ampNamed.rows[0].slice(0, 3)).toEqual([0.1, 0.2, 0.53]);
	expect(ampNamed.rows[0].slice(3, 7)).toEqual([0, 0, 0, 1]);
	// JointNames ["b", "a"] must map to robot joints ["a", "b"]
	expect(ampNamed.rows[0].slice(7, 9)).toEqual([0.25, -0.4]);
	expect(ampNamed.rows[1].slice(7, 9)).toEqual([0.35, -0.3]);
	expect(ampNamed.velocity?.[0]).toEqual([-0.8, 1.2]);
	expect(ampNamed.velocity?.[1]).toEqual([-0.6, 1.5]);

	// 2. Unnamed AMP wide Frames (like N2 50Hz .txt with trailing key_pos + vel + root_z)
	const ampUnnamed = read(
		jsonData({
			LoopMode: "Wrap",
			FrameDuration: 0.02,
			QuaternionOrder: "xyzw",
			MotionWeight: 0.2,
			Frames: [
				[
					3.0, 0.5, 0.64, 0, 0, 1, 0, 0.11, -0.22, 0, 0, 0, 1.2, 0, 0, 0, 0, 0,
					0.5, -0.5, 0.64,
				],
			],
		}),
	);
	expect(ampUnnamed.fps).toBe(50);
	expect(ampUnnamed.tracks).toEqual([]);
	expect(ampUnnamed.rows[0].slice(0, 3)).toEqual([3.0, 0.5, 0.64]);
	expect(ampUnnamed.rows[0].slice(3, 7)).toEqual([0, 0, 1, 0]);
	expect(ampUnnamed.rows[0].slice(7, 9)).toEqual([0.11, -0.22]);

	// 3. CSV with root_rot_x..w and dot/side suffix joint names (leg.pitch.l, waist.yaw, elbow.pitch.r)
	const bumiBot = {
		rest: [0, 0, 0.5, 0, 0, 0, 1, 0, 0, 0],
		joints: [
			{
				joint: "waist_yaw_joint",
				index: 7,
				type: "revolute",
				axis: new Vector3(0, 0, 1),
			},
			{
				joint: "l_leg_pitch_joint",
				index: 8,
				type: "revolute",
				axis: new Vector3(0, 1, 0),
			},
			{
				joint: "r_elbow_pitch_joint",
				index: 9,
				type: "revolute",
				axis: new Vector3(0, 1, 0),
			},
		],
	} as unknown as Robot;
	const csv = csvData(
		"root_pos_x,root_pos_y,root_pos_z,root_rot_x,root_rot_y,root_rot_z,root_rot_w,leg.pitch.l,waist.yaw,elbow.pitch.r\n" +
			"0.1,0.2,0.46,0,0,0.7071068,0.7071068,-0.3,0.4,-1.2\n",
	);
	const opt = inspect(csv, bumiBot);
	const mapped = mapping(csv, bumiBot, opt);
	expect(opt.pos).toBe("root_pos");
	expect(opt.rot).toBe("root_quat");
	expect(mapped.map).toEqual([1, 0, 2]);
	const clip = convert("boxing.csv", csv, bumiBot, opt, mapped.map);
	expect(clip.rows[0].slice(0, 3)).toEqual([0.1, 0.2, 0.46]);
	expect(clip.rows[0].slice(7, 10)).toEqual([0.4, -0.3, -1.2]);
});

function prepareAmp(data: Record<string, unknown>) {
	return prepare(
		"walk.json",
		jsonData({ QuaternionOrder: "xyzw", ...data }),
		bot,
		new Map(),
	).clip;
}

it("keeps increasing AMP root X and FrameDuration with one trailing value", () => {
	const Frames = [0.1, 0.15].map((x) => [x, 0, 0.6, 0, 0, 0, 1, 0, 0.2, 0.65]);
	const clip = prepareAmp({ FrameDuration: 0.02, Frames });
	expect(clip.fps).toBe(50);
	expect(clip.rows[0]).toEqual(Frames[0].slice(0, 9));
});

it("keeps AMP position first even when its norm is closer to one", () => {
	const clip = prepareAmp({
		FrameDuration: 0.02,
		Frames: [[0.6, 0, 0.8, 0, 0, 0, 0.9999, 0.1, 0.2, 0, 0, 0, 0, 0, 0, 1]],
	});
	expect(clip.rows[0]).toEqual([
		0.6,
		0,
		0.8,
		0,
		0,
		0,
		expect.closeTo(1),
		0.1,
		0.2,
	]);
});

it("does not use AMP key positions as missing joint angles", () => {
	const meta = { FrameDuration: 0.02, KeyPosNames: ["foot"] };
	const root = [1, 0, 0.6, 0, 0, 0, 1];
	const foot = [9, 8, 7];
	for (const tail of [foot, [...foot, 0, 0, 0, 0, 0, 0, 0.2]]) {
		expect(() =>
			prepareAmp({ ...meta, Frames: [[...root, 0.12, ...tail]] }),
		).toThrow(/AMP/);
	}
	expect(
		prepareAmp({
			...meta,
			Frames: [[...root, 0.12, 0.34, ...foot]],
		}).rows[0].slice(7),
	).toEqual([0.12, 0.34]);
});

it("distinguishes LoopMode root X from real leading durations before unpacking named AMP frames", () => {
	const meta = {
		LoopMode: "Wrap",
		JointNames: ["b", "a"],
		KeyPosNames: ["foot"],
	};
	const Frames = [0.1, 0.2].map((x) => [
		x,
		0,
		0.6,
		0,
		0,
		0,
		1,
		0.2,
		0.3,
		1,
		2,
		3,
	]);
	const clip = prepareAmp({ ...meta, Frames });
	expect(clip.rows[0]).toEqual([0.1, 0, 0.6, 0, 0, 0, 1, 0.3, 0.2]);
	expect(clip.fps).toBe(60);
	const timed = prepareAmp({
		...meta,
		Frames: Frames.map((r) => [0.02, ...r]),
	});
	expect(timed.times).toEqual([0, 0.02]);
	expect(timed.rows).toEqual(clip.rows);
});

it("uses the named frame width and a constant duration to break AMP quaternion ties", () => {
	const meta = { LoopMode: "Wrap", JointNames: ["a", "b"] };
	const Frames = [0.1, 0.2].map((x) => [x, 0, 1, 0, 0, 0, 1, 0, 0.3]);
	const height = prepareAmp({
		...meta,
		Frames: Frames.map((row) => [...row, 1]),
	});
	const timed = prepareAmp({
		...meta,
		Frames: Frames.map((row) => [0.02, ...row]),
	});
	expect(height.rows).toEqual(Frames);
	expect(timed.rows).toEqual(Frames);
	expect(timed.fps).toBe(50);
});

it("strips a leading freejoint placeholder from packed qpos joint_names", () => {
	const data = {
		fps: 50,
		qpos: [[0.1, 0.2, 0.5, 1, 0, 0, 0, 0.3, -0.4]],
		joint_names: [null, "b", "a"],
	};
	const clip = read(data);
	expect(clip.fps).toBe(50);
	expect(clip.rows[0]).toEqual([0.1, 0.2, 0.5, 0, 0, 0, 1, -0.4, 0.3]);

	const namedRoot = read({
		...data,
		joint_names: ["floating_base_joint", "a", "b"],
	});
	expect(namedRoot.rows[0]).toEqual([0.1, 0.2, 0.5, 0, 0, 0, 1, 0.3, -0.4]);

	expect(() =>
		read({
			fps: 50,
			joint_pos: [[0.3, -0.4]],
			joint_names: [null, "a", "b"],
		}),
	).toThrow("joint_names and joint positions have different lengths");
});
