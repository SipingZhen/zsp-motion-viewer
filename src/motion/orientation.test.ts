import { expect, it } from "vitest";
import { buildSmplHuman, convertSmplMotion } from "../human";
import { inspect, validateClip } from "../motion";
import { pose, type Robot } from "../robot";
import { csvData } from "./adapters";
import { parseBvh, readBvhSkeleton, retargetBvhToSmpl } from "./bvh";
import { prepare } from "./settings";

it("reads BONES-SEED G1 as a named, degree-based trajectory with a frame index", () => {
	const names = Array.from({ length: 29 }, (_, i) => `axis${i}_joint`);
	const robot = {
		rest: [0, 0, 0, 0, 0, 0, 1, ...names.map(() => 0)],
		joints: names.map((joint, i) => ({
			joint,
			index: 7 + i,
			type: "revolute",
		})),
	} as Robot;
	const headers = [
		"Frame",
		"root_translateX",
		"root_translateY",
		"root_translateZ",
		"root_rotateX",
		"root_rotateY",
		"root_rotateZ",
		...names.map((k) => `${k}_dof`).reverse(),
	];
	const data = csvData(
		[
			headers,
			[0, 10, 0, 80, 0, 0, 90, ...names.map((_, i) => i)],
			[1, 20, 0, 81, 0, 0, 0, ...names.map(() => 0)],
		]
			.map((r) => r.join(","))
			.join("\n"),
	);
	const { clip, input } = prepare("g1.csv", data, robot, new Map());
	expect(input.unused).toEqual([]);
	expect(clip.fps).toBe(120);
	expect(clip.rows[0].slice(0, 3)).toEqual([0.1, 0, 0.8]);
	expect(clip.rows[0][5]).toBeCloseTo(Math.SQRT1_2);
	expect(clip.rows[0][7]).toBeCloseTo((28 * Math.PI) / 180);
	expect(clip.rows[1][0]).toBeCloseTo(0.2);
});

it("uses quaternion precision to distinguish ambiguous OmniRetarget positions", () => {
	const r = { joints: [] } as unknown as Robot;
	const qpos = [
		[1, 0, 0, 0, 0.6, 0, 0.79],
		[1, 0, 0, 0, 0.6, 0, 0.81],
	];
	expect(inspect({ qpos }, r).packedOrder).toBe("quat-pos");
	expect(inspect({ qpos, packed_order: "pos-quat" }, r).packedOrder).toBe(
		"pos-quat",
	);
	expect(inspect({ qpos: [[1, 0, 0, 0, 0, 0, 1]] }, r).packedOrder).toBe(
		"pos-quat",
	);
});

it("keeps AMASS lying poses horizontal and uses the whole sequence for unknown SMPL data", () => {
	const human = buildSmplHuman();
	const flat = Array(156).fill(0);
	const standing = flat.slice();
	standing[0] = Math.PI / 2;
	const d = {
		poses: [flat, flat],
		trans: [
			[1, 2, 0.1],
			[1, 2, 0.2],
		],
		mocap_framerate: 120,
	};
	const lying = convertSmplMotion("test.npz", d, human);
	expect(lying.rows[0].slice(0, 7)).toEqual([1, 2, 0.1, 0, 0, 0, 1]);
	expect(
		convertSmplMotion("y.npz", { ...d, up_axis: "Y" }, human).rows[0][2],
	).toBe(2);
	const rise = convertSmplMotion(
		"rise.npz",
		{ poses: [flat, standing, standing], trans: [...d.trans, [1, 2, 0.9]] },
		human,
	);
	expect(rise.rows.map((r) => r[2])).toEqual([0.1, 0.2, 0.9]);
});

// Zero-angle offsets point along X. The recorded root rotates that local X
// into world Y. A rest-bounds heuristic alone treats the subject as lying down.
for (const wrapped of [false, true]) {
	it(
		wrapped
			? "composes scene Root and translated SOMA Hips"
			: "reads a LAFAN1 absolute root only once",
		() => {
			const rotation = "Zrotation Yrotation Xrotation";
			const channels = `CHANNELS 6 Xposition Yposition Zposition ${rotation}`;
			const joint = (name: string, offset: string, child = "") =>
				`JOINT ${name}\n{\nOFFSET ${offset}\nCHANNELS 3 ${rotation}\n${child}\n}`;
			const header = wrapped
				? `ROOT Root\n{\nOFFSET 0 0 0\n${channels}\nJOINT Hips`
				: "ROOT Hips";
			const frame = (x: number) =>
				`${wrapped ? "100 0 0 0 0 0 " : ""}${x} 90 300 90 0 90 ${"0 ".repeat(12)}`;
			const text = `HIERARCHY
${header}
{
OFFSET ${wrapped ? "0 100 0" : "20 90 300"}
${channels}
${joint("Spine", "10 0 0", joint("Head", "55 0 0"))}
${joint("LeftUpLeg", "0 0 10")}
${joint("RightUpLeg", "0 0 -10")}
}
${wrapped ? "}" : ""}
MOTION
Frames: 2
Frame Time: 0.033333
${frame(20)}
${frame(30)}`;
			const { robot, clip } = parseBvh("sample.bvh", text);
			expect(clip.rows[0][0]).toBeCloseTo(wrapped ? 1.2 : 0.2);
			expect(clip.rows[1][0] - clip.rows[0][0]).toBeCloseTo(0.1);
			expect(clip.rows[0][1]).toBeCloseTo(-3);
			expect(clip.rows[0][2]).toBeCloseTo(0.9);
			validateClip(clip, readBvhSkeleton("copy", robot.bvhHierarchy ?? ""));
			const human = buildSmplHuman();
			const skin = retargetBvhToSmpl(robot, clip, human);
			for (const [r, c] of [
				[robot, clip],
				[human, skin],
			] as const) {
				pose(r, c.rows[0]);
				const head = r.links.find((l) => l.name.toLowerCase() === "head");
				expect(head?.node.matrixWorld.elements[14]).toBeGreaterThan(
					c.rows[0][2] + 0.5,
				);
			}
		},
	);
}
