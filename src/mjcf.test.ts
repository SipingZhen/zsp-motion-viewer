import { Group, Vector3 } from "three";
import { expect, it } from "vitest";
import { convert, inspect } from "./motion";
import { prepare } from "./motion/settings";
import {
	applyMimicRow,
	mimicDependents,
	pose,
	type Link,
	type Robot,
} from "./robot";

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

it("evaluates URDF mimic joints in rest pose, edits, and unmapped motion clips", () => {
	const joints = [
		{ joint: "master", index: 7, min: 0, max: 1, type: "revolute" },
		{
			joint: "mid",
			index: 8,
			min: 0,
			max: 1.5,
			type: "revolute",
			mimic: { joint: "master", multiplier: 1.6, offset: 0.1 },
		},
		{
			joint: "tip",
			index: 9,
			min: 0,
			max: 2,
			type: "revolute",
			mimic: { joint: "mid", multiplier: 1, offset: 0.2 },
		},
	] as Link[];
	const robot = {
		rest: [0, 0, 0, 0, 0, 0, 1, 0, 0, 0],
		joints,
	} as Robot;
	applyMimicRow(robot, robot.rest);
	expect(robot.rest[8]).toBeCloseTo(0.1);
	expect(robot.rest[9]).toBeCloseTo(0.3);

	const deps = mimicDependents(robot, new Map([[7, 0.5]]));
	expect(deps.map((d) => [d.joint.joint, +d.value.toFixed(4)])).toEqual([
		["mid", 0.9],
		["tip", 1.1],
	]);

	// Motion clip only supplies the active master joint; unmapped mimic joints follow.
	const data = { joint_names: ["master"], joint_pos: [[0.5], [1.0]] };
	const clip = convert("grip.json", data, robot, inspect(data, robot), [
		0,
		-1,
		-1,
	]);
	expect(clip.rows[0].slice(7)).toEqual([0.5, 0.9, 1.1]);
	// Clamped to mid.max = 1.5 when master = 1.0 -> mid = 1.5, tip = 1.7
	expect(clip.rows[1].slice(7).map((n) => +n.toFixed(4))).toEqual([
		1, 1.5, 1.7,
	]);
});
