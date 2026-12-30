import { expect, it } from "vitest";
import type { Robot } from "../robot";
import { csvData } from "./adapters";
import { edit } from "./editor";
import { type Folders, prepare, reconfigure } from "./settings";

const robot = {
	rest: [0, 0, 1, 0, 0, 0, 1, 0, 0],
	joints: [
		{ joint: "a", index: 7 },
		{ joint: "b", index: 8 },
	],
} as Robot;
const data = {
	joint_pos: [
		[1, 2],
		[3, 4],
		[5, 6],
	],
};
const folders: Folders = new Map([
	["set", { fps: 24, unit: "deg" }],
	["set/slow", { fps: 15 }],
]);
function load(fields: Record<string, unknown>, name = "set/slow/file.json") {
	const result = prepare(name, fields, robot, folders);
	return { ...result, original: result.clip, past: [], future: [] };
}
it("inherits each missing value from the nearest folder and isolates sibling names", () => {
	const t = load(data);
	expect(t.clip.fps).toBe(15);
	expect(t.clip.rows[0][7]).toBeCloseTo(Math.PI / 180);
	expect(load(data, "set/other/x.npy").clip.fps).toBe(24);
	expect(load(data, "settings/x.npy").clip.fps).toBe(60);
	const file = reconfigure(t, robot, folders, { fps: 48 });
	expect(file.clip.fps).toBe(48);
	expect(reconfigure(file, robot, new Map()).clip.fps).toBe(48);
	expect(reconfigure(file, robot, folders, {}).clip.fps).toBe(15);
	expect(() => reconfigure(file, robot, folders, { fps: 0 })).toThrow();
});
it("uses recorded rates and units before folder defaults", () => {
	const t = load({ ...data, dt: [0.02], angle_unit: "rad" });
	expect(t.clip.fps).toBe(50);
	expect(t.clip.rows[0][7]).toBe(1);
	expect(load({ ...data, fps: 0, frame_rate: 30 }).clip.fps).toBe(30);
	expect(load(csvData("a,b,fps\n1,2,120\n3,4,120")).clip.fps).toBe(120);
});
it("restores nonuniform timestamps after a file override and keeps edited history", () => {
	const t = load({ ...data, fps: 30, time: [1, 1.125, 1.5] });
	expect(t.clip.times).toEqual([0, 0.125, 0.5]);
	const edited = edit(t.clip, 1, [{ index: 7, value: 1 }], {
		before: 0,
		after: 0,
		mode: "Linear",
	});
	const changed = reconfigure(
		{ ...t, clip: edited, past: [t.clip], future: [edited] },
		robot,
		folders,
		{ fps: 20 },
	);
	expect(changed.clip.rows).toBe(edited.rows);
	expect(changed.clip.times).toEqual([0, 0.05, 0.1]);
	expect(changed.past[0]).toBe(changed.original);
	expect(changed.future[0]).toBe(changed.clip);
	const restored = reconfigure(changed, robot, folders, { unit: "rad" });
	expect(restored.clip.times).toEqual(t.clip.times);
	expect(restored.clip.rows[1].slice(7)).toEqual([1, 4]);
	expect(restored.past[0].rows[1].slice(7)).toEqual([3, 4]);
});
it("recognizes packed LAFAN1 by path or reference filename and allows folder changes", () => {
	const rows = { motion: [[1, 2, 3, 0, 0, 0, 1, 0, 0]] };
	const t = load(rows, "LAFAN1/sequence.csv");
	expect(t.clip.fps).toBe(30);
	expect(load(rows, "dance1_subject1.csv").clip.fps).toBe(30);
	expect(load(rows, "unrelated.csv").clip.fps).toBe(60);
	expect(
		reconfigure(t, robot, new Map([["LAFAN1", { fps: 50 }]])).clip.fps,
	).toBe(50);
});
it("uses manual mappings after a change to source units", () => {
	const { input } = load(data);
	const manual = prepare(input.name, data, robot, folders, {
		options: input.applied,
		map: [1, 0],
	});
	const changed = reconfigure(
		{ ...manual, original: manual.clip, past: [], future: [] },
		robot,
		folders,
		{ unit: "rad" },
	);
	expect(changed.clip.rows[0].slice(7)).toEqual([2, 1]);
});
