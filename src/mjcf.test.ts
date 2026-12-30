import {
	BufferGeometry,
	Group,
	Mesh,
	MeshPhongMaterial,
	MeshStandardMaterial,
	Texture,
	Vector3,
} from "three";
import { expect, it } from "vitest";
import { convert, inspect, still } from "./motion";
import { edit } from "./motion/editor";
import { prepare } from "./motion/settings";
import {
	applyMimicRow,
	hasEmbeddedMaterial,
	type Link,
	mimicDependents,
	pose,
	type Robot,
} from "./robot";
import { mirror } from "./studio/clips";
import { chainFor, solve } from "./studio/ik";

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

it("evaluates URDF mimic joints in rest pose, edits, IK, and unmapped motion clips", () => {
	const root = new Group();
	const n1 = new Group();
	const n2 = new Group();
	const n3 = new Group();
	n2.position.set(1, 0, 0);
	n3.position.set(1, 0, 0);
	root.add(n1);
	n1.add(n2);
	n2.add(n3);
	const joints = [
		{
			name: "l1",
			parent: "",
			node: n1,
			axis: new Vector3(0, 0, 1),
			joint: "master",
			index: 7,
			min: 0,
			max: 1,
			type: "revolute",
		},
		{
			name: "l2",
			parent: "l1",
			node: n2,
			axis: new Vector3(0, 0, 1),
			joint: "mid",
			index: 8,
			min: 0,
			max: 1.5,
			type: "revolute",
			mimic: { joint: "master", multiplier: 1.6, offset: 0.1 },
		},
		{
			name: "l3",
			parent: "l2",
			node: n3,
			axis: new Vector3(0, 0, 1),
			joint: "tip",
			index: 9,
			min: 0,
			max: 2,
			type: "revolute",
			mimic: { joint: "mid", multiplier: 1, offset: 0.2 },
		},
	] as Link[];
	const robot = {
		root,
		rest: [0, 0, 0, 0, 0, 0, 1, 0, 0, 0],
		links: joints,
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
	// Intermediate mimic joint clamps before propagating to downstream dependents.
	const clamped = mimicDependents(robot, new Map([[7, 1.0]]));
	expect(clamped.map((d) => [d.joint.joint, +d.value.toFixed(4)])).toEqual([
		["mid", 1.5],
		["tip", 1.7],
	]);

	// Only the center frame reaches the intermediate joint's limit.
	const base = still(robot);
	base.rows = Array.from({ length: 5 }, () => robot.rest.slice());
	const blended = edit(
		base,
		2,
		[{ index: 7, value: 1 }],
		{ before: 1, after: 1, mode: "Linear" },
		robot,
	);
	for (const i of [1, 3]) {
		expect(blended.rows[i][7]).toBeCloseTo(0.5);
		expect(blended.rows[i][8]).toBeCloseTo(0.9);
		expect(blended.rows[i][9]).toBeCloseTo(1.1);
	}
	expect(blended.rows[2][8]).toBeCloseTo(1.5);
	expect(blended.rows[2][9]).toBeCloseTo(1.7);
	expect(base.rows[2]).toEqual(robot.rest);

	// IK drives only independent master joints and preserves mimic constraints.
	expect(chainFor(robot, joints[2]).map((j) => j.joint)).toEqual(["master"]);
	const solved = solve(
		robot,
		robot.rest,
		joints[2],
		[new Vector3(0.5, 0, 0)],
		[new Vector3(0.5, 1.5, 0)],
		10,
	);
	expect(solved.row[8]).toBeCloseTo(
		Math.min(1.5, 1.6 * solved.row[7] + 0.1),
		6,
	);
	expect(solved.row[9]).toBeCloseTo(Math.min(2, solved.row[8] + 0.2), 6);

	// Motion clip only supplies the active master joint; unmapped mimic joints follow.
	const data = { joint_names: ["master"], joint_pos: [[0.5], [1.0]] };
	const clip = convert(
		"grip.json",
		data,
		robot,
		inspect(data, robot),
		[0, -1, -1],
	);
	expect(clip.rows[0].slice(7)).toEqual([0.5, 0.9, 1.1]);
	// Clamped to mid.max = 1.5 when master = 1.0 -> mid = 1.5, tip = 1.7
	expect(clip.rows[1].slice(7).map((n) => +n.toFixed(4))).toEqual([
		1, 1.5, 1.7,
	]);
});

it("preserves embedded DAE/GLB materials while allowing URDF colors on bare meshes", () => {
	const bareDae = new Mesh(new BufferGeometry(), new MeshPhongMaterial());
	expect(hasEmbeddedMaterial(bareDae, "part.dae")).toBe(false);

	const fallbackMat = new MeshStandardMaterial({ color: 0xc3c4c5 });
	fallbackMat.userData.defaultMaterial = true;
	expect(
		hasEmbeddedMaterial(
			new Mesh(new BufferGeometry(), fallbackMat),
			"part.dae",
		),
	).toBe(false);

	const textured = new Mesh(
		new BufferGeometry(),
		new MeshStandardMaterial({ map: new Texture() }),
	);
	expect(hasEmbeddedMaterial(textured, "part.dae")).toBe(true);
	expect(hasEmbeddedMaterial(textured, "part.stl")).toBe(false);

	const named = new Mesh(
		new BufferGeometry(),
		new MeshPhongMaterial({ name: "carbon" }),
	);
	expect(hasEmbeddedMaterial(named, "arm.glb")).toBe(true);
});

it("solves IK accurately for negative-multiplier mimic siblings and mirrors MJCF reference offsets", () => {
	// Sibling parallel gripper: right_finger mimics left_finger with multiplier -1 along Y
	const root = new Group();
	const leftNode = new Group();
	const rightNode = new Group();
	root.add(leftNode, rightNode);
	const joints = [
		{
			name: "left_finger",
			parent: "",
			node: leftNode,
			axis: new Vector3(0, 1, 0),
			joint: "left_finger",
			index: 7,
			min: 0,
			max: 0.1,
			type: "prismatic",
		},
		{
			name: "right_finger",
			parent: "",
			node: rightNode,
			axis: new Vector3(0, 1, 0),
			joint: "right_finger",
			index: 8,
			min: -0.1,
			max: 0,
			type: "prismatic",
			mimic: { joint: "left_finger", multiplier: -1, offset: 0 },
		},
	] as Link[];
	const gripper = {
		root,
		rest: [0, 0, 0, 0, 0, 0, 1, 0.02, -0.02],
		links: joints,
		joints,
	} as Robot;
	// Pulling right_finger toward y = -0.08 must open left_finger to +0.08 (and right_finger to -0.08)
	const res = solve(
		gripper,
		gripper.rest,
		joints[1],
		[new Vector3()],
		[new Vector3(0, -0.08, 0)],
		15,
	);
	expect(res.row[7]).toBeCloseTo(0.08, 4);
	expect(res.row[8]).toBeCloseTo(-0.08, 4);

	// Mirror with MJCF reference offsets reflects around each joint's reference
	const mRoot = new Group();
	const lBase = new Group(),
		rBase = new Group();
	lBase.position.set(0, 0.2, 0);
	rBase.position.set(0, -0.2, 0);
	const lNode = new Group(),
		rNode = new Group();
	lBase.add(lNode);
	rBase.add(rNode);
	mRoot.add(lBase, rBase);
	const mJoints = [
		{
			name: "left_arm",
			parent: "",
			node: lNode,
			axis: new Vector3(0, 1, 0),
			joint: "left_arm",
			index: 7,
			reference: 0.5,
			min: -2,
			max: 2,
			type: "revolute",
		},
		{
			name: "right_arm",
			parent: "",
			node: rNode,
			axis: new Vector3(0, 1, 0),
			joint: "right_arm",
			index: 8,
			reference: -0.5,
			min: -2,
			max: 2,
			type: "revolute",
		},
	] as Link[];
	const mBot = {
		root: mRoot,
		rest: [0, 0, 0, 0, 0, 0, 1, 0.5, -0.5],
		links: mJoints,
		joints: mJoints,
	} as Robot;
	const mirrored = mirror(
		{
			name: "ref",
			fps: 30,
			times: [0],
			tracks: [],
			source: "test",
			rows: [[0, 0, 0, 0, 0, 0, 1, 0.8, -0.6]],
		},
		mBot,
	);
	// left_arm displacement +0.3 -> right_arm ref -0.5 + 0.3 = -0.2; right_arm disp -0.1 -> left_arm ref 0.5 - 0.1 = 0.4
	expect(mirrored.rows[0][7]).toBeCloseTo(0.4, 5);
	expect(mirrored.rows[0][8]).toBeCloseTo(-0.2, 5);
});
