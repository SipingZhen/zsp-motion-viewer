import { expect, it } from "vitest";
import type { Robot } from "../robot";
import { csvData } from "./adapters";
import { archiveName, convertBatch } from "./batch";
import { numpy } from "./numpy";
import { resample } from "./resample";
import { prepare } from "./settings";
import { summary } from "./summary";

const model = {
	path: "robot",
	rest: [0, 0, 0, 0, 0, 0, 1, 0, 0],
	joints: [
		{ joint: "z", index: 7, type: "continuous" },
		{ joint: "a", index: 8, type: "revolute" },
	],
} as Robot;
const fields = {
	joint_pos: [
		[3, 0],
		[3.1, 1],
		[-3, 3],
	],
	time: [0, 0.25, 1],
	root_pos: [
		[0, 2, 3],
		[0.1, 2, 3],
		[1, 3, 4],
	],
	root_quat: [
		[0, 0, 0, 1],
		[0, 0, 0, -1],
		[0, 1, 0, 0],
	],
	joint_vel: [
		[1, 0],
		[2, 0],
		[3, 1],
	],
	contacts: [[0], [1], [0]],
	contact_names: ["toe"],
};
const { clip, input } = prepare("test.json", fields, model, new Map());
it("samples uneven timestamps, SLERPs and holds contact events across FPS conversions", () => {
	for (const from of [30, 50, 60, 100, 120])
		for (const to of [30, 50, 60, 100, 120]) {
			const c = resample(resample(clip, model, from), model, to);
			expect(c.rows).toHaveLength(to + 1);
			expect(c.rows.at(-1)).toEqual(clip.rows.at(-1));
			expect(c.times[to]).toBe(1);
			expect(Math.hypot(...c.rows[to / 2].slice(3, 7))).toBeCloseTo(1);
			expect(Math.abs(c.rows[to / 2][7])).toBeGreaterThan(3);
			expect(c.contacts?.values[to / 2]).toEqual([1]);
			expect(c.velocity?.[to / 2][0]).toBeCloseTo(2 + 1 / 3);
		}
	expect(resample(clip, model, 100).rows[25][0]).toBe(0.1);
	expect(summary(input, true).notes.join()).toContain("无关节名");
	expect(() => resample(clip, model, 300000)).toThrow();
});
it("roundtrips coordinate and joint-order changes and sanitizes duplicate paths", () => {
	for (const ext of ["json", "npz", "csv"]) {
		const result = convertBatch(clip, model, {
			fps: 30,
			ext,
			alphabetic: true,
			up: ext === "csv" ? "Z" : "Y",
		});
		const data =
			typeof result === "string"
				? ext === "csv"
					? csvData(result)
					: JSON.parse(result)
				: numpy(result, true);
		expect(data.joint_names).toEqual(["a", "z"]);
		const c = prepare(`converted.${ext}`, data, model, new Map()).clip;
		expect(c.rows[30]).toEqual(clip.rows[2]);
		if (ext !== "csv") expect(c.velocity?.at(-1)).toEqual([3, 1]);
	}
	const names = new Set<string>();
	expect(archiveName("../folder/a.csv", "npz", names)).toBe("folder/a.npz");
	expect(archiveName("folder/a.json", "npz", names)).toBe("folder/a_2.npz");
});

it("prefers a matching joint tensor and reports ambiguous inputs and bad timestamps", () => {
	const parsed = prepare(
		"mixed.json",
		{ ...fields, joint_pos: [[1], [2], [3]], dof_pos: fields.joint_pos },
		model,
		new Map(),
	);
	expect(parsed.input.applied.joint).toBe("dof_pos");
	expect(summary(parsed.input, false).notes.join()).toContain(
		"Multiple candidates",
	);
	expect(() =>
		prepare("bad.json", { ...fields, time: [0, 1, 1] }, model, new Map()),
	).toThrow(/time · #2/);
});
it("keeps contact values and edit masks at exact sample boundaries", () => {
	const times = Array.from({ length: 262 }, (_, i) => i / 120);
	const contacts = {
		names: ["toe"],
		values: times.map((_, i) => [i % 2]),
		edited: times.map((_, i) => i % 3 === 0),
	};
	const original = {
		...clip,
		times,
		fps: 120,
		rows: times.map((_, i) => [i, ...clip.rows[0].slice(1)]),
		contacts,
		velocity: undefined,
	};
	const same = resample(original, model, 120);
	expect(same.contacts).toEqual(contacts);
	expect(same.rows).toEqual(original.rows);
	const doubled = resample(original, model, 240);
	expect(doubled.contacts?.values).toEqual(
		doubled.times.map((_, i) => contacts.values[Math.floor(i / 2)]),
	);
	expect(resample(doubled, model, 120).contacts).toEqual(contacts);
});

it("preserves explicit wheel turns and repeated short-arc resampling", () => {
	const sample = (a: number, b: number) =>
		prepare(
			"wheel.json",
			{
				fps: 1,
				angle_unit: "deg",
				joint_pos: [
					[a, 0],
					[b, 0],
				],
			},
			model,
			new Map(),
		).clip;
	for (const [a, b] of [
		[0, 720],
		[360, 0],
		[0, -720],
	]) {
		const rows = resample(sample(a, b), model, 30).rows;
		for (const [i, row] of rows.entries())
			expect(row[7]).toBeCloseTo(((a + ((b - a) * i) / 30) * Math.PI) / 180, 9);
	}
	const wrapped = resample(resample(sample(179, -179), model, 30), model, 120);
	for (const row of wrapped.rows) expect(Math.abs(row[7])).toBeGreaterThan(3.1);
});
