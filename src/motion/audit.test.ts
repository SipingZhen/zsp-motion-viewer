/// <reference types="vite/client" />

import { Vector3 } from "three";
import { expect, it } from "vitest";
import one from "../../tests/fixtures/review-cases/one.bvh?raw";
import redundant from "../../tests/fixtures/viewer-audit/cases/redundant-root.json?raw";
import short from "../../tests/fixtures/viewer-audit/cases/short.json?raw";
import standard from "../../tests/fixtures/viewer-audit/cases/standard.json?raw";
import { indexFiles } from "../files";
import { buildSmplHuman, convertSmplMotion, isSmplHumanData } from "../human";
import { pose, type Robot } from "../robot";
import { errors, join, mirror, trim } from "../studio/clips";
import { scan, thresholds } from "../studio/quality";
import { csvData, decode, normalizeFields } from "./adapters";
import { parseBvh } from "./bvh";
import { edit } from "./editor";
import { output, validateClip } from "./index";
import { prepare } from "./settings";

const signal = () => new AbortController().signal;
const human = buildSmplHuman();
const read = (text: string) =>
	convertSmplMotion("test.json", JSON.parse(text), human);
const bot = {
	rest: [0, 0, 0.8, 0, 0, 0, 1, 0, 0],
	joints: [
		{ joint: "a", type: "revolute", index: 7 },
		{ joint: "b", type: "revolute", index: 8 },
	],
} as Robot;
const load = (d: Record<string, unknown>) =>
	prepare("test", d, bot, new Map()).clip;

it("keeps the same full SMPL pose with redundant orientation and rejects inconsistent streams", () => {
	const c = read(standard);
	expect(read(redundant).rows).toEqual(c.rows);
	expect(c.rows[0][9]).toBeCloseTo(0.4);
	expect(c.rows[0][12]).toBe(0);
	expect(() => read(short)).toThrow(/trans.*3.*2/);
	const mismatch = JSON.parse(redundant);
	mismatch.root_orient[1][1] = 1;
	expect(() => read(JSON.stringify(mismatch))).toThrow(/Conflicting.*frame 1/);
	expect(() =>
		read(
			JSON.stringify({
				...JSON.parse(standard),
				pose_body: [Array(63).fill(0)],
			}),
		),
	).toThrow(/pose_body/);
});

it("preserves timing, units and synchronized objects for quaternion SMPL and nested JSON", () => {
	const d = normalizeFields({
		poses: [0, 1].map(() => Array.from({ length: 24 }, () => [1, 0, 0, 0])),
		quat_order: "wxyz",
		trans: [
			[0, 100, 0],
			[0, 110, 0],
		],
		length_unit: "cm",
		up_axis: "Y",
		timestamp_ms: [20, 40],
		objects: [
			{
				name: "target",
				pos: [
					[10, 100, 30],
					[10, 110, 30],
				],
			},
		],
	});
	const c = convertSmplMotion("q.json", d, human);
	validateClip(c, human);
	expect(c.tracks[0].name).toBe("target");
	expect(c.rows[0].slice(-7, -4)).toEqual([0.1, -0.3, 1]);
	expect(c.times).toEqual([0, 0.02]);
	expect(c.rows[0].slice(7, human.rest.length).every((v) => v === 0)).toBe(
		true,
	);
});

it("mirrors opposite signed offsets in local BVH frames, preserving head height", () => {
	const channels = "CHANNELS 3 Zrotation Yrotation Xrotation";
	const file = [
		"HIERARCHY",
		"ROOT Hips {",
		"OFFSET 0 0 0",
		"CHANNELS 6 Xposition Yposition Zposition Zrotation Yrotation Xrotation",
		"JOINT Spine {",
		"OFFSET .5 0 0",
		channels,
		"JOINT Head {",
		"OFFSET .1 0 0",
		channels,
		"}",
		"}",
		...["Left", "Right"].flatMap((side, i) => [
			`JOINT ${side}Leg {`,
			`OFFSET 0 0 ${i ? -0.1 : 0.1}`,
			channels,
			`JOINT ${side}Foot {`,
			`OFFSET ${i ? -0.7 : 0.7} 0 0`,
			channels,
			"}",
			"}",
		]),
		"}",
		"MOTION",
		"Frames: 1",
		"Frame Time: 0.02",
		"1 1 1 90 0 0 0 0 0 0 0 0 25 12 8 0 0 0 -35 2 6 0 0 0",
	].join("\n");
	const { robot, clip } = parseBvh("rig.bvh", file);
	const reflected = mirror(clip, robot);
	const at = (name: string) =>
		robot.links
			.find((l) => l.name === name)
			?.node.getWorldPosition(new Vector3()) ?? new Vector3();
	pose(robot, clip.rows[0]);
	const left = at("LeftFoot"),
		head = at("Head");
	pose(robot, reflected.rows[0]);
	expect(at("Head").z).toBeCloseTo(head.z);
	expect(at("RightFoot").distanceTo(left.setY(-left.y))).toBeLessThan(1e-7);
});

