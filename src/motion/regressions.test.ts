/// <reference types="vite/client" />

import { expect, it } from "vitest";
import smpl from "../../tests/fixtures/review-cases/bHuman.json?raw";
import bvh from "../../tests/fixtures/review-cases/one.bvh?raw";
import time from "../../tests/fixtures/review-cases/timestamp.json?raw";
import multi from "../../tests/fixtures/review-cases/two_in_one.json?raw";
import { buildSmplHuman, convertSmplMotion } from "../human";
import type { Robot } from "../robot";
import {
	decode,
	isHeightfield,
	motionEntries,
	normalizeFields,
} from "./adapters";
import { parseBvh, readBvhSkeleton } from "./bvh";
import { defaultBlend, edit, locate, playbackWindow } from "./editor";
import { type Clip, output, still } from "./index";
import { bindRobot, bvhView, rigKey, take } from "./library";
import { encodeNpy, numpy } from "./numpy";
import { type Folders, prepare } from "./settings";
import { PlainExports } from "./units";

const robot = {
	rest: [0, 0, 1, 0, 0, 0, 1, 0, 0],
	joints: [
		{ joint: "left_knee_joint", type: "revolute", index: 7 },
		{ joint: "slide", type: "prismatic", index: 8 },
	],
} as Robot;

it("rejects mislabelled or incomplete rows before producing any file", () => {
	const pose = still(robot);
	const reversed = { ...robot, joints: [...robot.joints].reverse() };
	for (const ext of ["npz", "npy", "json", "csv"]) {
		expect(() => output(pose, reversed, ext)).toThrow(/order/);
		expect(() =>
			output({ ...pose, rows: [pose.rows[0].slice(1)] }, robot, ext),
		).toThrow(/joint count/);
		expect(() =>
			output({ ...pose, rows: [pose.rows[0].map(() => NaN)] }, robot, ext),
		).toThrow();
	}
	const stored = bindRobot(robot, undefined, new Map());
	stored.takes.push(take(pose));
	const restored = bindRobot(reversed, stored, new Map());
	expect(() => output(restored.takes[1].clip, reversed, "json")).not.toThrow();
	expect(() => bindRobot(buildSmplHuman(), stored, new Map())).toThrow(
		/Incompatible/,
	);
});

it("reads each named clip, inherits metadata and preserves arrays of individual frames", async () => {
	const entries = await decode(new File([multi], "batch.json"));
	expect(entries.map((e) => e.label)).toEqual(["a", "b"]);
	expect(entries.map((e) => (e.fields.joint_pos as number[][]).length)).toEqual(
		[2, 3],
	);
	const shared = motionEntries({
		fps: 25,
		clips: [
			{ name: "a", frames: [[1, 2]] },
			{ name: "b", fps: 30, frames: [[3, 4]] },
		],
	});
	expect(shared.map((e) => e.fields.fps)).toEqual([25, 30]);
	expect(
		motionEntries([{ joints: { a: 1 } }, { joints: { a: 2 } }])[0].fields
			.joint_pos,
	).toEqual([[1], [2]]);
	expect(
		motionEntries([
			[1, 2],
			[3, 4],
		])[0].fields.motion,
	).toEqual([
		[1, 2],
		[3, 4],
	]);
});

it("round-trips mixed joint types, root and object poses even under non-standard folder settings", () => {
	const folders: Folders = new Map([
		[
			"",
			{
				unit: "deg",
				scale: 0.01,
				up: "Y",
				left: true,
				order: "wxyz",
				packedOrder: "quat-pos",
			},
		],
	]);
	const raw = {
		joint_pos: [
			[10, 27],
			[12, 33],
		],
		root_pos: [
			[5, 75, 4],
			[8, 81, 5],
		],
		root_quat: [
			[1, 0, 0, 0],
			[0, 1, 0, 0],
		],
		object_pos: [
			[9, 25, 1],
			[0, 28, 2],
		],
		time: [0, 0.024],
	};
	const original = prepare("source.json", raw, robot, folders).clip;
	for (const ext of ["json", "npz"]) {
		const data = output(original, robot, ext);
		const fields =
			typeof data === "string" ? JSON.parse(data) : numpy(data, true);
		const read = prepare(`edited.${ext}`, fields, robot, folders).clip;
		expect(read.rows).toHaveLength(original.rows.length);
		read.rows.forEach((row, i) => {
			expect(row).toHaveLength(original.rows[i].length);
			for (const [j, v] of row.entries())
				expect(v).toBeCloseTo(original.rows[i][j], 10);
		});
		expect(read.times).toEqual(original.times);
	}
});

it("distinguishes renamed plain downloads from unrelated files of the same size", async () => {
	const saved = new PlainExports();
	saved.remember(new Blob(["1,2"]));
	expect(await saved.matches(new File(["1,2"], "new.csv"))).toBe(true);
	expect(await saved.matches(new File(["1,3"], "other.csv"))).toBe(false);
	saved.clear();
	expect(await saved.matches(new File(["1,2"], "new.csv"))).toBe(false);
});

