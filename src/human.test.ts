import * as T from "three";
import { expect, it } from "vitest";
import {
	buildSmplDemoClip,
	buildSmplHuman,
	clearSmplNeutral,
	convertSmplMotion,
	DEFAULT_HUMAN_NAME,
	isSmplHumanData,
	loadDefaultSmplNeutral,
} from "./human";
import { isOfficialSmplModelFile } from "./humanMesh";
import { normalizeFields } from "./motion/adapters";
import { buildBvhDemoText, parseBvh, retargetBvhToSmpl } from "./motion/bvh";
import { numpy } from "./motion/numpy";
import { pose } from "./robot";

it("builds an upright articulated SMPL human model and biomechanically valid walk demo", () => {
	const human = buildSmplHuman();
	expect(human.joints.length).toBe(23 * 3);
	expect(human.rest[2]).toBeGreaterThan(0.8);
	expect(human.rest[2]).toBeLessThan(1.1);
	const demo = buildSmplDemoClip(human);
	expect(demo.rows.length).toBe(240);
	expect(demo.fps).toBe(60);

	// 1. Character walks forward along -Y
	expect(demo.rows[239][1]).toBeLessThan(-2.5);

	// 2. Knee bends during swing (frame 0, phi=0) and stays nearly straight in mid-stance (phi=pi, ~frame 33)
	const lKneeIdx =
		human.joints.find((j) => j.joint === "left_knee_x")?.index ?? -1;
	expect(demo.rows[0][lKneeIdx]).toBeGreaterThan(0.65);
	expect(demo.rows[33][lKneeIdx]).toBeLessThan(0.2);

	// 3. Opposite arm-leg counter-swing: when left ankle is ahead of pelvis (-Y), left wrist is behind (+Y)
	const framePeak = 17; // phi ≈ pi/2 (left heel-strike forward)
	pose(human, demo.rows[framePeak]);
	const pY =
		human.links
			.find((l) => l.name === "pelvis")
			?.node.getWorldPosition(new T.Vector3()).y ?? 0;
	const lAnkleY =
		human.links
			.find((l) => l.name === "left_ankle")
			?.node.getWorldPosition(new T.Vector3()).y ?? 0;
	const lWristY =
		human.links
			.find((l) => l.name === "left_wrist")
			?.node.getWorldPosition(new T.Vector3()).y ?? 0;
	expect(lAnkleY).toBeLessThan(pY - 0.1); // left leg forward (-Y)
	expect(lWristY).toBeGreaterThan(pY); // left arm swung backward (+Y)
});

it("detects and converts AMASS SMPL-H (Z-up 156D poses) and Y-up SMPL/SONIC data", () => {
	const human = buildSmplHuman();
	// 1. AMASS SMPL-H: 156D poses with root_orient = (+pi/2, 0, 0) already Z-up
	const row0 = Array(156).fill(0);
	row0[0] = Math.PI / 2; // root_orient Z-up
	row0[4 * 3] = 0.5; // left_knee x-axis bend
	const amass = {
		mocap_framerate: 120,
		trans: [
			[1.0, 2.0, 0.92],
			[1.1, 2.0, 0.95],
		],
		poses: [row0, row0],
		betas: Array(16).fill(0),
	};
	expect(isSmplHumanData(amass)).toBe(true);
	const clipA = convertSmplMotion("walk.npz", amass, human);
	expect(clipA.fps).toBe(120);
	expect(clipA.rows[0].slice(0, 3)).toEqual([1.0, 2.0, 0.92]);
	// Verify left_knee_x channel received ~0.5 rad
	const kneeX = human.joints.find((j) => j.joint === "left_knee_x");
	expect(kneeX).toBeDefined();
	if (kneeX) expect(clipA.rows[0][kneeX.index]).toBeCloseTo(0.5, 4);

	// 2. Raw Y-up SMPL / SONIC (root_orient = [0,0,0], trans Y=0.95) -> auto-converted to Z-up!
	const sonic = {
		fps: 30,
		root_orient: [
			[0, 0, 0],
			[0, 0, 0],
		],
		pose_body: [Array(63).fill(0), Array(63).fill(0)],
		trans: [
			[0.5, 0.95, 1.2],
			[0.5, 0.98, 1.5],
		],
	};
	expect(isSmplHumanData(sonic)).toBe(true);
	const clipS = convertSmplMotion("sonic.npz", sonic, human);
	// Y-up (0.5, 0.95, 1.2) -> Z-up (0.5, -1.2, 0.95)
	expect(clipS.rows[0][0]).toBeCloseTo(0.5, 5);
	expect(clipS.rows[0][1]).toBeCloseTo(-1.2, 5);
	expect(clipS.rows[0][2]).toBeCloseTo(0.95, 5);
	// Head should be above pelvis in world Z!
	pose(human, clipS.rows[0]);
	const pelvisZ = human.links
		.find((l) => l.name === "pelvis")
		?.node.getWorldPosition(new T.Vector3()).z;
	const headZ = human.links
		.find((l) => l.name === "head")
		?.node.getWorldPosition(new T.Vector3()).z;
	expect(headZ).toBeGreaterThan((pelvisZ ?? 0) + 0.5);

	// Robot motion should NOT be mistaken for SMPL human
	expect(
		isSmplHumanData({
			joint_pos: [Array(29).fill(0)],
			root_pos: [[0, 0, 0.8]],
			root_quat: [[0, 0, 0, 1]],
		}),
	).toBe(false);
});

