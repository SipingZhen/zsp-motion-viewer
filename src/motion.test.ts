import { remapper } from "./motion/swap";
import { it, expect } from "vitest";
import { convert, inspect, mapping, output, still } from "./motion";
import { csvData, jsonData } from "./motion/adapters";
import { numpy } from "./motion/numpy";
import {
	defaultBlend,
	derivative,
	edit,
	locate,
	transitionRange,
} from "./motion/editor";
import type { Robot } from "./robot";
import { Quaternion } from "three";
const bot = {
	rest: [0, 0, 0.8, 0, 0, 0, 1, 0, 0],
	joints: [
		{ joint: "a", index: 7 },
		{ joint: "b", index: 8 },
	],
} as Robot;
function read(d: Record<string, unknown>) {
	const o = inspect(d, bot);
	return convert("test", d, bot, o, mapping(d, bot, o).map);
}
it("reorders named CSV joints and rejects missing data", () => {
	expect(read(csvData("b,a\n2,1")).rows[0].slice(7)).toEqual([1, 2]);
	expect(() => csvData("a,b\n1,")).toThrow();
	expect(() => read(csvData("1,2,3"))).toThrow();
});
it("retains timestamps, root and objects in NPZ, JSON, CSV", () => {
	const c = read(
		jsonData({
			time: [0, 0.12],
			root_pos: [
				[1, 2, 3],
				[4, 5, 6],
			],
			joint_pos: [
				[1, 2],
				[2, 3],
			],
			objects: [
				{
					positions: [
						[1, 0, 0],
						[1, 0, 1],
					],
				},
			],
		}),
	);
	for (const k of ["npz", "json", "csv"]) {
		const data = output(c, bot, k);
		const d =
			k === "csv"
				? csvData(String(data))
				: k === "json"
					? jsonData(JSON.parse(String(data)))
					: numpy(data as Uint8Array, true);
		expect(read(d).rows).toEqual(c.rows);
		expect(read(d).times).toEqual(c.times);
	}
});
it("handles packed qpos, wxyz, deg and NPY", () => {
	const c = read({ qpos: [[1, 2, 3, 1, 0, 0, 0, 180, 0]], unit: "deg" });
	expect(c.rows[0]).toEqual([1, 2, 3, 0, 0, 0, 1, Math.PI, 0]);
	expect(read(numpy(output(c, bot, "npy") as Uint8Array, false)).rows).toEqual(
		c.rows,
	);
});
it("bounds a smooth edit with normalized rotations and keeps the source", () => {
	const base = still(bot);
	base.rows = Array(7).fill(base.rows[0]);
	const c = edit(
		base,
		3,
		[
			{ index: 7, value: 10, max: 2 },
			{ index: 3, value: new Quaternion(1, 0, 0, 0) },
		],
		{ before: 1, after: 1, mode: "Cubic" },
	);
	expect(c.rows.map((r) => r[7])).toEqual([0, 0, 1, 2, 1, 0, 0]);
	expect(new Quaternion().fromArray(c.rows[2], 3).length()).toBeCloseTo(1);
	expect(base.rows[3][7]).toBe(0);
});
it("uses real time and numerical differences", () => {
	expect(locate([0, 0.1, 0.7], 0.65)).toBe(1);
	expect(derivative([0, 1, 3], [0, 0.5, 1.5])).toEqual([2, 2, 2]);
});
it("edits an interval with independent fades", () => {
	const base = still(bot);
	base.rows = Array(9).fill(base.rows[0]);
	const c = edit(base, 2, [{ index: 7, value: 4 }], {
		before: 1,
		after: 3,
		hold: 2,
		mode: "Linear",
	});
	expect(c.rows.map((r) => r[7])).toEqual([0, 2, 4, 4, 4, 3, 2, 1, 0]);
});
it("transforms root Euler ZYX and centimetres to Z up", () => {
	const c = read({
		root_pos: [[100, 200, 300]],
		root_rpy: [[0, 90, 0]],
		up_axis: "Y",
		unit: "deg",
		length_unit: "cm",
	});
	expect(c.rows[0].slice(0, 3)).toEqual([1, -3, 2]);
	expect(c.rows[0][5]).toBeCloseTo(Math.SQRT1_2);
});
it("rejects malformed tracks and non-increasing timestamps", () => {
	expect(() =>
		read({
			time: [0, 0],
			joint_pos: [
				[1, 2],
				[2, 3],
			],
		}),
	).toThrow();
	expect(() => read({ root_pos: [[0, 0, 1]], object_pos: [[1, 2]] })).toThrow();
	expect(() => read({ root_quat: [[0, 0, 0, 0]] })).toThrow();
});
it("seeks a long recording without cumulative drift", () => {
	const times = Array.from({ length: 200000 }, (_, i) => i / 120);
	expect(locate(times, 1600)).toBe(192000);
});