it("reads packed object layout and quaternion metadata independently of the base", () => {
	const read = (tail: number[], metadata: Record<string, string>) =>
		prepare(
			"packed.json",
			{
				qpos: [[1, 0, 0, 0, 2, 3, 4, 0.2, 0.3, ...tail]],
				packed_order: "quat-pos",
				quat_order: "wxyz",
				...metadata,
			},
			robot,
			new Map(),
		).clip.rows[0];
	// Both candidate quaternions are unit length. Explicit layout wins.
	const row = read([1, 0, 0, 0, 0, 0, 1], {
		object_packed_order: "pos-quat",
		object_quat_order: "xyzw",
	});
	expect(row.slice(0, 7)).toEqual([2, 3, 4, 0, 0, 0, 1]);
	expect(row.slice(-7)).toEqual([1, 0, 0, 0, 0, 0, 1]);
	expect(read([5, 6, 7, 1, 0, 0, 0], {}).slice(-7)).toEqual([
		5, 6, 7, 0, 0, 0, 1,
	]);
	expect(() =>
		read([1, 0, 0, 0, 0, 0, 1], { object_packed_order: "bad" }),
	).toThrow(/layout/);
	expect(() =>
		read([1, 0, 0, 0, 0, 0, 1], { object_quat_order: "bad" }),
	).toThrow(/order/);
});

it("reports missing frame zero for late motion fields without rejecting sparse named joints", () => {
	for (const late of [
		{ root_pos: [3, 4, 5] },
		{ root: { position: [3, 4, 5] } },
		{ objects: [{ name: "box", position: [1, 2, 3] }] },
		{ time: 0.1 },
	]) {
		const frames = [
			{ joints: { slide: 1 } },
			{ joints: { slide: 2 }, ...late },
		];
		expect(() => normalizeFields({ frames })).toThrow(
			new RegExp(`${Object.keys(late)[0]}.*frame 0`),
		);
	}
	expect(
		normalizeFields({ frames: [{}, { joints: { slide: 2 } }] }).__jointStarts,
	).toEqual([1]);
});

it("distinguishes terrain grids from floating-base NPY motions with terrain names", () => {
	const pose = robot.rest;
	const grid = Array(pose.length).fill(0);
	for (const name of ["jump_height.npy", "terrain.npy", "a/ELEVATION.NPY"]) {
		expect(isHeightfield(name, { motion: [pose, pose] }, 2)).toBe(false);
		expect(isHeightfield(name, { motion: [grid, grid] }, 2)).toBe(true);
		expect(
			isHeightfield(
				name,
				{
					motion: [
						[0, 1],
						[1, 0],
					],
				},
				2,
			),
		).toBe(true);
	}
	expect(isHeightfield("clip.npy", { motion: [grid, grid] }, 2)).toBe(false);
});

it("round-trips a root-only NPZ with empty joint names and zero position columns", () => {
	const fixed = { ...robot, rest: robot.rest.slice(0, 7), joints: [] };
	const clip = prepare(
		"root",
		{
			root_pos: [
				[0, 0, 1],
				[2, 0, 1],
			],
		},
		fixed,
		new Map(),
	).clip;
	const fields = numpy(output(clip, fixed, "npz") as Uint8Array, true);
	expect(fields.__shapes).toMatchObject({
		joint_names: [0],
		joint_pos: [2, 0],
	});
	expect(prepare("root.npz", fields, fixed, new Map()).clip.rows).toEqual(
		clip.rows,
	);
});

it("round-trips 36-column NPY matrices beyond 8 million values within the file budget", () => {
	const row = Array.from({ length: 36 }, (_, i) => i);
	const encoded = encodeNpy(Array(222223).fill(row));
	const { motion } = numpy(encoded, false);
	expect(motion).toHaveLength(222223);
	expect((motion as number[][]).at(-1)).toEqual(row);
	expect(() => encodeNpy(Array(250000).fill(Array(64).fill(0)))).toThrow(
		/128 MB/,
	);
});