it("parses LAFAN1-style Y-up cm BVH into an upright Z-up articulated human", () => {
	const bvh = `HIERARCHY
ROOT Hips
{
	OFFSET 0.0 0.0 0.0
	CHANNELS 6 Xposition Yposition Zposition Zrotation Yrotation Xrotation
	JOINT Spine
	{
		OFFSET 0.0 50.0 0.0
		CHANNELS 3 Zrotation Yrotation Xrotation
		JOINT Head
		{
			OFFSET 0.0 40.0 0.0
			CHANNELS 3 Zrotation Yrotation Xrotation
			End Site
			{
				OFFSET 0.0 20.0 0.0
			}
		}
	}
	JOINT LeftLeg
	{
		OFFSET 10.0 -80.0 0.0
		CHANNELS 3 Zrotation Yrotation Xrotation
		End Site
		{
			OFFSET 0.0 -10.0 0.0
		}
	}
}
MOTION
Frames: 2
Frame Time: 0.0333333
0.0 90.0 10.0 0.0 0.0 0.0 0.0 0.0 0.0 0.0 0.0 0.0 0.0 0.0 30.0
5.0 95.0 20.0 0.0 0.0 0.0 0.0 0.0 0.0 0.0 0.0 0.0 0.0 0.0 45.0
`;
	const { robot, clip } = parseBvh("walk1_subject1.bvh", bvh);
	expect(clip.rows.length).toBe(2);
	expect(clip.fps).toBeCloseTo(30, 2);
	// cm -> m AND Y-up (0, 90, 10) -> Z-up (0, -0.1, 0.9)
	expect(clip.rows[0][0]).toBeCloseTo(0, 4);
	expect(clip.rows[0][1]).toBeCloseTo(-0.1, 4);
	expect(clip.rows[0][2]).toBeCloseTo(0.9, 4);
	// LeftLeg_x should be 30 deg -> pi/6 on frame 0 and 45 deg -> pi/4 on frame 1
	const legX = robot.joints.find((j) => j.joint === "LeftLeg_x");
	expect(legX).toBeDefined();
	if (legX) {
		expect(clip.rows[0][legX.index]).toBeCloseTo(Math.PI / 6, 4);
		expect(clip.rows[1][legX.index]).toBeCloseTo(Math.PI / 4, 4);
	}
	// Head world Z must be above Hips world Z
	pose(robot, clip.rows[0]);
	const hipsZ = robot.links
		.find((l) => l.name === "Hips")
		?.node.getWorldPosition(new T.Vector3()).z;
	const headZ = robot.links
		.find((l) => l.name === "Head")
		?.node.getWorldPosition(new T.Vector3()).z;
	expect(headZ).toBeGreaterThan((hipsZ ?? 0) + 0.7);
});