it("keeps roots, velocities, history and objects in sync when the URDF order changes", () => {
	const c = {
		...still(bot),
		rows: [[1, 2, 3, 0, 0, 0, 1, 10, 20, 4, 5, 6, 0, 0, 0, 1]],
		velocity: [[11, 21]],
		effort: [[12, 22]],
	};
	const convert = remapper(["a", "b"], ["b", "a"]);
	expect(convert(c).rows[0]).toEqual([
		1, 2, 3, 0, 0, 0, 1, 20, 10, 4, 5, 6, 0, 0, 0, 1,
	]);
	expect(convert(c).velocity).toEqual([[21, 11]]);
	expect(convert(c).effort).toEqual([[22, 12]]);
	expect(convert(c)).toBe(convert(c));
	expect(c.rows[0][7]).toBe(10);
	expect(() => remapper(["a", "b"], ["b", "c"])).toThrow();
});

it("weights transitions by sample time around both ends of a held edit", () => {
	const c = read({
		time: [0, 0.1, 0.4, 0.5, 0.8, 0.9],
		joint_pos: [
			[0, 0],
			[1, 0],
			[2, 0],
			[3, 0],
			[4, 0],
			[5, 0],
		],
	});
	const next = edit(c, 2, [{ index: 7, value: 6 }], {
		before: 1,
		after: 1,
		hold: 1,
		mode: "Cubic",
	});
	expect(next.rows.map((r) => +r[7].toFixed(4))).toEqual([
		0, 1.625, 6, 7, 4.625, 5,
	]);
	expect(next.rows[0]).toBe(c.rows[0]);
	expect(next.rows[5]).toBe(c.rows[5]);
});
it("keeps imported neighbors beyond limits from snapping during a small edit", () => {
	const c = read({
		joint_pos: [
			[3, 0],
			[3, 0],
			[0, 0],
			[-2, 0],
			[-2, 0],
		],
	});
	const next = edit(c, 2, [{ index: 7, value: 0.1, min: -1, max: 1 }], {
		before: 1,
		after: 1,
		mode: "Cubic",
	});
	expect(next.rows.map((r) => +r[7].toFixed(4))).toEqual([
		3, 3, 0.1, -1.95, -2,
	]);
});
it("supports single-frame changes and smooth edits at either end", () => {
	const c = read({
		joint_pos: [
			[0, 0],
			[0, 0],
			[0, 0],
		],
	});
	const apply = (i: number, n: number) =>
		edit(c, i, [{ index: 7, value: 1 }], {
			before: n,
			after: n,
			mode: "Cubic",
		}).rows.map((r) => +r[7].toFixed(4));
	expect(apply(0, 1)).toEqual([1, 0.5, 0]);
	expect(apply(2, 1)).toEqual([0, 0.5, 1]);
	expect(apply(1, 0)).toEqual([0, 1, 0]);
});
it("shortens long fades to preserve the endpoints of short motions", () => {
	const c = read({
		joint_pos: [
			[0, 0],
			[0, 0],
			[0, 0],
			[0, 0],
			[0, 0],
		],
	});
	const result = edit(c, 2, [{ index: 7, value: 2 }], {
		before: 10,
		after: 10,
		mode: "Cubic",
	});
	expect(result.rows.map((r) => +r[7].toFixed(4))).toEqual([0, 1, 2, 1, 0]);
});
it("uses smooth defaults and keeps 2-frame endpoints intact", () => {
	expect(defaultBlend.before).toBeGreaterThan(0);
	expect(defaultBlend.after).toBeGreaterThan(0);
	expect(transitionRange(2, 1, defaultBlend)).toEqual({
		start: 1,
		end: 1,
		stop: 1,
	});
	expect(
		transitionRange(200, 80, { before: 6, after: 6, hold: 30, mode: "Cubic" }),
	).toEqual({
		start: 74,
		end: 110,
		stop: 116,
	});
	const two = read({
		joint_pos: [
			[0.12, 0],
			[0.12, 0],
		],
	});
	const edited = edit(two, 1, [{ index: 7, value: 1.75 }], defaultBlend);
	expect(edited.rows.map((r) => +r[7].toFixed(2))).toEqual([0.12, 1.75]);
});
