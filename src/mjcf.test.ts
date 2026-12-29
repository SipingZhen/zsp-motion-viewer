import { Group, Vector3 } from "three";
import { expect, it } from "vitest";
import { prepare } from "./motion/settings";
import { pose, type Robot } from "./robot";

it("rotates around the MJCF joint anchor relative to its reference coordinate", () => {
	const root = new Group();
	const node = new Group();
	root.add(node);
	const pivot = new Vector3(0.25, 0, 0);
	const robot = {
		root,
		joints: [
			{ node, pivot, reference: 0.2, axis: new Vector3(0, 0, 1), index: 7 },
		],
	} as Robot;
	const row = [0, 0, 1, 0, 0, 0, 1, 0.2];
	pose(robot, row);
	expect(node.position.length()).toBeCloseTo(0);
	row[7] += Math.PI / 2;
	pose(robot, row);
	expect(node.position.x).toBeCloseTo(0.25);
	expect(node.position.y).toBeCloseTo(-0.25);
	expect(
		node.localToWorld(pivot.clone()).distanceTo(new Vector3(0.25, 0, 1)),
	).toBeCloseTo(0);
});

it("converts MuJoCo ball quaternions while retaining the free root and scalar joints", () => {
	const robot = {
		format: "mjcf",
		rest: [0, 0, 0, 0, 0, 0, 1, 0, 0, 0, 0],
		joints: ["z", "y", "x", undefined].map((eulerAxis, i) => ({
			joint: eulerAxis ?? "slide",
			index: 7 + i,
			eulerAxis,
			type: eulerAxis ? "continuous" : "prismatic",
		})),
	} as Robot;
	const load = (row: number[]) =>
		prepare("move.json", { qpos: [row, row] }, robot, new Map()).clip.rows[0];
	const q = Math.SQRT1_2;
	const row = load([2, 3, 4, 1, 0, 0, 0, q, 0, 0, q, 0.13]);
	expect(row.slice(0, 7)).toEqual([2, 3, 4, 0, 0, 0, 1]);
	expect(row[7]).toBeCloseTo(Math.PI / 2);
	expect(row[10]).toBeCloseTo(0.13);
	expect(() => load([0, 0, 0, 0, 0.1])).toThrow(/quaternion/);
});