it("handles SONIC / BONES-SEED style BVH with ZXY channels and finger joints", () => {
	const bvh = `HIERARCHY
ROOT Hips
{
	OFFSET 0.0 0.0 0.0
	CHANNELS 6 Xposition Yposition Zposition Zrotation Xrotation Yrotation
	JOINT LeftHand
	{
		OFFSET 50.0 10.0 0.0
		CHANNELS 3 Zrotation Xrotation Yrotation
		JOINT LeftHandIndex1
		{
			OFFSET 6.0 0.0 0.0
			CHANNELS 3 Zrotation Xrotation Yrotation
			End Site
			{
				OFFSET 3.0 0.0 0.0
			}
		}
	}
	JOINT Head
	{
		OFFSET 0.0 80.0 0.0
		CHANNELS 3 Zrotation Xrotation Yrotation
		End Site
		{
			OFFSET 0.0 20.0 0.0
		}
	}
}
MOTION
Frames: 1
Frame Time: 0.0166667
0.0 95.0 0.0 0.0 0.0 0.0 0.0 0.0 0.0 45.0 0.0 0.0 0.0 0.0 0.0
`;
	const { robot, clip } = parseBvh("sonic_sample.bvh", bvh);
	expect(clip.fps).toBeCloseTo(60, 1);
	expect(robot.joints.some((j) => j.joint === "LeftHandIndex1_z")).toBe(true);
	const idxZ = robot.joints.find((j) => j.joint === "LeftHandIndex1_z");
	if (idxZ) expect(clip.rows[0][idxZ.index]).toBeCloseTo(Math.PI / 4, 4);
});

it("supports AIST++, Motion-X 322D, HumanML3D 263D, and 3D joint-position human datasets", () => {
	const human = buildSmplHuman();

	// 1. AIST++ with smpl_scaling
	const aist = {
		smpl_poses: [Array(72).fill(0), Array(72).fill(0)],
		smpl_trans: [
			[0, 93, 0],
			[93, 93, 0],
		],
		smpl_scaling: [93],
	};
	expect(isSmplHumanData(aist)).toBe(true);
	const clipAist = convertSmplMotion("gBR_sBM.pkl", aist, human);
	expect(clipAist.fps).toBe(60);
	expect(clipAist.rows[1][0]).toBeCloseTo(1.0, 4);
	expect(clipAist.rows[1][2]).toBeCloseTo(1.0, 4);

	// 2. Motion-X 322D .npy
	const mx = Array(322).fill(0);
	mx[309] = 0.2;
	mx[310] = 0.9;
	mx[311] = -0.3;
	const mxFields = { motion: [mx, mx] };
	expect(isSmplHumanData(mxFields)).toBe(true);
	const clipMx = convertSmplMotion("motionx.npy", mxFields, human);
	expect(clipMx.rows[0][0]).toBeCloseTo(0.2, 4);
	expect(clipMx.rows[0][2]).toBeCloseTo(0.9, 4);

	// 3. HumanML3D 263D new_joint_vecs .npy
	const hml = Array(263).fill(0);
	hml[3] = 0.92; // root Y
	// joint 15 (head = local index 14 -> offset 4 + 14*3 = 46) at (0, 1.65, 0)
	hml[46 + 1] = 1.65;
	// left_hip (local 0 -> offset 4) at (+0.1, 0.85, 0), right_hip (local 1 -> offset 7) at (-0.1, 0.85, 0)
	hml[4] = 0.1;
	hml[5] = 0.85;
	hml[7] = -0.1;
	hml[8] = 0.85;
	// spine1 (local 2 -> offset 10) at (0, 1.05, 0)
	hml[11] = 1.05;
	const hmlFields = { motion: [hml, hml] };
	expect(isSmplHumanData(hmlFields)).toBe(true);
	const clipHml = convertSmplMotion("000001.npy", hmlFields, human);
	expect(clipHml.fps).toBe(20);
	expect(clipHml.rows[0][2]).toBeCloseTo(0.92, 4);

	// 4. Human3.6M (T, 17, 3) in mm (Y-up)
	const h36mRow = Array(51).fill(0);
	h36mRow[1] = 950; // pelvis Y = 950mm
	h36mRow[1 * 3] = -100;
	h36mRow[1 * 3 + 1] = 900; // right_hip
	h36mRow[4 * 3] = 100;
	h36mRow[4 * 3 + 1] = 900; // left_hip
	h36mRow[7 * 3 + 1] = 1100; // spine
	h36mRow[10 * 3 + 1] = 1700; // head
	const h36mFields = {
		motion: [h36mRow, h36mRow],
		__shapes: { motion: [2, 17, 3] },
	};
	expect(isSmplHumanData(h36mFields)).toBe(true);
	const clipH36m = convertSmplMotion("h36m.npy", h36mFields, human);
	expect(clipH36m.rows[0][2]).toBeCloseTo(0.95, 3);
});

