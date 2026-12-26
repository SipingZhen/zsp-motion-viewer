import * as T from "three";
import { addSegmentMesh, addSphereMesh, SMPL_JOINTS } from "../human";
import type { Clip } from "../motion";
import { channels } from "./swap";
import { lowest, pose, type Link, type Robot } from "../robot";

type BvhNode = {
	name: string;
	offset: [number, number, number];
	channels: string[];
	children: BvhNode[];
	endOffset?: [number, number, number];
};

function parseHierarchy(lines: string[]) {
	let i = 0;
	function parseNode(): BvhNode {
		const header = lines[i++].trim();
		const name = header.replace(/^(ROOT|JOINT)\s+/i, "").trim();
		if (lines[i]?.trim() === "{") i++;
		const node: BvhNode = {
			name,
			offset: [0, 0, 0],
			channels: [],
			children: [],
		};
		while (i < lines.length) {
			const line = lines[i].trim();
			if (!line) {
				i++;
				continue;
			}
			if (line === "}") {
				i++;
				break;
			}
			if (/^OFFSET\b/i.test(line)) {
				const nums = line.split(/\s+/).slice(1).map(Number);
				node.offset = [nums[0] || 0, nums[1] || 0, nums[2] || 0];
				i++;
			} else if (/^CHANNELS\b/i.test(line)) {
				const parts = line.split(/\s+/);
				const count = Number(parts[1]) || 0;
				node.channels = parts.slice(2, 2 + count);
				i++;
			} else if (/^JOINT\b/i.test(line)) {
				node.children.push(parseNode());
			} else if (/^End\s+Site\b/i.test(line)) {
				i++;
				if (lines[i]?.trim() === "{") i++;
				while (i < lines.length && lines[i].trim() !== "}") {
					const sub = lines[i].trim();
					if (/^OFFSET\b/i.test(sub)) {
						const nums = sub.split(/\s+/).slice(1).map(Number);
						node.endOffset = [nums[0] || 0, nums[1] || 0, nums[2] || 0];
					}
					i++;
				}
				if (lines[i]?.trim() === "}") i++;
			} else {
				i++;
			}
		}
		return node;
	}
	while (i < lines.length && !/^ROOT\b/i.test(lines[i].trim())) i++;
	if (i >= lines.length) throw Error("Invalid BVH: missing ROOT");
	const root = parseNode();
	return { root, nextIndex: i };
}

function makeHelpers(axis: T.Vector3) {
	const frame = new T.AxesHelper(0.08);
	const arrow = new T.ArrowHelper(axis, new T.Vector3(), 0.11, 0xffb052);
	frame.visible = arrow.visible = false;
	for (const helper of [frame, arrow])
		helper.traverse((o) => {
			if (o instanceof T.Mesh || o instanceof T.Line) {
				o.material.depthTest = false;
				o.material.transparent = true;
				o.material.depthWrite = false;
				o.renderOrder = 92;
			}
		});
	return { frame, arrow };
}

function channelQuat(channels: string[], values: number[], offset: number) {
	const q = new T.Quaternion();
	const qStep = new T.Quaternion();
	const deg = Math.PI / 180;
	for (let k = 0; k < channels.length; k++) {
		const ch = channels[k];
		const v = (values[offset + k] || 0) * deg;
		if (ch === "Xrotation") {
			qStep.setFromAxisAngle(new T.Vector3(1, 0, 0), v);
			q.multiply(qStep);
		} else if (ch === "Yrotation") {
			qStep.setFromAxisAngle(new T.Vector3(0, 1, 0), v);
			q.multiply(qStep);
		} else if (ch === "Zrotation") {
			qStep.setFromAxisAngle(new T.Vector3(0, 0, 1), v);
			q.multiply(qStep);
		}
	}
	return q.normalize();
}

function channelPos(
	channels: string[],
	values: number[],
	offset: number,
	scale: number,
	baseOffset: [number, number, number],
): [number, number, number] {
	let x = baseOffset[0] * scale,
		y = baseOffset[1] * scale,
		z = baseOffset[2] * scale;
	for (let k = 0; k < channels.length; k++) {
		const ch = channels[k];
		const v = (values[offset + k] || 0) * scale;
		if (ch === "Xposition") x += v;
		else if (ch === "Yposition") y += v;
		else if (ch === "Zposition") z += v;
	}
	return [x, y, z];
}

// JSON/NPZ exports store just the hierarchy. Their frames are already in
// viewer coordinates and must not pass through BVH conversion a second time.
export function readBvhSkeleton(name: string, hierarchy: string) {
	const lines = hierarchy.split(/\r?\n/);
	const { root, nextIndex } = parseHierarchy(lines);
	return buildSkeleton(name, lines, root, nextIndex).robot;
}