it("uses the short arc for BVH analysis, edits and joins", async () => {
	const { robot, clip } = parseBvh("one.bvh", one);
	const j = robot.joints[2];
	clip.rows[0][j.index] = (179.99 * Math.PI) / 180;
	clip.rows[1][j.index] = (-179.99 * Math.PI) / 180;
	const a = trim(clip, 0, 0),
		b = trim(clip, 1, 1);
	expect(errors(a, b, robot, j.joint, 0, false).rmse).toBeCloseTo(0.02);
	expect(Math.abs(join(a, b, robot, 1, false).rows[1][j.index])).toBeCloseTo(
		Math.PI,
	);
	const report = await scan(
		trim(clip, 0, 1),
		robot,
		undefined,
		thresholds,
		signal(),
	);
	expect(report.events.filter((e) => e.kind === "jump")).toHaveLength(0);
	const changed = edit(
		clip,
		0,
		[
			{
				index: j.index,
				value: b.rows[0][j.index],
				continuous: true,
				periodic: true,
			},
		],
		{ before: 0, after: 0, mode: "Linear" },
	);
	expect(changed.rows[0][j.index]).toBeCloseTo(b.rows[0][j.index]);
});
it("does not drop malformed BVH frames or invent values", () => {
	expect(() => parseBvh("one.bvh", one.replace("0 90", "0 nan"))).toThrow(
		/frame 0/,
	);
	expect(() =>
		parseBvh("one.bvh", one.replace("Frames: 3", "Frames: 4")),
	).toThrow(/expected 4/);
});

it("rejects invalid BVH end offsets and a mismatched zero frame count", () => {
	expect(() => parseBvh("one.bvh", one.replace("0 20 0", "0 NaN 0"))).toThrow(
		/offset.*Head/,
	);
	expect(() =>
		parseBvh("one.bvh", one.replace("Frames: 3", "Frames: 0")),
	).toThrow(/expected 0/);
});

it("respects named CSV quaternion components even when the root is upside down", () => {
	const table = csvData(
		"root_qw,root_qx,root_qy,root_qz,object0_x,object0_y,object0_z,object0_qx,object0_qy,object0_qz,object0_qw\n0,1,0,0,2,3,4,0,0,0,1",
	);
	const row = load(table).rows[0];
	expect(row.slice(3, 7)).toEqual([1, 0, 0, 0]);
	expect(row.slice(-7)).toEqual([2, 3, 4, 0, 0, 0, 1]);
});

it("keeps duplicate names, including files without a directory", () => {
	const f = new File(["1"], "a.json"),
		g = new File(["2"], "a.json");
	expect([...indexFiles([f, g]).keys()]).toEqual(["a.json", "a (2).json"]);
});
it("supports TSV and millisecond timestamps, frame indices, JSONL states and named joints", async () => {
	const table = csvData(
		"Frame\ttimestamp_ms\tbase_pos_x\tbase_pos_y\tbase_pos_z\tb\ta\n1\t20\t1\t2\t3\t4\t5\n2\t45\t1\t2\t3\t4\t5",
	);
	expect(load(table).rows[0]).toEqual([1, 2, 3, 0, 0, 0, 1, 5, 4]);
	expect(load(table).times[1]).toBeCloseTo(0.025);
	const records = [1, 2].map((x) =>
		JSON.stringify({ root_state: [x, 2, 3, 0, 0, 0, 1], dofPos: [0.3, 0.4] }),
	);
	const [{ fields }] = await decode(new File([records.join("\n")], "a.jsonl"));
	expect(load(fields).rows[1]).toEqual([2, 2, 3, 0, 0, 0, 1, 0.3, 0.4]);
	const packed = load({
		motion: [0, 0.02].map((t) => [t, 1, 2, 3, 0, 0, 0, 1, 0.5, 0.6]),
	});
	expect(packed.fps).toBe(50);
	expect(packed.rows[0][7]).toBe(0.5);
});
it("checks quaternions before export and retains complete auxiliary channels in JSON and NPZ", async () => {
	const c = load({
		joint_pos: [
			[0, 1],
			[0.1, 0.2],
		],
		joint_effort: [
			[1, 2],
			[3, 4],
		],
		joint_vel: [
			[0.1, 0.2],
			[0.2, 0.3],
		],
		foot_contacts: [
			[0, 1],
			[1, 0],
		],
	});
	for (const ext of ["npz", "json"]) {
		const data = output(c, bot, ext);
		const [{ fields }] = await decode(
			new File(
				[typeof data === "string" ? data : new Uint8Array(data)],
				`out.${ext}`,
			),
		);
		const back = load(fields);
		expect(back.velocity).toEqual(c.velocity);
		expect(back.effort).toEqual(c.effort);
		expect(back.contacts).toEqual(c.contacts);
	}
	c.rows[1][6] = 0;
	expect(() => output(c, bot, "json")).toThrow(/quaternion.*frame 1/);
});