it("loads bundled CC0 public/human/neutral_human.npz as upright SMPL T-pose SkinnedMesh", async () => {
	const fsMod = "node:fs/promises";
	const { readFile } = (await import(fsMod)) as {
		readFile: (p: string) => Promise<Uint8Array>;
	};
	const raw = await readFile("public/human/neutral_human.npz");
	const fields = normalizeFields(numpy(new Uint8Array(raw), true));
	expect(isOfficialSmplModelFile(fields)).toBe(true);
	const human = buildSmplHuman(DEFAULT_HUMAN_NAME, fields);
	expect(human.name).toContain("CC0");
	expect(human.joints.length).toBe(23 * 3);
	expect(human.rest[2]).toBeGreaterThan(0.8);
	expect(human.rest[2]).toBeLessThan(1.05);
	pose(human, human.rest);
	const pelvisZ = human.links
		.find((l) => l.name === "pelvis")
		?.node.getWorldPosition(new T.Vector3()).z;
	const headZ = human.links
		.find((l) => l.name === "head")
		?.node.getWorldPosition(new T.Vector3()).z;
	expect(headZ).toBeGreaterThan((pelvisZ ?? 0) + 0.55);
	// Verify SkinnedMesh vertex count and symmetric bounds
	let skinned: T.SkinnedMesh | undefined;
	human.root.traverse((o) => {
		if (o instanceof T.SkinnedMesh) skinned = o;
	});
	expect(skinned).toBeDefined();
	expect(skinned?.geometry.attributes.position.count).toBeGreaterThan(10000);
	const box = new T.Box3().setFromObject(human.root);
	expect(box.max.z - box.min.z).toBeGreaterThan(1.55);
	expect(box.max.z - box.min.z).toBeLessThan(1.8);
});

it("retargets LAFAN1/Mixamo BVH clips onto the skinned SMPL human", () => {
	const bvh = `HIERARCHY
ROOT Hips
{
	OFFSET 0.0 0.0 0.0
	CHANNELS 6 Xposition Yposition Zposition Zrotation Yrotation Xrotation
	JOINT Spine
	{
		OFFSET 0.0 20.0 0.0
		CHANNELS 3 Zrotation Yrotation Xrotation
		JOINT Head
		{
			OFFSET 0.0 50.0 0.0
			CHANNELS 3 Zrotation Yrotation Xrotation
			End Site
			{
				OFFSET 0.0 20.0 0.0
			}
		}
		JOINT LeftArm
		{
			OFFSET 18.0 30.0 0.0
			CHANNELS 3 Zrotation Yrotation Xrotation
			JOINT LeftForeArm
			{
				OFFSET 28.0 0.0 0.0
				CHANNELS 3 Zrotation Yrotation Xrotation
				End Site
				{
					OFFSET 25.0 0.0 0.0
				}
			}
		}
		JOINT RightArm
		{
			OFFSET -18.0 30.0 0.0
			CHANNELS 3 Zrotation Yrotation Xrotation
			JOINT RightForeArm
			{
				OFFSET -28.0 0.0 0.0
				CHANNELS 3 Zrotation Yrotation Xrotation
				End Site
				{
					OFFSET -25.0 0.0 0.0
				}
			}
		}
	}
	JOINT LeftUpLeg
	{
		OFFSET 10.0 -5.0 0.0
		CHANNELS 3 Zrotation Yrotation Xrotation
		JOINT LeftLeg
		{
			OFFSET 0.0 -42.0 0.0
			CHANNELS 3 Zrotation Yrotation Xrotation
			End Site
			{
				OFFSET 0.0 -42.0 0.0
			}
		}
	}
	JOINT RightUpLeg
	{
		OFFSET -10.0 -5.0 0.0
		CHANNELS 3 Zrotation Yrotation Xrotation
		JOINT RightLeg
		{
			OFFSET 0.0 -42.0 0.0
			CHANNELS 3 Zrotation Yrotation Xrotation
			End Site
			{
				OFFSET 0.0 -42.0 0.0
			}
		}
	}
}
MOTION
Frames: 2
Frame Time: 0.0333333
0.0 90.0 0.0 0.0 0.0 0.0 0.0 0.0 0.0 0.0 0.0 0.0 0.0 0.0 0.0 0.0 0.0 0.0 0.0 0.0 0.0 0.0 0.0 0.0 0.0 0.0 0.0 0.0 0.0 0.0 0.0 0.0 0.0 0.0 0.0 0.0
0.0 90.0 10.0 0.0 0.0 0.0 0.0 0.0 0.0 0.0 0.0 0.0 -60.0 0.0 0.0 0.0 0.0 0.0 0.0 0.0 0.0 0.0 0.0 0.0 0.0 0.0 0.0 0.0 0.0 45.0 0.0 0.0 0.0 0.0 0.0 0.0
`;
	const { robot: bvhBot, clip: bvhClip } = parseBvh("test_lafan.bvh", bvh);
	const smpl = buildSmplHuman();
	const skinned = retargetBvhToSmpl(bvhBot, bvhClip, smpl);
	expect(skinned.rows.length).toBe(2);
	expect(skinned.rows[0].length).toBe(smpl.rest.length);
	// Frame 1: LeftArm rotated -60 deg around Z -> world arm points -60 deg below +X (exact after rest-pose alignment)
	pose(smpl, skinned.rows[1]);
	const shP = smpl.links
		.find((l) => l.name === "left_shoulder")
		?.node.getWorldPosition(new T.Vector3());
	const elP = smpl.links
		.find((l) => l.name === "left_elbow")
		?.node.getWorldPosition(new T.Vector3());
	expect(shP).toBeDefined();
	expect(elP).toBeDefined();
	if (shP && elP) {
		const armDir = elP.clone().sub(shP).normalize();
		expect(Math.atan2(armDir.z, armDir.x)).toBeCloseTo(-Math.PI / 3, 3);
	}
	// Frame 1: LeftLeg rotated +45 deg around X -> SMPL left_knee_x ≈ +pi/4
	const lKnX = smpl.joints.find((j) => j.joint === "left_knee_x")?.index ?? -1;
	expect(skinned.rows[1][lKnX]).toBeCloseTo(Math.PI / 4, 2);
	// Root moved forward along -Y
	expect(skinned.rows[1][1]).toBeLessThan(-0.08);
});