function buildSkeleton(name: string, lines: string[], bvhRoot: BvhNode, nextIndex: number) {
	// Measure rest skeleton bounds to infer cm/mm -> m scaling and Y-up vs Z-up.
	const box = new T.Box3();
	function measureRest(node: BvhNode, acc: T.Vector3) {
		const p = acc.clone().add(new T.Vector3(...node.offset));
		box.expandByPoint(p);
		if (node.endOffset)
			box.expandByPoint(p.clone().add(new T.Vector3(...node.endOffset)));
		for (const c of node.children) measureRest(c, p);
	}
	measureRest(bvhRoot, new T.Vector3());
	const size = box.getSize(new T.Vector3());
	const maxSpan = Math.max(size.x, size.y, size.z);
	const scale = maxSpan > 400 ? 0.001 : maxSpan > 4 ? 0.01 : 1;
	const isYUp = size.y >= size.z;

	// Build articulated human Robot directly from BVH hierarchy
	const rootGroup = new T.Group();
	const links: Link[] = [];
	const joints: Link[] = [];
	const channelBindings: {
		node: BvhNode;
		channelOffset: number;
		jointIndex: number; // -1 for root
	}[] = [];

	const axes3: { suffix: string; vec: T.Vector3 }[] = [
		{ suffix: "z", vec: new T.Vector3(0, 0, 1) },
		{ suffix: "y", vec: new T.Vector3(0, 1, 0) },
		{ suffix: "x", vec: new T.Vector3(1, 0, 0) },
	];

	let chCursor = 0;
	const usedNames = new Set<string>();
	function uniqueName(raw: string) {
		let candidate = raw || "joint";
		let k = 2;
		while (usedNames.has(candidate)) candidate = `${raw}_${k++}`;
		usedNames.add(candidate);
		return candidate;
	}

	function buildTree(
		bvh: BvhNode,
		parentNode: T.Group,
		parentVisual: T.Group | undefined,
		parentName: string,
		depth: number,
		isRoot: boolean,
	) {
		const chOffset = chCursor;
		chCursor += bvh.channels.length;
		const cleanName = uniqueName(bvh.name);
		const offVec = new T.Vector3(...bvh.offset).multiplyScalar(scale);

		if (isRoot) {
			const node = new T.Group();
			const visual = new T.Group();
			const collision = new T.Group();
			collision.visible = false;
			const { frame, arrow } = makeHelpers(new T.Vector3(0, 1, 0));
			node.add(visual, collision, frame, arrow);
			parentNode.add(node);
			addSphereMesh(visual, 0.09, undefined, [1.2, 0.85, 0.9]);
			links.push({
				name: cleanName,
				joint: "",
				type: "root",
				parent: "",
				depth: 0,
				index: -1,
				axis: new T.Vector3(0, 1, 0),
				min: -Infinity,
				max: Infinity,
				node,
				visual,
				collision,
				frame,
				arrow,
			});
			channelBindings.push({ node: bvh, channelOffset: chOffset, jointIndex: -1 });
			for (const c of bvh.children)
				buildTree(c, node, visual, cleanName, 1, false);
			return;
		}

		if (parentVisual) {
			const lower = cleanName.toLowerCase();
			const boneLen = offVec.length();
			const isFinger =
				/thumb|index|middle|ring|pinky|finger|carpal|metacarpal|phalan/.test(
					lower,
				);
			const isTorso = /spine|chest|torso|neck/.test(lower);
			const baseR = isFinger
				? Math.min(0.011, Math.max(0.004, boneLen * 0.28))
				: isTorso
					? 0.08
					: /foot|toe|hand/.test(lower)
						? Math.min(0.025, Math.max(0.01, boneLen * 0.28))
						: Math.min(0.042, Math.max(0.015, boneLen * 0.22));
			addSegmentMesh(parentVisual, offVec, baseR * 1.1, baseR * 0.9);
		}

		const base = new T.Group();
		base.position.copy(offVec);
		parentNode.add(base);

		const startJointIndex = 7 + joints.length;
		let curParent: T.Group = base;
		let curParentName = parentName;
		let lastNode = base;
		let lastVisual: T.Group | undefined;
		let lastDepth = depth;

		for (let ai = 0; ai < axes3.length; ai++) {
			const { suffix, vec } = axes3[ai];
			const isLast = ai === axes3.length - 1;
			const node = new T.Group();
			const visual = new T.Group();
			const collision = new T.Group();
			collision.visible = false;
			const { frame, arrow } = makeHelpers(vec);
			node.add(visual, collision, frame, arrow);
			curParent.add(node);

			const linkName = isLast ? cleanName : `${cleanName}_${suffix}`;
			const jointName = `${cleanName}_${suffix}`;
			if (isLast) {
				const lower = cleanName.toLowerCase();
				const isFinger =
					/thumb|index|middle|ring|pinky|finger|carpal|metacarpal|phalan/.test(
						lower,
					);
				if (/head/.test(lower)) {
					const endVec = bvh.endOffset
						? new T.Vector3(...bvh.endOffset).multiplyScalar(scale)
						: undefined;
					const headCenter: [number, number, number] = endVec
						? [endVec.x * 0.48, endVec.y * 0.48, endVec.z * 0.48]
						: [0, 0.08, 0];
					addSphereMesh(visual, 0.092, undefined, [0.9, 1.12, 0.96], headCenter);
				} else if (isFinger) {
					addSphereMesh(visual, 0.008);
				} else {
					addSphereMesh(
						visual,
						/hip|shoulder|spine|chest/.test(lower) ? 0.045 : 0.032,
					);
				}
				if (bvh.endOffset && !/head/.test(lower)) {
					const endVec = new T.Vector3(...bvh.endOffset).multiplyScalar(scale);
					const endR = isFinger
						? Math.min(0.009, Math.max(0.0035, endVec.length() * 0.25))
						: Math.min(0.03, Math.max(0.01, endVec.length() * 0.25));
					addSegmentMesh(visual, endVec, endR, endR * 0.75);
				}
			}

			const l: Link = {
				name: linkName,
				joint: jointName,
				type: "revolute",
				parent: curParentName,
				depth: depth + ai,
				index: 7 + joints.length,
				axis: vec.clone(),
				min: -Math.PI,
				max: Math.PI,
				node,
				visual,
				collision,
				frame,
				arrow,
			};
			links.push(l);
			joints.push(l);
			curParent = node;
			curParentName = linkName;
			lastNode = node;
			lastVisual = visual;
			lastDepth = l.depth;
		}
		channelBindings.push({
			node: bvh,
			channelOffset: chOffset,
			jointIndex: startJointIndex,
		});
		for (const c of bvh.children)
			buildTree(c, lastNode, lastVisual, cleanName, lastDepth + 1, false);
	}

	buildTree(bvhRoot, rootGroup, undefined, "", 0, true);

	const yToZ = new T.Quaternion().setFromAxisAngle(
		new T.Vector3(1, 0, 0),
		Math.PI / 2,
	);
	const restQuat = isYUp ? yToZ : new T.Quaternion();
	const rest = [
		0,
		0,
		0,
		restQuat.x,
		restQuat.y,
		restQuat.z,
		restQuat.w,
		...joints.map(() => 0),
	];
	const robot: Robot = {
		name: `BVH Human (${name.split("/").pop() || name})`,
		root: rootGroup,
		links,
		joints,
		rest,
		warnings: [],
		files: new Map(),
		path: `bvh://${name}`,
		bvhHierarchy: lines.slice(0, nextIndex).map(l => l.trim()).filter(Boolean).join("\n"),
		inertials: [],
		usedMeshes: new Set(),
	};
	pose(robot, rest);
	const low = Math.min(...links.map((l) => lowest(l.visual)));
	if (Number.isFinite(low)) rest[2] = -low;
	pose(robot, rest);

	return { robot, channelBindings, scale, isYUp, yToZ };
}