it("reads wide viewer exports with complete object names and poses", () => {
	const fields = normalizeFields({
		root_pos: [
			[0, 0, 1],
			[0, 0, 2],
		],
		objects: Array.from({ length: 65 }, (_, i) => ({
			name: `box ${i}`,
			positions: [
				[i, 2, 3],
				[i, 4, 5],
			],
			rotations: [
				[0, 0, 0, 1],
				[0, 1, 0, 0],
			],
		})),
	});
	const clip = prepare("objects", fields, robot, new Map()).clip;
	expect(clip.tracks).toHaveLength(65);
	for (const ext of ["json", "npz"]) {
		const data = output(clip, robot, ext);
		const saved =
			typeof data === "string" ? JSON.parse(data) : numpy(data, true);
		expect(saved.object_pos[0]).toHaveLength(65 * 3);
		expect(() =>
			prepare("unnamed", { ...saved, object_names: [] }, robot, new Map()),
		).toThrow(/32 objects/);
		expect(() =>
			prepare(
				"external",
				{ ...saved, viewer_format: undefined },
				robot,
				new Map(),
			),
		).toThrow(/32 objects/);
		const copy = prepare("copy", normalizeFields(saved), robot, new Map()).clip;
		expect(copy.tracks).toEqual(clip.tracks);
		expect(copy.rows).toEqual(clip.rows);
	}
});

it("keeps the end sample's true interval in either direction", () => {
	const times = JSON.parse(time).time;
	const c = { times, fps: 4 / 6.1 };
	const fwd = playbackWindow(c, 0, 2, 0, 1);
	const rev = playbackWindow(c, 0, 2, 2, -1);
	expect(fwd.high).toBe(6);
	expect(rev.high).toBe(fwd.high);
	expect(rev.initial).toBeLessThan(rev.high);
	expect(locate(times, rev.initial - 0.4)).toBe(2);
	expect(locate(times, rev.initial - 5.85)).toBe(1);
	expect(playbackWindow(c, 4, 4, 4, -1).high).toBeCloseTo(6.1 + 1 / c.fps);
	expect(() =>
		convertSmplMotion(
			"time.json",
			{
				...JSON.parse(smpl),
				time: [0, 0.1, 0.05],
			},
			buildSmplHuman(),
		),
	).toThrow(/Time/);
});

it("uses a short continuous arc without wrapping bounded joints or explicit multi-turn targets", () => {
	const rad = Math.PI / 180;
	const c = {
		...still(robot),
		rows: Array.from({ length: 5 }, () => [179 * rad]),
	};
	const run = (value: number, continuous = true) =>
		edit(
			c,
			2,
			[{ index: 0, value: value * rad, continuous }],
			defaultBlend,
		).rows.map((r) => Math.round(r[0] / rad));
	expect(run(-179)).toEqual([179, 180, 181, 180, 179]);
	expect(run(-179, false)).toEqual([179, 0, -179, 0, 179]);
	expect(run(539)).toEqual([179, 359, 539, 359, 179]);
	const bounded = edit(
		c,
		2,
		[
			{
				index: 0,
				value: -179 * rad,
				continuous: true,
				periodic: true,
				min: -179 * rad,
				max: 179 * rad,
			},
		],
		defaultBlend,
	);
	expect(bounded.rows.map((r) => Math.round(r[0] / rad))).toEqual([
		179, 0, -179, 0, 179,
	]);
});

it("retains both BVH histories and reprojects new skeleton edits without losing skin offsets", async () => {
	const { robot: skeleton, clip } = parseBvh("one.bvh", bvh);
	const skin = buildSmplHuman();
	const signal = new AbortController().signal;
	const shift = (c: Clip, delta: number) =>
		edit(c, 1, [{ index: 0, value: c.rows[1][0] + delta }], defaultBlend);
	const native = { ...take(clip), clip: shift(clip, 0.5), past: [clip] };
	const first = await bvhView(native, skeleton, skin, signal);
	const edited = { ...first, clip: shift(first.clip, 0.1), past: [first.clip] };
	const restored = await bvhView(edited, skeleton, undefined, signal);
	expect(restored.clip).toBe(native.clip);
	expect(restored.past[0]).toBe(clip);
	const second = await bvhView(
		{ ...restored, clip: shift(restored.clip, 0.2) },
		skeleton,
		skin,
		signal,
	);
	expect(second.clip.rows[1][0]).toBeCloseTo(second.original.rows[1][0] + 0.1);
	expect(second.past[0]).toBe(second.original);
	expect(second.id).toBe(native.id);
	const npz = numpy(output(native.clip, skeleton, "npz") as Uint8Array, true);
	const copy = readBvhSkeleton("copy", String(npz.bvh_hierarchy));
	expect(rigKey(copy)).toBe(rigKey(skeleton));
	expect(prepare("copy.npz", npz, copy, new Map()).clip.rows[1][0]).toBeCloseTo(
		0.5,
	);
});

it("lets a running BVH retarget operation abort before publishing", async () => {
	const { robot: skeleton, clip } = parseBvh("one.bvh", bvh);
	const input = take({
		...clip,
		rows: Array(768).fill(clip.rows[0]),
		times: Array.from({ length: 768 }, (_, i) => i / 30),
	});
	const job = new AbortController();
	const pending = bvhView(input, skeleton, buildSmplHuman(), job.signal);
	job.abort();
	await expect(pending).rejects.toMatchObject({ name: "AbortError" });
	expect(input.alternate).toBeUndefined();
});
