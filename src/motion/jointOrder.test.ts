import { Group, Vector3 } from "three";
import { expect, it } from "vitest";
import type { Link, Robot } from "../robot";
import { jsonData } from "./adapters";
import { prepare, sourceMap } from "./settings";

function rig(...names: string[]) {
	const root = new Group();
	const joints = names.map((joint, i) => {
		const node = new Group();
		root.add(node);
		return {
			joint,
			node,
			index: 7 + i,
			depth: 1,
			type: "revolute",
			axis: new Vector3(0, 0, 1),
			min: -2,
			max: 2,
		} as Link;
	});
	return {
		root,
		joints,
		links: [...joints],
		rest: [0, 0, 0, 0, 0, 0, 1, ...names.map(() => 0)],
	} as Robot;
}

it("uses limits in viewer units, while explicit joint names and manual maps take precedence", () => {
	const robot = rig("a", "b");
	robot.joints[0].max = 0;
	robot.joints[1].min = 0;
	const data = {
		angle_unit: "deg",
		joint_pos: [[60, -30]],
		joint_vel: [[2, 1]],
	};
	const { input, clip } = prepare("angles", data, robot, new Map());
	expect(sourceMap(input, robot)).toEqual([1, 0]);
	expect(clip.rows[0][7]).toBeCloseTo(-Math.PI / 6);
	expect(clip.velocity?.[0][0]).toBeCloseTo(Math.PI / 180);
	const named = prepare(
		"named",
		jsonData({ JointNames: ["a", "b"], ...data }),
		robot,
		new Map(),
	);
	expect(sourceMap(named.input, robot)).toEqual([0, 1]);
	const manual = prepare("manual", data, robot, new Map(), {
		options: input.applied,
		map: [0, 1],
	});
	expect(manual.clip.rows).toEqual(named.clip.rows);
});

it("retains model order on ties or when no order fits, and supports breadth-first data", () => {
	const robot = rig("hip", "knee", "shoulder");
	robot.joints[1].depth = 2;
	robot.joints[1].min = 0;
	robot.joints[2].max = 0.5;
	const order = (row: number[]) =>
		sourceMap(
			prepare("test", { joint_pos: [row] }, robot, new Map()).input,
			robot,
		);
	expect(order([0, 0.2, 0.4])).toEqual([0, 1, 2]);
	expect(order([0, -1, -1])).toEqual([0, 1, 2]);
	expect(order([0, -1, 1])).toEqual([0, 2, 1]);
});

it("checks AMP key positions without posing the live robot or breaking ambiguous ties", () => {
	const robot = rig("L_arm", "R_arm", "L_leg", "R_leg");
	const knee = robot.joints[2].node;
	const foot = new Group();
	foot.position.x = 1;
	knee.add(foot);
	robot.links.push({ node: foot } as Link);
	knee.rotation.z = 0.25;
	const fields = (key: number[]) =>
		jsonData({
			FrameDuration: 0.02,
			KeyPosNames: ["foot"],
			Frames: [[0, 0, 1, 0, 0, 0, 1, 0, Math.PI / 2, 0, 0, ...key]],
		});
	const order = (key: number[]) =>
		sourceMap(prepare("test", fields(key), robot, new Map()).input, robot);
	expect(order([0, 1, 0])).toEqual([0, 2, 1, 3]);
	expect(order([0, 0, 0])).toEqual([0, 1, 2, 3]);
	expect(knee.rotation.z).toBeCloseTo(0.25);
	expect(knee.parent).toBe(robot.root);
});

it("recognizes extra AMP channels on a reduced rig only with corroborating velocities", () => {
	const robot = rig("L_leg", "R_leg");
	robot.joints[0].min = 0;
	robot.joints[1].max = 0;
	const root = [0, 0, 1, 0, 0, 0, 1];
	const keyPositionsAndRootVelocity = new Array(12).fill(0);
	const frames = Array.from({ length: 16 }, (_, i) => [
		...root,
		-1,
		0.2 + i * 0.01,
		-1,
		-0.2 - i * 0.01,
		...keyPositionsAndRootVelocity,
		0,
		1,
		0,
		-1,
		1,
	]);
	const read = (Frames: number[][]) =>
		prepare("test", jsonData({ FrameDuration: 0.01, Frames }), robot, new Map())
			.input;
	expect(sourceMap(read(frames), robot)).toEqual([1, 3]);
	// With two viable subsets, do not guess which arms to skip.
	const ambiguous = frames.map((row) => [
		...row.slice(0, 9),
		1,
		...row.slice(10),
	]);
	expect(sourceMap(read(ambiguous), robot)).toEqual([0, 1]);
	expect(read(frames).unused).toEqual(["Column 1", "Column 3"]);
	expect(
		read(frames.map((row) => [...row.slice(0, -5), 0, 0, 0, 0, 1])).applied
			.ampCount,
	).toBe(2);
});

it("prefers a configured order to heuristics but keeps named and manually mapped columns", () => {
	const robot = rig("waist", "left", "right");
	const config = ["left", "right", "waist"];
	const data = { joint_pos: [[1, 2, 0]], joint_vel: [[3, 4, 5]] };
	const auto = prepare("test", data, robot, new Map(), undefined, config);
	expect(auto.clip.rows[0].slice(7)).toEqual([0, 1, 2]);
	expect(auto.clip.velocity?.[0]).toEqual([5, 3, 4]);
	const named = prepare(
		"test",
		jsonData({ ...data, JointNames: ["right", "left", "waist"] }),
		robot,
		new Map(),
		undefined,
		config,
	);
	expect(named.clip.rows[0].slice(7)).toEqual([0, 2, 1]);
	const manual = prepare(
		"test",
		data,
		robot,
		new Map(),
		{ options: auto.input.applied, map: [0, 1, 2] },
		config,
	);
	expect(manual.clip.rows[0].slice(7)).toEqual([1, 2, 0]);
});

it("compares Python and model orders before trying other permutations", () => {
	const robot = rig("hip", "knee", "shoulder");
	robot.joints[1].depth = 2;
	robot.joints[1].min = 0;
	robot.joints[2].max = 0.5;
	const config = ["knee", "hip", "shoulder"];
	const order = (row: number[]) =>
		sourceMap(
			prepare("test", { joint_pos: [row] }, robot, new Map(), undefined, config)
				.input,
			robot,
		);
	expect(order([0.1, 0.2, 0.3])).toEqual([1, 0, 2]); // both fit
	expect(order([1, -1, 0])).toEqual([1, 0, 2]); // only Python fits
	expect(order([-1, 1, 0])).toEqual([0, 1, 2]); // only model fits
	expect(order([0, -1, 1])).toEqual([0, 2, 1]); // only breadth first fits
	expect(order([-1, -1, -1])).toEqual([0, 1, 2]); // no clear winner
	robot.joints[1].depth = 1;
	expect(order([1, -1, 0.55])).toEqual([1, 0, 2]); // small outlier vs large violations
	expect(order([-0.8, -1, 0])).toEqual([0, 1, 2]); // similarly poor fits
});