export function parseBvh(
	name: string,
	text: string,
): { robot: Robot; clip: Clip } {
	const lines = text.split(/\r?\n/);
	const { root: bvhRoot, nextIndex } = parseHierarchy(lines);

	// Locate MOTION header
	let i = nextIndex;
	while (i < lines.length && !/^MOTION\b/i.test(lines[i].trim())) i++;
	if (i >= lines.length) throw Error("Invalid BVH: missing MOTION section");
	i++;
	let frameCount = 0;
	let frameTime = 1 / 30;
	while (i < lines.length) {
		const line = lines[i].trim();
		if (!line) {
			i++;
			continue;
		}
		const fm = line.match(/^Frames:\s*(\d+)/i);
		if (fm) {
			frameCount = Number(fm[1]);
			i++;
			continue;
		}
		const tm = line.match(/^Frame\s+Time:\s*([0-9eE.+-]+)/i);
		if (tm) {
			const dt = Number(tm[1]);
			if (Number.isFinite(dt) && dt > 0) frameTime = dt;
			i++;
			continue;
		}
		break;
	}

	const rawFrames: number[][] = [];
	for (; i < lines.length; i++) {
		const line = lines[i].trim();
		if (!line) continue;
		const nums = line.split(/\s+/).map(Number);
		if (nums.every(Number.isFinite)) rawFrames.push(nums);
	}
	if (!rawFrames.length) throw Error("BVH contains no motion frames");
	if (frameCount > 0 && rawFrames.length > frameCount)
		rawFrames.length = frameCount;

	const { robot, channelBindings, scale, isYUp, yToZ } =
		buildSkeleton(name, lines, bvhRoot, nextIndex);
	const { rest } = robot;
	const fps = 1 / frameTime;
	const euler = new T.Euler(0, 0, 0, "ZYX");
	const times = rawFrames.map((_, idx) => idx * frameTime);
	const rows = rawFrames.map((vals) => {
		const row = rest.slice();
		for (const b of channelBindings) {
			if (b.jointIndex < 0) {
				const [px, py, pz] = channelPos(
					b.node.channels,
					vals,
					b.channelOffset,
					scale,
					b.node.offset,
				);
				if (isYUp) {
					row[0] = px;
					row[1] = -pz;
					row[2] = py;
				} else {
					row[0] = px;
					row[1] = py;
					row[2] = pz;
				}
				const q = channelQuat(b.node.channels, vals, b.channelOffset);
				if (isYUp) q.premultiply(yToZ);
				q.normalize().toArray(row, 3);
			} else {
				const q = channelQuat(b.node.channels, vals, b.channelOffset);
				euler.setFromQuaternion(q, "ZYX");
				row[b.jointIndex] = euler.z;
				row[b.jointIndex + 1] = euler.y;
				row[b.jointIndex + 2] = euler.x;
			}
		}
		return row;
	});

	const clip: Clip = {
		order: channels(robot),
		name: name.split("/").pop() || name,
		rows,
		fps,
		times,
		tracks: [],
		source: `BVH · ${Math.round(fps)} FPS · ${isYUp ? "Y-up → Z-up" : "Z-up"}${scale === 0.01 ? " · cm → m" : ""}`,
	};
	return { robot, clip };
}

