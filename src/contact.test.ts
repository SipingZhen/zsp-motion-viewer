import * as T from "three";
import { expect, it } from "vitest";
import {
	applyContactVisuals,
	detectContacts,
	originalColorHex,
} from "./contact";
import { buildSmplHuman } from "./human";
import { buildBvhDemoText, parseBvh } from "./motion/bvh";
import { pose } from "./robot";
import { links, object, primitive } from "./view";

it("detects ground, object, and self contacts cleanly on BVH skeleton without rest-pose false positives", () => {
	const { robot, clip } = parseBvh("walk_demo.bvh", buildBvhDemoText());
	const robotItems = links(robot);

	// 1. At rest pose: feet touch ground, ZERO false-positive self-contacts
	pose(robot, robot.rest);
	const restSummary = detectContacts(robot, robotItems, robot.rest);
	expect(restSummary.ground).toBeGreaterThan(0);
	expect(restSummary.self).toBe(0);
	expect(restSummary.object).toBe(0);

	// 2. Place a box directly touching the left hand -> object contact detected
	const leftHand = robot.links.find((l) => l.name === "LeftHand");
	expect(leftHand).toBeDefined();
	const handPos =
		leftHand?.node.getWorldPosition(new T.Vector3()) ?? new T.Vector3();
	const box = object("TestBox", primitive(false));
	box.body.position.copy(handPos);
	box.body.updateMatrixWorld(true);
	const objSummary = detectContacts(robot, [...robotItems, box], robot.rest);
	expect(objSummary.object).toBeGreaterThan(0);
	expect(objSummary.byItem.get(box)).toBe("object");

	// 3. Pose left arm inward into torso/hip -> self-contact detected
	const crossRow = robot.rest.slice();
	const lArmZ = robot.joints.find((j) => j.joint === "LeftArm_z")?.index ?? -1;
	const lElbZ =
		robot.joints.find((j) => j.joint === "LeftForeArm_z")?.index ?? -1;
	crossRow[lArmZ] = -1.65;
	crossRow[lElbZ] = -0.8;
	pose(robot, crossRow);
	const selfSummary = detectContacts(robot, robotItems, crossRow);
	expect(selfSummary.self).toBeGreaterThan(0);

	// 4. Material tinting applies and restores cleanly when toggled off
	const markers = new T.Group();
	const mat = (box.geometry as T.Mesh).material as T.MeshStandardMaterial;
	const origHex = mat.color.getHex();
	applyContactVisuals(
		robot,
		[...robotItems, box],
		undefined,
		objSummary,
		markers,
	);
	expect(mat.color.getHex()).not.toBe(origHex);
	expect(markers.children.some((c) => c.visible)).toBe(true);
	applyContactVisuals(
		robot,
		[...robotItems, box],
		undefined,
		undefined,
		markers,
	);
	expect(mat.color.getHex()).toBe(origHex);
	expect(markers.children.every((c) => !c.visible)).toBe(true);
	void clip;
});

it("highlights individual limbs via vertex colors on SMPL SkinnedMesh human", () => {
	const human = buildSmplHuman();
	const items = links(human);
	pose(human, human.rest);
	const summary = detectContacts(human, items, human.rest);
	// Feet touch ground (bones 7/8/10/11), head (bone 15) does NOT
	expect(summary.ground).toBeGreaterThan(0);
	expect(summary.self).toBe(0);
	expect(summary.byBone.get(15)).toBeUndefined();
	expect(
		summary.byBone.get(10) === "ground" ||
			summary.byBone.get(7) === "ground" ||
			summary.byBone.get(11) === "ground",
	).toBe(true);

	const markers = new T.Group();
	applyContactVisuals(human, items, undefined, summary, markers);
	let skinned: T.SkinnedMesh | undefined;
	human.root.traverse((o) => {
		if (o instanceof T.SkinnedMesh) skinned = o;
	});
	expect(skinned?.geometry.attributes.color).toBeDefined();
	const arr = skinned?.geometry.attributes.color.array as Float32Array;
	// Some vertices tinted green (r < 0.9), some untouched white (r === 1)
	let tinted = 0;
	let white = 0;
	for (let i = 0; i < arr.length; i += 3) {
		if (arr[i] < 0.9) tinted++;
		else if (arr[i] === 1 && arr[i + 1] === 1 && arr[i + 2] === 1) white++;
	}
	expect(tinted).toBeGreaterThan(10);
	expect(white).toBeGreaterThan(100);

	// Turning off restores all vertex colors back to pure white (1, 1, 1)
	applyContactVisuals(human, items, undefined, undefined, markers);
	for (let i = 0; i < arr.length; i++) expect(arr[i]).toBe(1);
});

it("never bakes selection emissive into savedMats, preserves originalColorHex, and skips hidden objects", () => {
	const { robot } = parseBvh("walk_demo.bvh", buildBvhDemoText());
	const robotItems = links(robot);
	pose(robot, robot.rest);

	const hand = robot.links.find((l) => l.name === "LeftHand");
	const handPos =
		hand?.node.getWorldPosition(new T.Vector3()) ?? new T.Vector3();
	const box = object("SelectedBox", primitive(false));
	box.body.position.copy(handPos);
	box.body.updateMatrixWorld(true);
	const mat = (box.geometry as T.Mesh).material as T.MeshStandardMaterial;
	const baseHex = mat.color.getHex();
	// Simulate selection highlight already applied before enabling Contacts.
	mat.emissive.setHex(0x163962);

	const markers = new T.Group();
	const summary = detectContacts(robot, [...robotItems, box], robot.rest);
	expect(summary.object).toBeGreaterThan(0);
	applyContactVisuals(robot, [...robotItems, box], box, summary, markers);
	expect(originalColorHex(mat)).toBe(baseHex);
	// Deselect and turn off Contacts: emissive must return to 0, not 0x163962.
	applyContactVisuals(
		robot,
		[...robotItems, box],
		undefined,
		undefined,
		markers,
	);
	expect(mat.emissive.getHex()).toBe(0);
	expect(mat.color.getHex()).toBe(baseHex);

	// Hiding geometry (as App visibility toggle does) must suppress contacts.
	const wrapped = new T.Group();
	wrapped.add(primitive(false));
	const hiddenBox = object("HiddenBox", wrapped);
	hiddenBox.body.position.copy(handPos);
	hiddenBox.body.updateMatrixWorld(true);
	hiddenBox.geometry.visible = false;
	const hiddenSummary = detectContacts(
		robot,
		[...robotItems, hiddenBox],
		robot.rest,
	);
	expect(hiddenSummary.object).toBe(0);
});