it("matches interaction objects by name across per-frame JSON records", () => {
	const targets = [
		{ name: "ball", position: [1, 0, 0.2] },
		{ name: "box", position: [3, 0, 0.4] },
	];
	const frames = [0, 1].map((i) => ({
		root: { position: [i, 0, 0.78], quaternion: [0, 0, 0, 1] },
		fps: 25,
		objects: i ? targets.slice().reverse() : targets,
	}));
	const c = load(normalizeFields({ frames }));
	expect(c.fps).toBe(25);
	expect(c.tracks.map((t) => t.name)).toEqual(["ball", "box"]);
	expect(c.rows[1][0]).toBe(1);
	expect(c.rows[1][c.tracks[0].index]).toBe(1);
	expect(c.rows[1][c.tracks[1].index]).toBe(3);
});

it("keeps packed object quaternion order independent from the root", () => {
	const base = { root_pos: [[1, 2, 0.9]], root_quat: [[0, 0, 0, 1]] };
	for (const input of [
		{ object_pose: [[1, 0, 0, 0, 3, 0, 0]] },
		{ object_pose: [[1, 0, 0, 0, 1, 0, 0]], object_packed_order: "quat-pos" },
		{ object_pose: [[3, 0, 0, 1, 0, 0, 0]], object_quat_order: "wxyz" },
	]) {
		const c = load(normalizeFields({ ...base, ...input }));
		expect(c.rows[0].slice(0, 7)).toEqual(load(base).rows[0].slice(0, 7));
		expect(c.rows[0].slice(-4)).toEqual([0, 0, 0, 1]);
		expect(c.rows[0].at(-7)).toBe(input.object_packed_order ? 1 : 3);
	}
});

it("uses model rest until the first named joint sample then holds the last supplied value", () => {
	const d = normalizeFields({
		frames: [
			{},
			{ joints: { a: 0.1 } },
			{ joints: { b: "0.9" } },
			{ joints: { a: 0.3 } },
		],
	});
	const r = { ...bot, rest: [...bot.rest.slice(0, 7), 0.4, -0.2] };
	const c = prepare("a.json", d, r, new Map()).clip;
	expect(c.rows.map((row) => row.slice(7))).toEqual([
		[0.4, -0.2],
		[0.1, -0.2],
		[0.1, 0.9],
		[0.3, 0.9],
	]);
	expect(() =>
		load(
			normalizeFields({
				frames: [{ joints: { a: 1 } }, { joints: { a: null } }],
			}),
		),
	).toThrow();
});

it("detects SMPL translation aliases and retains them through conversion", () => {
	const poses = [0, 1].map(() => [Math.PI / 2, ...Array(71).fill(0)]);
	const xyz = [
		[1, 2, 0.9],
		[2, 2, 0.9],
	];
	for (const key of ["rootPosition", "base_pos", "root_xyz"]) {
		const d = normalizeFields({ poses, [key]: xyz });
		expect(isSmplHumanData(d)).toBe(true);
		expect(
			convertSmplMotion("a.json", d, human).rows.map((row) => row.slice(0, 3)),
		).toEqual(xyz);
	}
});

it("flags one jump per bone and ignores compensating rotations near gimbal lock", async () => {
	const { robot, clip } = parseBvh("one.bvh", one);
	const c = trim(clip, 0, 1);
	[
		[175.47842, -89.776191, 2.78352],
		[-141.602813, -89.716761, -40.153801],
	].forEach((angles, i) => {
		c.rows[i].splice(7, 3, ...angles.map((x) => (x * Math.PI) / 180));
	});
	const jumps = async () =>
		(await scan(c, robot, undefined, thresholds, signal())).events.filter(
			(e) => e.kind === "jump",
		);
	expect(await jumps()).toEqual([]);
	c.rows[1][7] += Math.PI / 2;
	expect(await jumps()).toMatchObject([{ name: "Head", frame: 1 }]);
});