function normJointName(raw: string): string {
	return raw
		.toLowerCase()
		.replace(/^.*:/, "")
		.replace(/^bip01[\s_-]*/, "")
		.replace(/[^a-z0-9]/g, "");
}

function matchBvhLinksToSmpl(bvhRobot: Robot): Map<string, Link> {
	// Collect primary bone links (excluding intermediate _z / _y Euler helper links)
	const candidates: { link: Link; norm: string }[] = [];
	for (const l of bvhRobot.links) {
		if (l.type === "root" || !/_(z|y)$/.test(l.name)) {
			candidates.push({ link: l, norm: normJointName(l.name) });
		}
	}
	const hasArm = candidates.some((c) =>
		/^(left|l)(upper)?arm$|^lhumerus$/.test(c.norm),
	);
	const hasBareSpine = candidates.some((c) => c.norm === "spine");
	const hasAnkle = candidates.some((c) => /^(left|l)ankle$/.test(c.norm));
	const hasWrist = candidates.some((c) => /^(left|l)wrist$/.test(c.norm));

	const patterns: [string, RegExp[]][] = [
		["pelvis", [/^hips?$/, /^pelvis$/, /^root$/]],
		[
			"left_hip",
			[/^leftupleg$/, /^lhip$/, /^lefthip$/, /^lthigh$/, /^leftthigh$/, /^lfemur$/],
		],
		[
			"right_hip",
			[/^rightupleg$/, /^rhip$/, /^righthip$/, /^rthigh$/, /^rightthigh$/, /^rfemur$/],
		],
		[
			"left_knee",
			[/^leftleg$/, /^lknee$/, /^leftknee$/, /^lshin$/, /^leftshin$/, /^leftcalf$/, /^ltibia$/],
		],
		[
			"right_knee",
			[/^rightleg$/, /^rknee$/, /^rightknee$/, /^rshin$/, /^rightshin$/, /^rightcalf$/, /^rtibia$/],
		],
		[
			"left_ankle",
			hasAnkle
				? [/^leftankle$/, /^lankle$/]
				: [/^leftfoot$/, /^lfoot$/, /^leftankle$/, /^lankle$/],
		],
		[
			"right_ankle",
			hasAnkle
				? [/^rightankle$/, /^rankle$/]
				: [/^rightfoot$/, /^rfoot$/, /^rightankle$/, /^rankle$/],
		],
		[
			"left_foot",
			hasAnkle
				? [/^leftfoot$/, /^lfoot$/, /^lefttoebase$/, /^lefttoe$/, /^ltoe$/]
				: [/^lefttoebase$/, /^lefttoe$/, /^ltoe$/, /^ltoes$/],
		],
		[
			"right_foot",
			hasAnkle
				? [/^rightfoot$/, /^rfoot$/, /^righttoebase$/, /^righttoe$/, /^rtoe$/]
				: [/^righttoebase$/, /^righttoe$/, /^rtoe$/, /^rtoes$/],
		],
		[
			"spine1",
			hasBareSpine
				? [/^spine$/, /^abdomen$/, /^lowerback$/, /^waist$/]
				: [/^spine1$/, /^spine0$/, /^abdomen$/, /^lowerback$/],
		],
		[
			"spine2",
			hasBareSpine
				? [/^spine1$/, /^chest$/, /^upperback$/, /^thorax$/]
				: [/^spine2$/, /^chest$/, /^upperback$/, /^thorax$/],
		],
		[
			"spine3",
			hasBareSpine
				? [/^spine2$/, /^spine3$/, /^upperchest$/, /^chest2$/]
				: [/^spine3$/, /^upperchest$/, /^chest2$/],
		],
		["neck", [/^neck$/, /^neck1$/, /^lowerneck$/]],
		["head", [/^head$/]],
		[
			"left_collar",
			hasArm
				? [/^leftshoulder$/, /^lshoulder$/, /^leftcollar$/, /^lcollar$/, /^leftclavicle$/, /^lclavicle$/]
				: [/^leftcollar$/, /^lcollar$/, /^leftclavicle$/, /^lclavicle$/],
		],
		[
			"right_collar",
			hasArm
				? [/^rightshoulder$/, /^rshoulder$/, /^rightcollar$/, /^rcollar$/, /^rightclavicle$/, /^rclavicle$/]
				: [/^rightcollar$/, /^rcollar$/, /^rightclavicle$/, /^rclavicle$/],
		],
		[
			"left_shoulder",
			hasArm
				? [/^leftarm$/, /^leftupperarm$/, /^larm$/, /^lupperarm$/, /^lhumerus$/]
				: [/^leftshoulder$/, /^lshoulder$/, /^leftarm$/, /^larm$/],
		],
		[
			"right_shoulder",
			hasArm
				? [/^rightarm$/, /^rightupperarm$/, /^rarm$/, /^rupperarm$/, /^rhumerus$/]
				: [/^rightshoulder$/, /^rshoulder$/, /^rightarm$/, /^rarm$/],
		],
		[
			"left_elbow",
			[/^leftforearm$/, /^leftlowerarm$/, /^lforearm$/, /^lelbow$/, /^leftelbow$/, /^lradius$/],
		],
		[
			"right_elbow",
			[/^rightforearm$/, /^rightlowerarm$/, /^rforearm$/, /^relbow$/, /^rightelbow$/, /^rradius$/],
		],
		[
			"left_wrist",
			hasWrist
				? [/^leftwrist$/, /^lwrist$/]
				: [/^lefthand$/, /^lhand$/, /^leftwrist$/, /^lwrist$/],
		],
		[
			"right_wrist",
			hasWrist
				? [/^rightwrist$/, /^rwrist$/]
				: [/^righthand$/, /^rhand$/, /^rightwrist$/, /^rwrist$/],
		],
	];

	const matched = new Map<string, Link>();
	const used = new Set<Link>();
	for (const [smplName, regs] of patterns) {
		for (const re of regs) {
			const hit = candidates.find((c) => !used.has(c.link) && re.test(c.norm));
			if (hit) {
				matched.set(smplName, hit.link);
				used.add(hit.link);
				break;
			}
		}
	}
	if (!matched.has("pelvis") && bvhRobot.links[0]) {
		matched.set("pelvis", bvhRobot.links[0]);
	}
	return matched;
}