it("builds a valid default BVH walking demo that plays in both skeleton and skinned modes", () => {
	const text = buildBvhDemoText();
	const { robot: skel, clip: skelClip } = parseBvh("walk_demo.bvh", text);
	expect(skelClip.rows.length).toBe(240);
	expect(skelClip.fps).toBeCloseTo(60, 1);
	// Walks smoothly forward along -Y in Z-up world
	expect(skelClip.rows[239][1]).toBeLessThan(-2.5);
	// Swing knee bends at frame 0, straight in mid-stance around frame 33
	const lKneeIdx =
		skel.joints.find((j) => j.joint === "LeftLeg_x")?.index ?? -1;
	expect(skelClip.rows[0][lKneeIdx]).toBeGreaterThan(0.65);
	expect(skelClip.rows[33][lKneeIdx]).toBeLessThan(0.2);

	// Retargets cleanly onto skinned SMPL human with opposite arm-leg counter-swing
	const smpl = buildSmplHuman();
	const skinned = retargetBvhToSmpl(skel, skelClip, smpl);
	expect(skinned.rows.length).toBe(240);
	pose(smpl, skinned.rows[17]);
	const pY =
		smpl.links
			.find((l) => l.name === "pelvis")
			?.node.getWorldPosition(new T.Vector3()).y ?? 0;
	const lAnkleY =
		smpl.links
			.find((l) => l.name === "left_ankle")
			?.node.getWorldPosition(new T.Vector3()).y ?? 0;
	const lWristY =
		smpl.links
			.find((l) => l.name === "left_wrist")
			?.node.getWorldPosition(new T.Vector3()).y ?? 0;
	expect(lAnkleY).toBeLessThan(pY - 0.1);
	expect(lWristY).toBeGreaterThan(pY);
});

it("loads only the bundled CC0 human over HTTP without probing public smpl/ paths", async () => {
	const fsMod = "node:fs/promises";
	const { readFile } = (await import(fsMod)) as {
		readFile: (p: string) => Promise<Uint8Array>;
	};
	const raw = await readFile("public/human/neutral_human.npz");
	const requested: string[] = [];
	const origFetch = globalThis.fetch;
	await clearSmplNeutral();
	globalThis.fetch = (async (input: RequestInfo | URL) => {
		const url = String(input);
		requested.push(url);
		if (url.endsWith("human/neutral_human.npz"))
			return new Response(new Uint8Array(raw), {
				status: 200,
				headers: { "content-type": "application/octet-stream" },
			});
		return new Response(null, { status: 404 });
	}) as typeof fetch;
	try {
		const loaded = await loadDefaultSmplNeutral();
		expect(requested).toEqual(["/human/neutral_human.npz"]);
		expect(loaded?.name).toBe(DEFAULT_HUMAN_NAME);
		expect(loaded?.custom).toBe(false);
	} finally {
		globalThis.fetch = origFetch;
		await clearSmplNeutral();
	}
});
