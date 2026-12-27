import { expect, it } from "vitest";
import { zipSync } from "fflate";
import { output } from "../motion";
import type { Robot } from "../robot";
import { csvData, normalizeFields } from "./adapters";
import { derivative, rootSpin } from "./editor";
import { encodeNpy, numpy } from "./numpy";
import { prepare } from "./settings";
import { remapper } from "./swap";

function model(...names: string[]) {
	return {
		rest: [0, 0, 0.8, 0, 0, 0, 1, ...names.map(() => 0)],
		joints: names.map((joint, i) => ({
			joint,
			type: "revolute",
			index: i + 7,
		})),
	} as Robot;
}
const robot = model("a", "b");
const base = {
	joint_pos: [
		[1, 2],
		[3, 4],
	],
	root_pos: [
		[0, 0, 0.8],
		[0.1, 0, 0.8],
	],
	time: [0, 0.1],
};
const read = (fields: Record<string, unknown>, bot = robot) =>
	prepare("test", fields, bot, new Map());

it.each([
	[
		"root_pos",
		[
			[0, 0, 0.8],
			[0.1, 0, null],
		],
		3,
	],
	[
		"joint_pos",
		[
			[1, 2],
			[3, NaN],
		],
		2,
	],
	["joint_pos", [[1, 2], [3]], 2],
	[
		"root_quat",
		[
			[0, 0, 0, 1],
			[0, Infinity, 0, 1],
		],
		2,
	],
	[
		"object_pos",
		[
			[0, 0, 0],
			[null, 1, 1],
		],
		1,
	],
	["time", [0, null], 1],
] as const)(
	"rejects a damaged %s without replacing the channel",
	(key, data, column) => {
		expect(() => read({ ...base, [key]: data })).toThrow(
			new RegExp(`${key}.*frame 1, column ${column}`),
		);
	},
);
it("keeps absent channels optional, and rejects missing values in per-frame joint dictionaries", () => {
	expect(read({ joint_pos: base.joint_pos }).clip.rows[0][2]).toBe(0.8);
	expect(read({ root_pos: base.root_pos }).clip.rows[0].slice(7)).toEqual([
		0, 0,
	]);
	const fields = normalizeFields({
		frames: [{ joints: { a: 1, b: 2 } }, { joints: { a: 2, b: null } }],
	});
	expect(() => read(fields)).toThrow(/joint_pos.*frame 1, column 2/);
});
it("does not skip corrupt motion arrays in an otherwise readable NPZ", () => {
	const data = zipSync({
		"root_pos.npy": encodeNpy(base.root_pos),
		"joint_pos.npy": new Uint8Array([1, 2, 3]),
	});
	expect(() => numpy(data, true)).toThrow(/joint_pos/);
});
it("separates unused columns and ambiguous names from deliberately partial recordings", () => {
	const fields = { joint_names: ["a", "typo"], joint_pos: base.joint_pos };
	expect(read(fields).input.unused).toEqual(["typo"]);
	expect(() => read({ ...fields, joint_names: ["a", "a"] })).toThrow(
		/Ambiguous/,
	);
	expect(() => read({ ...fields, joint_names: ["a_joint", "a"] })).toThrow(
		/Ambiguous/,
	);
	const partial = read({
		joint_names: ["b"],
		joint_pos: [[1], [2]],
		joint_vel: [[0.1], [0.2]],
		joint_effort: [[2], [3]],
	});
	expect(partial.input.unused).toEqual([]);
	expect(partial.clip.velocity?.[0]).toEqual([NaN, 0.1]);
	expect(partial.clip.effort?.[1]).toEqual([NaN, 3]);
	expect(remapper(["a", "b"], ["b", "a"])(partial.clip).velocity?.[1]).toEqual([
		0.2,
		NaN,
	]);
});
it("keeps reserved CSV joint names distinct from root, time and object columns", () => {
	const names = [
		"root_x",
		"time",
		"object0_x",
		"dt",
		"a,b",
		"__zsp_joint__time",
		"normal",
	];
	const bot = model(...names);
	const input = read(
		{ joint_pos: [names.map((_, i) => i + 0.1)], object_pos: [[1, 2, 3]] },
		bot,
	).clip;
	const csv = output(input, bot, "csv") as string;
	expect(csvData(csv).joint_names).toEqual(names);
	expect(read(csvData(csv), bot).clip.rows).toEqual(input.rows);
});
it("interprets multiple object axis-angle vectors independently from WXYZ root rotation", () => {
	const clip = read({
		angle_unit: "deg",
		quat_order: "wxyz",
		root_quat: [[1, 0, 0, 0]],
		object_pos: [[1, 2, 3, 4, 5, 6]],
		object_rot_aa: [[0, 0, 90, 180, 0, 0]],
	}).clip;
	const [a, b] = clip.tracks;
	const row = clip.rows[0];
	expect(row.slice(3, 7)).toEqual([0, 0, 0, 1]);
	expect(row[a.index + 5]).toBeCloseTo(Math.SQRT1_2);
	expect(row[b.index + 3]).toBeCloseTo(1);
});
it("uses the local sample times for both derivatives, including endpoints", () => {
	const t = [0, 0.05, 0.1, 1, 1.1],
		q = t.map((x) => x * x);
	for (const [i, v] of derivative(q, t).entries())
		expect(v).toBeCloseTo(2 * t[i]);
	for (const a of derivative(q, t, 2)) expect(a).toBeCloseTo(2);
	expect(derivative([1, 3], [0, 0.5])).toEqual([4, 4]);
	expect(derivative([1], [0])).toEqual([0]);
});
it("measures consecutive rotation arcs through a 240 degree turn", () => {
	const rows = [0, 1, 2].map((i) => [
		0,
		0,
		0,
		0,
		0,
		Math.sin((i * Math.PI) / 3),
		Math.cos((i * Math.PI) / 3),
	]);
	for (const v of rootSpin({ rows, times: [0, 1, 2] }))
		expect(v).toBeCloseTo((2 * Math.PI) / 3);
});