const LIMB_CHILD: Record<string, string> = {
	left_hip: "left_knee",
	right_hip: "right_knee",
	left_knee: "left_ankle",
	right_knee: "right_ankle",
	left_shoulder: "left_elbow",
	right_shoulder: "right_elbow",
	left_elbow: "left_wrist",
	right_elbow: "right_wrist",
};

export function retargetBvhToSmpl(
	bvhRobot: Robot,
	bvhClip: Clip,
	smplHuman: Robot,
): Clip {
	const map = matchBvhLinksToSmpl(bvhRobot);
	const smplLinks = SMPL_JOINTS.map((j) =>
		smplHuman.links.find((l) => l.name === j.name),
	);
	const parentIdx = SMPL_JOINTS.map((j) =>
		j.parent ? SMPL_JOINTS.findIndex((p) => p.name === j.parent) : -1,
	);

	// 1. Capture rest world orientations & positions for both skeletons
	pose(bvhRobot, bvhRobot.rest);
	pose(smplHuman, smplHuman.rest);

	const bvhRestQ: (T.Quaternion | undefined)[] = SMPL_JOINTS.map((j) =>
		map.get(j.name)?.node.getWorldQuaternion(new T.Quaternion()),
	);
	const bvhRestInvQ: (T.Quaternion | undefined)[] = bvhRestQ.map((q) =>
		q?.clone().invert(),
	);
	const bvhRestPos: (T.Vector3 | undefined)[] = SMPL_JOINTS.map((j) =>
		map.get(j.name)?.node.getWorldPosition(new T.Vector3()),
	);
	const smplRestQ: T.Quaternion[] = smplLinks.map(
		(l) => l?.node.getWorldQuaternion(new T.Quaternion()) ?? new T.Quaternion(),
	);
	const smplRestPos: T.Vector3[] = smplLinks.map(
		(l) => l?.node.getWorldPosition(new T.Vector3()) ?? new T.Vector3(),
	);

	// Align horizontal facing yaw if BVH rest skeleton faces a different direction than SMPL (+X left)
	const qRestYaw = new T.Quaternion();
	const lRefB = bvhRestPos[16] ?? bvhRestPos[1];
	const rRefB = bvhRestPos[17] ?? bvhRestPos[2];
	if (lRefB && rRefB) {
		const bvhLeft = lRefB.clone().sub(rRefB);
		bvhLeft.z = 0;
		if (bvhLeft.lengthSq() > 1e-4) {
			bvhLeft.normalize();
			const yaw = Math.atan2(bvhLeft.y, bvhLeft.x);
			if (Math.abs(yaw) > 0.25) {
				qRestYaw.setFromAxisAngle(new T.Vector3(0, 0, 1), yaw);
			}
		}
	}

	// Compute per-limb rest pose offset (e.g. if BVH rest is A-pose instead of SMPL T-pose)
	const qPoseDiff: T.Quaternion[] = SMPL_JOINTS.map(() => new T.Quaternion());
	for (let j = 0; j < SMPL_JOINTS.length; j++) {
		const childName = LIMB_CHILD[SMPL_JOINTS[j].name];
		if (!childName) continue;
		const cIdx = SMPL_JOINTS.findIndex((x) => x.name === childName);
		const bP = bvhRestPos[j];
		const bC = bvhRestPos[cIdx];
		if (!bP || !bC) continue;
		const bDir = bC.clone().sub(bP);
		const sDir = smplRestPos[cIdx]
			.clone()
			.sub(smplRestPos[j])
			.applyQuaternion(qRestYaw);
		if (bDir.lengthSq() > 1e-4 && sDir.lengthSq() > 1e-4) {
			bDir.normalize();
			sDir.normalize();
			if (bDir.dot(sDir) > -0.2) {
				qPoseDiff[j].setFromUnitVectors(sDir, bDir);
			}
		}
	}

	// Height scale ratio between SMPL human and BVH skeleton so strides match body proportions
	const bvhPelvisZ = bvhRestPos[0]?.z ?? bvhRobot.rest[2];
	const smplPelvisZ = smplRestPos[0]?.z ?? smplHuman.rest[2];
	const heightScale =
		bvhPelvisZ > 0.3 && smplPelvisZ > 0.3
			? Math.max(0.5, Math.min(1.8, smplPelvisZ / bvhPelvisZ))
			: 1;

	const euler = new T.Euler(0, 0, 0, "ZYX");
	const curQ = new T.Quaternion();
	const deltaQ = new T.Quaternion();
	const localQ = new T.Quaternion();

	const rows = bvhClip.rows.map((bvhRow) => {
		pose(bvhRobot, bvhRow);
		const row = smplHuman.rest.slice();
		row[0] = bvhRow[0] * heightScale;
		row[1] = bvhRow[1] * heightScale;
		row[2] = bvhRow[2] * heightScale;

		const targetWorldQ: T.Quaternion[] = new Array(SMPL_JOINTS.length);
		for (let j = 0; j < SMPL_JOINTS.length; j++) {
			const bLink = map.get(SMPL_JOINTS[j].name);
			const invRest = bvhRestInvQ[j];
			if (bLink && invRest) {
				bLink.node.getWorldQuaternion(curQ);
				deltaQ.copy(curQ).multiply(invRest);
				targetWorldQ[j] = deltaQ
					.clone()
					.multiply(qPoseDiff[j])
					.multiply(qRestYaw)
					.multiply(smplRestQ[j])
					.normalize();
			} else {
				const p = parentIdx[j];
				targetWorldQ[j] =
					p >= 0 && targetWorldQ[p]
						? targetWorldQ[p].clone()
						: qRestYaw.clone().multiply(smplRestQ[j]).normalize();
			}
		}

		// Root quaternion
		targetWorldQ[0].toArray(row, 3);
		// Body joints (indices 1..23 -> channels 7..75)
		for (let j = 1; j < SMPL_JOINTS.length; j++) {
			const p = parentIdx[j];
			localQ
				.copy(targetWorldQ[p])
				.invert()
				.multiply(targetWorldQ[j])
				.normalize();
			euler.setFromQuaternion(localQ, "ZYX");
			const ch = 7 + (j - 1) * 3;
			row[ch] = euler.z;
			row[ch + 1] = euler.y;
			row[ch + 2] = euler.x;
		}
		for (const track of bvhClip.tracks)
			row.push(...bvhRow.slice(track.index, track.index + 7));
		return row;
	});

	pose(bvhRobot, bvhRobot.rest);
	pose(smplHuman, smplHuman.rest);

	return {
		...bvhClip,
		order: channels(smplHuman),
		tracks: bvhClip.tracks.map((t, i) => ({ ...t, index: smplHuman.rest.length + 7 * i })),
		velocity: undefined,
		effort: undefined,
		rows,
		source: `${bvhClip.source || "BVH"} · Skinned SMPL (${map.size}/24)`,
	};
}

// Generate a clean, standard Y-up (cm) 60 FPS LAFAN1/Mixamo-compatible walking BVH demo clip.
export function buildBvhDemoText(): string {
	const fps = 60;
	const frames = 240;
	const dt = 1 / fps;
	const rad2deg = 180 / Math.PI;
	const fmt = (n: number) => (Math.abs(n) < 1e-4 ? "0" : n.toFixed(3));

	const header = `HIERARCHY
ROOT Hips
{
	OFFSET 0.0 0.0 0.0
	CHANNELS 6 Xposition Yposition Zposition Zrotation Yrotation Xrotation
	JOINT LeftUpLeg
	{
		OFFSET 10.0 -4.0 0.0
		CHANNELS 3 Zrotation Yrotation Xrotation
		JOINT LeftLeg
		{
			OFFSET 0.0 -42.0 0.0
			CHANNELS 3 Zrotation Yrotation Xrotation
			JOINT LeftFoot
			{
				OFFSET 0.0 -40.0 0.0
				CHANNELS 3 Zrotation Yrotation Xrotation
				JOINT LeftToeBase
				{
					OFFSET 0.0 -5.0 12.0
					CHANNELS 3 Zrotation Yrotation Xrotation
					End Site
					{
						OFFSET 0.0 0.0 6.0
					}
				}
			}
		}
	}
	JOINT RightUpLeg
	{
		OFFSET -10.0 -4.0 0.0
		CHANNELS 3 Zrotation Yrotation Xrotation
		JOINT RightLeg
		{
			OFFSET 0.0 -42.0 0.0
			CHANNELS 3 Zrotation Yrotation Xrotation
			JOINT RightFoot
			{
				OFFSET 0.0 -40.0 0.0
				CHANNELS 3 Zrotation Yrotation Xrotation
				JOINT RightToeBase
				{
					OFFSET 0.0 -5.0 12.0
					CHANNELS 3 Zrotation Yrotation Xrotation
					End Site
					{
						OFFSET 0.0 0.0 6.0
					}
				}
			}
		}
	}
	JOINT Spine
	{
		OFFSET 0.0 11.0 0.0
		CHANNELS 3 Zrotation Yrotation Xrotation
		JOINT Spine1
		{
			OFFSET 0.0 12.0 0.0
			CHANNELS 3 Zrotation Yrotation Xrotation
			JOINT Spine2
			{
				OFFSET 0.0 14.0 0.0
				CHANNELS 3 Zrotation Yrotation Xrotation
				JOINT Neck
				{
					OFFSET 0.0 14.0 0.0
					CHANNELS 3 Zrotation Yrotation Xrotation
					JOINT Head
					{
						OFFSET 0.0 11.0 1.0
						CHANNELS 3 Zrotation Yrotation Xrotation
						End Site
						{
							OFFSET 0.0 16.0 0.0
						}
					}
				}
				JOINT LeftShoulder
				{
					OFFSET 7.0 8.0 0.0
					CHANNELS 3 Zrotation Yrotation Xrotation
					JOINT LeftArm
					{
						OFFSET 10.0 -1.0 0.0
						CHANNELS 3 Zrotation Yrotation Xrotation
						JOINT LeftForeArm
						{
							OFFSET 26.0 0.0 0.0
							CHANNELS 3 Zrotation Yrotation Xrotation
							JOINT LeftHand
							{
								OFFSET 24.0 0.0 0.0
								CHANNELS 3 Zrotation Yrotation Xrotation
								End Site
								{
									OFFSET 12.0 0.0 0.0
								}
							}
						}
					}
				}
				JOINT RightShoulder
				{
					OFFSET -7.0 8.0 0.0
					CHANNELS 3 Zrotation Yrotation Xrotation
					JOINT RightArm
					{
						OFFSET -10.0 -1.0 0.0
						CHANNELS 3 Zrotation Yrotation Xrotation
						JOINT RightForeArm
						{
							OFFSET -26.0 0.0 0.0
							CHANNELS 3 Zrotation Yrotation Xrotation
							JOINT RightHand
							{
								OFFSET -24.0 0.0 0.0
								CHANNELS 3 Zrotation Yrotation Xrotation
								End Site
								{
									OFFSET -12.0 0.0 0.0
								}
							}
						}
					}
				}
			}
		}
	}
}
MOTION
Frames: ${frames}
Frame Time: ${dt.toFixed(7)}`;

	const footKin = (hipX: number, kneeX: number, ankleX: number) => {
		const yKnee = -4 - 42 * Math.cos(hipX);
		const zKnee = -42 * Math.sin(hipX);
		const aShin = hipX + kneeX;
		const yAnkle = yKnee - 40 * Math.cos(aShin);
		const zAnkle = zKnee - 40 * Math.sin(aShin);
		const aFoot = aShin + ankleX;
		const yToe = yAnkle - 5 * Math.cos(aFoot) - 12 * Math.sin(aFoot);
		const zToe = zAnkle - 5 * Math.sin(aFoot) + 12 * Math.cos(aFoot);
		const minY = Math.min(yAnkle - 5, yToe);
		const midZ = 0.5 * (zAnkle + zToe);
		return { minY, midZ };
	};

	const kneeAngle = (phi: number) => {
		const swing = Math.max(0, Math.cos(phi + 0.2)) ** 1.6 * 0.82;
		const loading = Math.max(0, Math.sin(phi - 0.55)) ** 2 * 0.14;
		return 0.05 + swing + loading;
	};
	const ankleAngle = (phi: number, hip: number, knee: number) =>
		-hip * 0.32 - knee * 0.22 + Math.max(0, -Math.sin(phi)) * 0.26;

	let worldZ = 0;
	let prevStanceSide: "L" | "R" | null = null;
	let prevStanceZ = 0;
	const lines: string[] = [header];

	for (let i = 0; i < frames; i++) {
		const t = i * dt;
		const phase = t * Math.PI * 2 * 0.9;
		const phiL = phase;
		const phiR = phase + Math.PI;

		const lHip = Math.sin(phiL) * 0.36 + 0.04;
		const rHip = Math.sin(phiR) * 0.36 + 0.04;
		const lKnee = kneeAngle(phiL);
		const rKnee = kneeAngle(phiR);
		const lAnkle = ankleAngle(phiL, lHip, lKnee);
		const rAnkle = ankleAngle(phiR, rHip, rKnee);

		const lKin = footKin(-lHip, lKnee, lAnkle);
		const rKin = footKin(-rHip, rKnee, rAnkle);
		const stanceSide: "L" | "R" = lKin.minY <= rKin.minY ? "L" : "R";
		const stanceMinY = stanceSide === "L" ? lKin.minY : rKin.minY;
		const stanceZ = stanceSide === "L" ? lKin.midZ : rKin.midZ;

		if (prevStanceSide === stanceSide) {
			const dz = stanceZ - prevStanceZ;
			if (dz < 0) worldZ -= dz;
		} else if (prevStanceSide !== null) {
			worldZ += 105 * dt;
		}
		prevStanceSide = stanceSide;
		prevStanceZ = stanceZ;

		const rootX = Math.cos(phase) * 1.8;
		const rootY = -stanceMinY + 1.5;
		const twist = Math.sin(phase) * 0.07 * rad2deg;
		const lShY = lHip * 0.72 * rad2deg;
		const rShY = -rHip * 0.72 * rad2deg;
		const lElbY = -(0.24 + Math.max(0, -lHip) * 0.32) * rad2deg;
		const rElbY = (0.24 + Math.max(0, -rHip) * 0.32) * rad2deg;

		// Channel order (ZYX per joint):
		// Hips(6), LeftUpLeg, LeftLeg, LeftFoot, LeftToeBase,
		// RightUpLeg, RightLeg, RightFoot, RightToeBase,
		// Spine, Spine1, Spine2, Neck, Head,
		// LeftShoulder, LeftArm, LeftForeArm, LeftHand,
		// RightShoulder, RightArm, RightForeArm, RightHand
		const vals = [
			// Hips: X Y Z pos, Z Y X rot
			rootX,
			rootY,
			worldZ,
			0,
			0,
			0,
			// Left leg
			0,
			0,
			-lHip * rad2deg,
			0,
			0,
			lKnee * rad2deg,
			0,
			0,
			lAnkle * rad2deg,
			0,
			0,
			0,
			// Right leg
			0,
			0,
			-rHip * rad2deg,
			0,
			0,
			rKnee * rad2deg,
			0,
			0,
			rAnkle * rad2deg,
			0,
			0,
			0,
			// Spine -> Head
			0,
			-twist,
			0,
			0,
			-twist,
			0,
			0,
			-twist * 0.5,
			0,
			0,
			0,
			0,
			0,
			0,
			0,
			// Left arm: collar, upperarm, forearm, hand
			-4,
			0,
			0,
			-74,
			lShY,
			0,
			0,
			lElbY,
			0,
			0,
			0,
			0,
			// Right arm: collar, upperarm, forearm, hand
			4,
			0,
			0,
			74,
			rShY,
			0,
			0,
			rElbY,
			0,
			0,
			0,
			0,
		];
		lines.push(vals.map(fmt).join(" "));
	}
	return `${lines.join("\n")}\n`;
}
