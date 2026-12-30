import * as T from "three";
import {
	createBuiltInHumanMesh,
	createOfficialSmplMesh,
	isOfficialSmplModelFile,
	officialSmplJointOffsets,
	smplMaterial,
} from "./humanMesh";
import type { Clip } from "./motion";
import {
	convert,
	extractContacts,
	inspect,
	matrix,
	recordedRate,
} from "./motion";
import { type Fields, normalizeFields } from "./motion/adapters";
import { isMotionSeries, seriesKeys } from "./motion/fields";
import { numpy } from "./motion/numpy";
import { unpickle } from "./motion/pickle";
import { type Link, lowest, pose, type Robot } from "./robot";

export type SmplJointDef = {
	name: string;
	parent: string;
	offset: [number, number, number];
	radius?: number;
};

// Standard 24-joint SMPL hierarchy in native SMPL coordinates (+X left, +Y up, +Z forward, metres).
export const SMPL_JOINTS: SmplJointDef[] = [
	{ name: "pelvis", parent: "", offset: [0, 0, 0] },
	{ name: "left_hip", parent: "pelvis", offset: [0.095, -0.07, 0] },
	{ name: "right_hip", parent: "pelvis", offset: [-0.095, -0.07, 0] },
	{ name: "spine1", parent: "pelvis", offset: [0, 0.105, -0.012] },
	{ name: "left_knee", parent: "left_hip", offset: [0.015, -0.4, 0] },
	{ name: "right_knee", parent: "right_hip", offset: [-0.015, -0.4, 0] },
	{ name: "spine2", parent: "spine1", offset: [0, 0.13, 0] },
	{ name: "left_ankle", parent: "left_knee", offset: [0, -0.4, -0.02] },
	{ name: "right_ankle", parent: "right_knee", offset: [0, -0.4, -0.02] },
	{ name: "spine3", parent: "spine2", offset: [0, 0.125, 0.008] },
	{ name: "left_foot", parent: "left_ankle", offset: [0.01, -0.055, 0.11] },
	{ name: "right_foot", parent: "right_ankle", offset: [-0.01, -0.055, 0.11] },
	{ name: "neck", parent: "spine3", offset: [0, 0.145, -0.008] },
	{ name: "left_collar", parent: "spine3", offset: [0.08, 0.04, -0.01] },
	{ name: "right_collar", parent: "spine3", offset: [-0.08, 0.04, -0.01] },
	{ name: "head", parent: "neck", offset: [0, 0.105, 0.015] },
	{
		name: "left_shoulder",
		parent: "left_collar",
		offset: [0.105, -0.005, -0.005],
	},
	{
		name: "right_shoulder",
		parent: "right_collar",
		offset: [-0.105, -0.005, -0.005],
	},
	{
		name: "left_elbow",
		parent: "left_shoulder",
		offset: [0.265, -0.012, -0.008],
	},
	{
		name: "right_elbow",
		parent: "right_shoulder",
		offset: [-0.265, -0.012, -0.008],
	},
	{ name: "left_wrist", parent: "left_elbow", offset: [0.255, 0, 0.01] },
	{ name: "right_wrist", parent: "right_elbow", offset: [-0.255, 0, 0.01] },
	{ name: "left_hand", parent: "left_wrist", offset: [0.085, 0, 0] },
	{ name: "right_hand", parent: "right_wrist", offset: [-0.085, 0, 0] },
];

export function addSegmentMesh(
	parentVisual: T.Group,
	toOffset: T.Vector3,
	rStart: number,
	rEnd: number,
) {
	const len = toOffset.length();
	if (len < 1e-3) return;
	const r = 0.5 * (rStart + rEnd);
	const bodyLen = Math.max(1e-4, len - r * 1.4);
	const geo = new T.CapsuleGeometry(r, bodyLen, 8, 16);
	const m = new T.Mesh(geo, smplMaterial());
	m.position.copy(toOffset).multiplyScalar(0.5);
	m.quaternion.setFromUnitVectors(
		new T.Vector3(0, 1, 0),
		toOffset.clone().normalize(),
	);
	m.castShadow = true;
	m.receiveShadow = true;
	parentVisual.add(m);
}

export function addSphereMesh(
	visual: T.Group,
	radius: number,
	mat = smplMaterial(),
	scale?: [number, number, number],
	offset?: [number, number, number],
) {
	const m = new T.Mesh(new T.SphereGeometry(radius, 20, 14), mat);
	if (scale) m.scale.set(...scale);
	if (offset) m.position.set(...offset);
	m.castShadow = true;
	m.receiveShadow = true;
	visual.add(m);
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

export const DEFAULT_HUMAN_NAME = "Neutral Human (CC0 · SMPL rig)";

export function buildSmplHuman(
	name = DEFAULT_HUMAN_NAME,
	officialSmpl?: Fields,
): Robot {
	const root = new T.Group();
	const links: Link[] = [];
	const joints: Link[] = [];
	const nodeByName = new Map<string, T.Group>();
	const depthByName = new Map<string, number>();
	const bones: T.Bone[] = [];
	let pelvisVisual: T.Group | undefined;

	const parentIndices = SMPL_JOINTS.map((def) =>
		def.parent ? SMPL_JOINTS.findIndex((p) => p.name === def.parent) : -1,
	);
	const { offsets: officialOffsets, pelvisShift } = officialSmpl
		? officialSmplJointOffsets(officialSmpl, parentIndices)
		: {
				offsets: undefined,
				pelvisShift: [0, 0, 0] as [number, number, number],
			};

	const axes3: { suffix: string; vec: T.Vector3 }[] = [
		{ suffix: "z", vec: new T.Vector3(0, 0, 1) },
		{ suffix: "y", vec: new T.Vector3(0, 1, 0) },
		{ suffix: "x", vec: new T.Vector3(1, 0, 0) },
	];

	for (let defIdx = 0; defIdx < SMPL_JOINTS.length; defIdx++) {
		const def = SMPL_JOINTS[defIdx];
		if (!def.parent) {
			const node = new T.Group();
			const visual = new T.Group();
			const collision = new T.Group();
			collision.visible = false;
			const { frame, arrow } = makeHelpers(new T.Vector3(0, 1, 0));
			const bone = new T.Bone();
			node.add(visual, collision, frame, arrow, bone);
			root.add(node);
			bones.push(bone);
			pelvisVisual = visual;

			const l: Link = {
				name: def.name,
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
			};
			links.push(l);
			nodeByName.set(def.name, node);
			depthByName.set(def.name, 0);
			continue;
		}

		const parentNode = nodeByName.get(def.parent);
		const parentDepth = depthByName.get(def.parent) ?? 0;
		if (!parentNode) continue;

		const offVec = new T.Vector3(...(officialOffsets?.[defIdx] ?? def.offset));
		const base = new T.Group();
		base.position.copy(offVec);
		parentNode.add(base);

		let curParent: T.Group = base;
		let curParentName = def.parent;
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

			const linkName = isLast ? def.name : `${def.name}_${suffix}`;
			const jointName = `${def.name}_${suffix}`;
			if (isLast) {
				const bone = new T.Bone();
				node.add(bone);
				bones.push(bone);
			}

			const l: Link = {
				name: linkName,
				joint: jointName,
				type: "revolute",
				eulerAxis: suffix as Link["eulerAxis"],
				parent: curParentName,
				depth: parentDepth + 1 + ai,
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
			if (isLast) {
				nodeByName.set(def.name, node);
				depthByName.set(def.name, l.depth);
			}
		}
	}

	// Bind continuous smooth SkinnedMesh in exact T-pose (root at identity!) before rotating upright.
	root.updateMatrixWorld(true);
	if (pelvisVisual) {
		const skinned = officialSmpl
			? createOfficialSmplMesh(officialSmpl, bones, pelvisShift)
			: createBuiltInHumanMesh(bones);
		pelvisVisual.add(skinned);
	}

	// Stand upright in Z-up world space: rotate SMPL (+Y up, +Z fwd) by +90° around X -> (+Z up, -Y fwd)
	const upright = new T.Quaternion().setFromAxisAngle(
		new T.Vector3(1, 0, 0),
		Math.PI / 2,
	);
	const rest = [
		0,
		0,
		0,
		upright.x,
		upright.y,
		upright.z,
		upright.w,
		...joints.map(() => 0),
	];
	const model: Robot = {
		name,
		root,
		links,
		joints,
		rest,
		warnings: [],
		files: new Map(),
		path: "builtin://smpl-human",
		inertials: [],
		usedMeshes: new Set(),
	};
	pose(model, rest);
	const bottom = Math.min(...links.map((l) => lowest(l.visual)));
	if (Number.isFinite(bottom)) rest[2] = -bottom;
	pose(model, rest);
	return model;
}

function rotvecToQuat(rx: number, ry: number, rz: number) {
	const angle = Math.hypot(rx, ry, rz);
	if (angle < 1e-10) return new T.Quaternion();
	return new T.Quaternion().setFromAxisAngle(
		new T.Vector3(rx / angle, ry / angle, rz / angle),
		angle,
	);
}

function rot6dToQuat(arr: number[], off: number) {
	// Zhou et al. 6D continuous rotation -> Gram-Schmidt orthonormal 3x3 -> Quaternion
	const c1 = new T.Vector3(arr[off], arr[off + 1], arr[off + 2]).normalize();
	const a2 = new T.Vector3(arr[off + 3], arr[off + 4], arr[off + 5]);
	const c2 = a2.sub(c1.clone().multiplyScalar(c1.dot(a2))).normalize();
	const c3 = new T.Vector3().crossVectors(c1, c2).normalize();
	const m = new T.Matrix4().makeBasis(c1, c2, c3);
	return new T.Quaternion().setFromRotationMatrix(m).normalize();
}

function rotmatToQuat(arr: number[], off: number) {
	const m = new T.Matrix4().set(
		arr[off],
		arr[off + 1],
		arr[off + 2],
		0,
		arr[off + 3],
		arr[off + 4],
		arr[off + 5],
		0,
		arr[off + 6],
		arr[off + 7],
		arr[off + 8],
		0,
		0,
		0,
		0,
		1,
	);
	return new T.Quaternion().setFromRotationMatrix(m).normalize();
}

function shapesOf(d: Fields): Record<string, number[]> {
	return (
		(d.__shapes && typeof d.__shapes === "object"
			? (d.__shapes as Record<string, number[]>)
			: undefined) ?? {}
	);
}

function findJointPositionField(d: Fields): {
	rows: number[][];
	jointsCount: number;
	kind: "smpl22" | "h36m17" | "kit21" | "humanml263";
} | null {
	const shapes = shapesOf(d);
	const rawMotion = matrix(d.motion);
	// 1. HumanML3D 263-dim new_joint_vecs .npy
	if (rawMotion.length > 0 && rawMotion[0].length === 263 && !d.joint_names) {
		return { rows: rawMotion, jointsCount: 22, kind: "humanml263" };
	}
	// 2. Explicit 3D joint position arrays (T, J, 3) for J in {17, 21, 22, 24}
	const candidates = [
		"joints",
		"joints_3d",
		"joint_3d",
		"j3d",
		"kp3d",
		"positions",
		"motion",
	];
	for (const key of candidates) {
		const arr = matrix(d[key]);
		if (!arr.length) continue;
		const sh = shapes[key];
		const is3d = sh && sh.length === 3 && sh[2] === 3;
		const cols = arr[0].length;
		const jCount = is3d ? sh[1] : cols % 3 === 0 ? cols / 3 : 0;
		const explicitKey = ["joints_3d", "joint_3d", "j3d", "kp3d"].includes(key);
		if (!is3d && !explicitKey) continue;
		if (jCount === 22 || jCount === 24)
			return { rows: arr, jointsCount: jCount, kind: "smpl22" };
		if (jCount === 17) return { rows: arr, jointsCount: 17, kind: "h36m17" };
		if (jCount === 21) return { rows: arr, jointsCount: 21, kind: "kit21" };
	}
	return null;
}

function isMotionX322(d: Fields) {
	const m = matrix(d.motion);
	return m.length > 0 && m[0].length === 322 && !d.joint_names && !d.dof_names;
}

const smplTranslationKeys = [
	...new Set([
		"trans",
		"transl",
		"root_pos",
		"root_trans",
		"smpl_trans",
		"pred_cam_t",
		"trans_world",
		"root_translation",
		...seriesKeys.pos.filter(
			(key) => key !== "body_pos_w" && key !== "rigid_body_pos",
		),
	]),
];

export function isSmplHumanData(d: Fields): boolean {
	if (isMotionX322(d)) return true;
	const hasRobotJoints =
		d.dof !== undefined ||
		d.dof_pos !== undefined ||
		d.joint_pos !== undefined ||
		d.joint_positions !== undefined ||
		d.qpos !== undefined ||
		d.joint_names !== undefined ||
		d.dof_names !== undefined;
	if (!hasRobotJoints && findJointPositionField(d)) return true;
	if (hasRobotJoints) return false;
	// Strong SMPL / AMASS / SMPL-H / SMPL-X / AIST++ / WHAM / GVHMR / SONIC signatures
	if (
		d.pose_body !== undefined ||
		d.body_pose !== undefined ||
		d.smpl_poses !== undefined ||
		d.full_pose !== undefined ||
		d.root_orient !== undefined ||
		d.global_orient !== undefined ||
		d.poses_6d !== undefined ||
		d.rot6d !== undefined ||
		d.dmpls !== undefined ||
		d.betas !== undefined
	) {
		const hasPose =
			matrix(d.poses).length > 0 ||
			matrix(d.pose).length > 0 ||
			matrix(d.pose_aa).length > 0 ||
			matrix(d.pose_body).length > 0 ||
			matrix(d.body_pose).length > 0 ||
			matrix(d.smpl_poses).length > 0 ||
			matrix(d.full_pose).length > 0 ||
			matrix(d.poses_6d).length > 0 ||
			matrix(d.rot6d).length > 0;
		if (hasPose) return true;
	}
	// AMASS / 3DPW / AIST++ / PHC SMPL pose_aa or poses array with trans/transl
	const poses = matrix(d.poses ?? d.pose ?? d.pose_aa);
	const cols = poses[0]?.length ?? 0;
	if (
		poses.length > 0 &&
		[
			63, 66, 69, 72, 84, 88, 92, 96, 126, 132, 138, 144, 156, 165, 189, 198,
			207, 216,
		].includes(cols) &&
		([156, 165].includes(cols) ||
			d.pose_aa !== undefined ||
			smplTranslationKeys.some((key) => d[key] !== undefined) ||
			d.gender !== undefined ||
			d.mocap_framerate !== undefined ||
			d.mocap_frame_rate !== undefined)
	)
		return true;
	return false;
}

function recoverHumanMl263(rows: number[][]): T.Vector3[][] {
	// HumanML3D recover_from_ric (Y-up metres, 22 SMPL joints)
	let yaw = 0;
	const rootPos = new T.Vector3(0, 0, 0);
	const out: T.Vector3[][] = [];
	const qInv = new T.Quaternion();
	const upY = new T.Vector3(0, 1, 0);
	for (let i = 0; i < rows.length; i++) {
		const r = rows[i];
		if (i > 0) {
			const prev = rows[i - 1];
			yaw += prev[0];
			qInv.setFromAxisAngle(upY, -yaw);
			const vel = new T.Vector3(prev[1], 0, prev[2]).applyQuaternion(qInv);
			rootPos.x += vel.x;
			rootPos.z += vel.z;
		}
		rootPos.y = r[3];
		qInv.setFromAxisAngle(upY, -yaw);
		const frameJoints: T.Vector3[] = [rootPos.clone()];
		for (let j = 0; j < 21; j++) {
			const off = 4 + j * 3;
			const local = new T.Vector3(r[off], r[off + 1], r[off + 2]);
			local.applyQuaternion(qInv);
			local.x += rootPos.x;
			local.z += rootPos.z;
			frameJoints.push(local);
		}
		out.push(frameJoints);
	}
	return out;
}

function mapPositionsToSmpl22(
	raw: number[][],
	kind: "smpl22" | "h36m17" | "kit21",
): T.Vector3[][] {
	const pt = (r: number[], idx: number) =>
		new T.Vector3(r[idx * 3] || 0, r[idx * 3 + 1] || 0, r[idx * 3 + 2] || 0);
	if (kind === "smpl22") {
		const count = Math.min(24, Math.floor(raw[0].length / 3));
		return raw.map((r) => Array.from({ length: count }, (_, j) => pt(r, j)));
	}
	if (kind === "h36m17") {
		// Map H36M 17 joints -> SMPL 22 joint slots
		return raw.map((r) => {
			const pelvis = pt(r, 0),
				rHip = pt(r, 1),
				rKnee = pt(r, 2),
				rAnkle = pt(r, 3),
				lHip = pt(r, 4),
				lKnee = pt(r, 5),
				lAnkle = pt(r, 6),
				spine1 = pt(r, 7),
				spine3 = pt(r, 8),
				neck = pt(r, 9),
				head = pt(r, 10),
				lSh = pt(r, 11),
				lElb = pt(r, 12),
				lWri = pt(r, 13),
				rSh = pt(r, 14),
				rElb = pt(r, 15),
				rWri = pt(r, 16);
			const spine2 = spine1.clone().lerp(spine3, 0.5);
			const lCol = spine3.clone().lerp(lSh, 0.45);
			const rCol = spine3.clone().lerp(rSh, 0.45);
			return [
				pelvis,
				lHip,
				rHip,
				spine1,
				lKnee,
				rKnee,
				spine2,
				lAnkle,
				rAnkle,
				spine3,
				lAnkle.clone(),
				rAnkle.clone(),
				neck,
				lCol,
				rCol,
				head,
				lSh,
				rSh,
				lElb,
				rElb,
				lWri,
				rWri,
			];
		});
	}
	// KIT-ML 21 joints -> SMPL 22 joint slots
	return raw.map((r) => {
		const pelvis = pt(r, 0),
			spine1 = pt(r, 1),
			spine2 = pt(r, 2),
			neck = pt(r, 3),
			head = pt(r, 4),
			rSh = pt(r, 5),
			rElb = pt(r, 6),
			rWri = pt(r, 7),
			lSh = pt(r, 8),
			lElb = pt(r, 9),
			lWri = pt(r, 10),
			rHip = pt(r, 11),
			rKnee = pt(r, 12),
			rAnkle = pt(r, 13),
			rFoot = pt(r, 14),
			lHip = pt(r, 16),
			lKnee = pt(r, 17),
			lAnkle = pt(r, 18),
			lFoot = pt(r, 19);
		const spine3 = spine2.clone().lerp(neck, 0.5);
		const lCol = spine3.clone().lerp(lSh, 0.45);
		const rCol = spine3.clone().lerp(rSh, 0.45);
		return [
			pelvis,
			lHip,
			rHip,
			spine1,
			lKnee,
			rKnee,
			spine2,
			lAnkle,
			rAnkle,
			spine3,
			lFoot,
			rFoot,
			neck,
			lCol,
			rCol,
			head,
			lSh,
			rSh,
			lElb,
			rElb,
			lWri,
			rWri,
		];
	});
}

function humanTiming(d: Fields, n: number, defaultFps: number) {
	const field = d.time ?? d.times ?? d.timestamp ?? d.timestamps;
	const ts = field === undefined ? [] : matrix(field, "time");
	if (
		ts.length &&
		(ts.length !== n ||
			ts[0].length !== 1 ||
			ts.some((row, i) => i && row[0] <= ts[i - 1][0]))
	)
		throw Error("Time must increase strictly in seconds, one value per frame.");
	const fps =
		recordedRate(d)?.fps ??
		(ts.length > 1 ? (n - 1) / (ts[n - 1][0] - ts[0][0]) : defaultFps);
	const times = Array.from({ length: n }, (_, i) =>
		ts.length ? ts[i][0] - ts[0][0] : i / fps,
	);
	return { fps, times };
}

// Use the same object layout, order detection and validation as robot motions.
function withHumanTracks(
	d: Fields,
	human: Robot,
	clip: Clip,
	yUp: boolean,
	scale: number,
): Clip {
	clip.contacts = extractContacts(d, clip.rows.length);
	const objects = Object.fromEntries(
		Object.entries(d).filter(
			([k]) =>
				seriesKeys.obj.includes(k) ||
				seriesKeys.objRot.includes(k) ||
				/^object\d+_(pos|quat|quat_order)$/.test(k),
		),
	);
	if (!Object.keys(objects).length) return clip;
	const fields = {
		...objects,
		objects: d.objects,
		object_names: d.object_names,
		root_pos: clip.rows.map(() => [0, 0, 0]),
		quat_order: d.quat_order,
		object_quat_order: d.object_quat_order,
		angle_unit: d.angle_unit,
	};
	const options = inspect(fields, human);
	const scene = convert(
		clip.name,
		fields,
		human,
		{ ...options, scale, up: yUp ? "Y" : "Z" },
		[],
	);
	clip.tracks = scene.tracks;
	for (let i = 0; i < clip.rows.length; i++)
		clip.rows[i].push(...scene.rows[i].slice(human.rest.length));
	return clip;
}

function convertJointPositionsToSmpl(
	name: string,
	d: Fields,
	human: Robot,
	info: NonNullable<ReturnType<typeof findJointPositionField>>,
): Clip {
	const framesPts =
		info.kind === "humanml263"
			? recoverHumanMl263(info.rows)
			: mapPositionsToSmpl22(info.rows, info.kind);
	const n = framesPts.length;
	const defaultFps =
		info.kind === "humanml263"
			? 20
			: info.kind === "kit21"
				? 12.5
				: info.kind === "h36m17"
					? 50
					: 20;
	const { fps, times } = humanTiming(d, n, defaultFps);
	const torso = framesPts[0][15].clone().sub(framesPts[0][0]);
	const torsoLen = torso.length();
	const explicitScale: Record<string, number> = { m: 1, mm: 0.001, cm: 0.01 };
	const scale =
		explicitScale[String(d.length_unit).toLowerCase()] ??
		(torsoLen > 200 ? 0.001 : torsoLen > 20 ? 0.01 : 1);
	const explicitUp = String(d.up_axis || "").toUpperCase();
	let vote = 0;
	for (let i = 0; i < n; i += Math.max(1, Math.ceil(n / 32))) {
		torso.subVectors(framesPts[i][15], framesPts[i][0]);
		vote += Math.abs(torso.y) - Math.abs(torso.z);
	}
	const isYUp =
		explicitUp === "Y" ||
		(!explicitUp && (info.kind === "humanml263" || vote >= 0));

	const toWorld = (v: T.Vector3) =>
		isYUp
			? new T.Vector3(v.x * scale, -v.z * scale, v.y * scale)
			: v.clone().multiplyScalar(scale);

	// Parent-to-child bone pairs to align on our SMPL human skeleton
	const bonePairs: [number, number][] = [
		[1, 4], // left_hip -> left_knee
		[4, 7], // left_knee -> left_ankle
		[7, 10], // left_ankle -> left_foot
		[2, 5], // right_hip -> right_knee
		[5, 8], // right_knee -> right_ankle
		[8, 11], // right_ankle -> right_foot
		[3, 6], // spine1 -> spine2
		[6, 9], // spine2 -> spine3
		[9, 12], // spine3 -> neck
		[12, 15], // neck -> head
		[16, 18], // left_shoulder -> left_elbow
		[18, 20], // left_elbow -> left_wrist
		[17, 19], // right_shoulder -> right_elbow
		[19, 21], // right_elbow -> right_wrist
	];
	const parentOf = new Map<number, number>();
	for (let j = 1; j < SMPL_JOINTS.length; j++) {
		const pi = SMPL_JOINTS.findIndex((s) => s.name === SMPL_JOINTS[j].parent);
		if (pi >= 0) parentOf.set(j, pi);
	}
	const restDir = (childIdx: number) =>
		new T.Vector3(...SMPL_JOINTS[childIdx].offset).normalize();

	const euler = new T.Euler(0, 0, 0, "ZYX");
	const rows = framesPts.map((pts) => {
		const w = pts.map(toWorld);
		const row = human.rest.slice();
		row[0] = w[0].x;
		row[1] = w[0].y;
		row[2] = w[0].z;

		// Estimate root orientation from pelvis triangle (left_hip - right_hip = +X, spine - pelvis = +Y)
		const xAxis = w[1].clone().sub(w[2]);
		const yAxis = w[3].clone().sub(w[0]);
		let qRoot = new T.Quaternion().fromArray(human.rest, 3);
		if (xAxis.lengthSq() > 1e-6 && yAxis.lengthSq() > 1e-6) {
			xAxis.normalize();
			yAxis.normalize();
			const zAxis = new T.Vector3().crossVectors(xAxis, yAxis);
			if (zAxis.lengthSq() > 1e-6) {
				zAxis.normalize();
				const xOrtho = new T.Vector3().crossVectors(yAxis, zAxis).normalize();
				qRoot = new T.Quaternion()
					.setFromRotationMatrix(
						new T.Matrix4().makeBasis(xOrtho, yAxis, zAxis),
					)
					.normalize();
			}
		}
		qRoot.toArray(row, 3);

		const worldQuat = new Map<number, T.Quaternion>([[0, qRoot]]);
		const getWorldQ = (idx: number): T.Quaternion => {
			const cached = worldQuat.get(idx);
			if (cached) return cached;
			const p = parentOf.get(idx) ?? 0;
			const pq = getWorldQ(p);
			worldQuat.set(idx, pq);
			return pq;
		};

		for (const [jIdx, childIdx] of bonePairs) {
			if (childIdx >= w.length) continue;
			const targetWorld = w[childIdx].clone().sub(w[jIdx]);
			if (targetWorld.lengthSq() < 1e-6) continue;
			targetWorld.normalize();
			const parentQ = getWorldQ(parentOf.get(jIdx) ?? 0);
			const targetLocal = targetWorld
				.clone()
				.applyQuaternion(parentQ.clone().invert())
				.normalize();
			const qLocal = new T.Quaternion().setFromUnitVectors(
				restDir(childIdx),
				targetLocal,
			);
			worldQuat.set(jIdx, parentQ.clone().multiply(qLocal).normalize());
			euler.setFromQuaternion(qLocal, "ZYX");
			const ch = 7 + (jIdx - 1) * 3;
			row[ch] = euler.z;
			row[ch + 1] = euler.y;
			row[ch + 2] = euler.x;
		}
		return row;
	});

	const labelMap = {
		humanml263: "HumanML3D (263D)",
		smpl22: "SMPL 3D Joints",
		h36m17: "Human3.6M (17J)",
		kit21: "KIT-ML (21J)",
	};
	return withHumanTracks(
		d,
		human,
		{
			name,
			rows,
			fps,
			times,
			tracks: [],
			source: `${labelMap[info.kind]} · ${isYUp ? "Y-up → Z-up" : "Z-up"} · ${n} frames`,
		},
		isYUp,
		scale,
	);
}

export function convertSmplMotion(name: string, d: Fields, human: Robot): Clip {
	for (const key of Object.keys(d)) {
		if (isMotionSeries(key) && Array.isArray(d[key])) matrix(d[key], key);
	}
	// 1. Handle Motion-X 322-dim packed SMPL-X .npy
	if (isMotionX322(d)) {
		const m = matrix(d.motion);
		const trans = m.map((r) => [r[309] || 0, r[310] || 0, r[311] || 0]);
		const hasTrans = trans.some(
			(t) =>
				(Math.abs(t[0]) > 1e-4 ||
					Math.abs(t[1]) > 1e-4 ||
					Math.abs(t[2]) > 1e-4) &&
				Math.hypot(t[0], t[1], t[2]) < 100,
		);
		return convertSmplMotion(
			name,
			{
				...d,
				motion: undefined,
				fps: recordedRate(d)?.fps ?? 30,
				root_orient: m.map((r) => r.slice(0, 3)),
				pose_body: m.map((r) => r.slice(3, 66)),
				...(hasTrans ? { trans } : {}),
			},
			human,
		);
	}

	// 2. Handle 3D joint-position human datasets (HumanML3D, KIT-ML, H36M, SMPL 3D joints)
	const posInfo = findJointPositionField(d);
	if (
		posInfo &&
		![
			d.poses,
			d.pose,
			d.pose_aa,
			d.smpl_poses,
			d.pose_body,
			d.body_pose,
			d.full_pose,
			d.rot6d,
			d.poses_6d,
		].some(Array.isArray)
	)
		return convertJointPositionsToSmpl(name, d, human, posInfo);

	// A present but truncated stream must not be silently replaced by rest pose.
	const stream = (...keys: string[]) => {
		const key = keys.find((k) => d[k] !== undefined);
		return key ? matrix(d[key], key) : [];
	};
	const fullKeys = [
		"poses",
		"pose",
		"pose_aa",
		"smpl_poses",
		"full_pose",
		"poses_6d",
		"rot6d",
	];
	const bodyKeys = ["pose_body", "body_pose"];
	const orientKeys = ["root_orient", "global_orient"];

	const posesFull = stream(...fullKeys);
	const bodyPose = stream(...bodyKeys);
	const rootOrient = stream(...orientKeys);
	const rawTrans = stream(...smplTranslationKeys);
	const n = posesFull.length || bodyPose.length || rootOrient.length;
	if (!n) throw Error("No SMPL pose frames found");
	for (const keys of [fullKeys, bodyKeys, orientKeys, smplTranslationKeys]) {
		const key = keys.find((k) => d[k] !== undefined);
		if (!key) continue;
		const rows = d[key] as unknown[];
		if (rows.length !== n)
			throw Error(`${key} · expected ${n} frames, got ${rows.length}`);
	}
	if (rawTrans.length && rawTrans[0].length !== 3)
		throw Error("SMPL translation requires XYZ per frame");
	if (rootOrient.length && ![3, 4, 6, 9].includes(rootOrient[0].length))
		throw Error("Invalid SMPL root orientation width");
	// AIST++ stores smpl_trans scaled by smpl_scaling (~93.0)
	const smplScaleRaw = Array.isArray(d.smpl_scaling)
		? Number(d.smpl_scaling[0])
		: Number(d.smpl_scaling);
	const units = String(d.length_unit ?? "m").toLowerCase();
	const transScale =
		(units === "mm" ? 0.001 : units === "cm" ? 0.01 : 1) /
		(Number.isFinite(smplScaleRaw) && smplScaleRaw > 1 ? smplScaleRaw : 1);
	const trans =
		transScale === 1
			? rawTrans
			: rawTrans.map((r) => r.map((v) => v * transScale));

	const { fps, times } = humanTiming(d, n, d.smpl_scaling ? 60 : 30);
	// Detect body representation: axis-angle (3), quat (4), rot6d (6), or 3x3 rotmat (9)
	const bodySrc = bodyPose.length ? bodyPose : posesFull;
	const bodyCols = bodySrc[0]?.length ?? 0;
	function strideOf(cols: number) {
		if ([189, 198, 207, 216].includes(cols)) return 9;
		if ([126, 132, 138, 144].includes(cols)) return 6;
		if ([84, 88, 92, 96].includes(cols)) return 4;
		if ([63, 66, 69, 72, 156, 165].includes(cols)) return 3;
		throw Error(`Unsupported SMPL pose width · ${cols}`);
	}
	const stride = strideOf(bodyCols);
	const fullStride = posesFull.length ? strideOf(posesFull[0].length) : stride;
	const fullCount = (posesFull[0]?.length ?? 0) / fullStride;
	// 21/23 rotations describe body-only layouts. Full SMPL, SMPL-H and
	// SMPL-X keep their embedded root even if another field repeats it.
	const fullRoot = [22, 24, 52, 55].includes(fullCount);
	const hasEmbeddedRoot = !bodyPose.length && fullRoot;
	const isRot6d = stride === 6,
		isRotMat = stride === 9;
	const wxyz = String(d.quat_order ?? "").toLowerCase() === "wxyz";
	const scaleAngle = /^deg/i.test(String(d.angle_unit)) ? Math.PI / 180 : 1;
	function decodeJoint(arr: number[], off: number, width = stride) {
		if (width === 9) return rotmatToQuat(arr, off);
		if (width === 6) return rot6dToQuat(arr, off);
		if (width === 4) {
			const q = wxyz
				? new T.Quaternion(arr[off + 1], arr[off + 2], arr[off + 3], arr[off])
				: new T.Quaternion().fromArray(arr, off);
			if (q.lengthSq() < 1e-16) throw Error("Invalid zero SMPL quaternion");
			return q.normalize();
		}
		return rotvecToQuat(
			arr[off] * scaleAngle,
			arr[off + 1] * scaleAngle,
			arr[off + 2] * scaleAngle,
		);
	}
	function getRawRootQuat(i: number) {
		const embedded = fullRoot
			? decodeJoint(posesFull[i], 0, fullStride)
			: undefined;
		const r = rootOrient[i];
		if (!r) return embedded ?? new T.Quaternion();
		const q = decodeJoint(r, 0, r.length);
		if (embedded && q.angleTo(embedded) > 1e-4)
			throw Error(
				`Conflicting root orientation in poses and root_orient/global_orient · frame ${i}`,
			);
		return q;
	}

	// AMASS uses Z-up even when a clip begins (or stays) on the floor.
	// For unlabelled captures use a single decision across the whole clip.
	const explicitUp = String(d.up_axis || "").toUpperCase();
	const amass =
		(d.mocap_framerate !== undefined || d.mocap_frame_rate !== undefined) &&
		(d.dmpls !== undefined ||
			d.surface_model_type !== undefined ||
			[156, 165].includes(posesFull[0]?.length));
	let upScore = 0;
	if (!explicitUp && !amass) {
		for (let i = 0; i < n; i += Math.max(1, Math.ceil(n / 32))) {
			const v = new T.Vector3(0, 1, 0).applyQuaternion(getRawRootQuat(i));
			upScore += Math.abs(v.y) - Math.abs(v.z);
		}
	}
	const needsYtoZ =
		explicitUp === "Y" || (!explicitUp && !amass && upScore > 0);
	const yToZQuat = new T.Quaternion().setFromAxisAngle(
		new T.Vector3(1, 0, 0),
		Math.PI / 2,
	);

	const euler = new T.Euler(0, 0, 0, "ZYX");
	// The remaining SMPL-H/X channels encode fingers/face, not two hand centers.
	const numBodyJoints =
		bodyCols === 156 || bodyCols === 165 ? 21 : SMPL_JOINTS.length - 1;
	const rows = times.map((_, i) => {
		const row = human.rest.slice();
		if (trans.length === n && trans[i].length >= 3) {
			const [tx, ty, tz] = trans[i];
			if (needsYtoZ) {
				row[0] = tx;
				row[1] = -tz;
				row[2] = ty;
			} else {
				row[0] = tx;
				row[1] = ty;
				row[2] = tz;
			}
		}
		const qRoot = getRawRootQuat(i);
		if (needsYtoZ) qRoot.premultiply(yToZQuat);
		qRoot.normalize().toArray(row, 3);

		const src = bodySrc[i];
		const baseOffset = hasEmbeddedRoot ? stride : 0;
		for (let j = 0; j < numBodyJoints; j++) {
			const off = baseOffset + j * stride;
			if (off + stride > src.length) break;
			const q = decodeJoint(src, off);
			if (
				bodyPose.length &&
				fullRoot &&
				j < 21 &&
				q.angleTo(decodeJoint(posesFull[i], (j + 1) * fullStride, fullStride)) >
					1e-4
			)
				throw Error(
					`Conflicting poses and pose_body/body_pose · frame ${i}, joint ${j}`,
				);
			euler.setFromQuaternion(q, "ZYX");
			const ch = 7 + j * 3;
			row[ch] = euler.z;
			row[ch + 1] = euler.y;
			row[ch + 2] = euler.x;
		}
		return row;
	});

	if (!trans.length) {
		pose(human, rows[0]);
		const low = Math.min(...human.links.map((l) => lowest(l.visual)));
		if (Number.isFinite(low)) {
			for (const r of rows) r[2] -= low;
		}
		pose(human, human.rest);
	}

	const label = d.smpl_scaling
		? "AIST++ (SMPL)"
		: bodyCols === 165
			? "SMPL-X"
			: bodyCols === 156
				? "SMPL-H (AMASS)"
				: isRot6d
					? "SMPL (6D)"
					: isRotMat
						? "SMPL (RotMat)"
						: "SMPL";
	return withHumanTracks(
		d,
		human,
		{
			name,
			rows,
			fps,
			times,
			tracks: [],
			source: `${label} · ${needsYtoZ ? "Y-up → Z-up" : "Z-up"} · ${n} frames`,
		},
		needsYtoZ,
		transScale,
	);
}

export function buildSmplDemoClip(human: Robot): Clip {
	const fps = 60;
	const frames = 240;
	const times = Array.from({ length: frames }, (_, i) => i / fps);
	const idxOf = (jointName: string) =>
		human.joints.find((j) => j.joint === jointName)?.index ?? -1;
	const set = (row: number[], jName: string, val: number) => {
		const idx = idxOf(jName);
		if (idx >= 0) row[idx] = val;
	};

	const linkOf = (name: string) => human.links.find((l) => l.name === name);
	const lAnkleL = linkOf("left_ankle");
	const rAnkleL = linkOf("right_ankle");
	const lFootL = linkOf("left_foot");
	const rFootL = linkOf("right_foot");

	// Measure sole clearance below ankle/foot joints in rest pose so grounded feet sit exactly on Z = 0
	pose(human, human.rest);
	const getFootPoints = () => {
		const lA = lAnkleL
			? lAnkleL.node.getWorldPosition(new T.Vector3())
			: new T.Vector3(0.1, 0, 0.08);
		const rA = rAnkleL
			? rAnkleL.node.getWorldPosition(new T.Vector3())
			: new T.Vector3(-0.1, 0, 0.08);
		const lF = lFootL
			? lFootL.node.getWorldPosition(new T.Vector3())
			: lA.clone();
		const rF = rFootL
			? rFootL.node.getWorldPosition(new T.Vector3())
			: rA.clone();
		return { lA, rA, lF, rF };
	};
	const restPts = getFootPoints();
	const restMinFootZ = Math.min(
		restPts.lA.z,
		restPts.rA.z,
		restPts.lF.z,
		restPts.rF.z,
	);
	// In rest pose the mesh sole sits on Z = 0, so foot joint Z should stay >= restMinFootZ
	const footFloorZ = Math.max(0.02, restMinFootZ);

	let worldY = 0;
	let prevStanceSide: "L" | "R" | null = null;
	let prevStanceLocalY = 0;

	const rows = times.map((t) => {
		const row = human.rest.slice();
		const phase = t * Math.PI * 2 * 0.9; // 0.9 Hz natural walking cadence
		const phiL = phase;
		const phiR = phase + Math.PI;

		// Hip flexion: negative hip_x swings leg forward (+Z local / -Y world).
		// phi = 0: mid-swing (moving forward); phi = pi/2: heel-strike; phi = pi: mid-stance; phi = 3pi/2: toe-off.
		const lHip = Math.sin(phiL) * 0.36 + 0.04;
		const rHip = Math.sin(phiR) * 0.36 + 0.04;

		// Knee flexion: positive knee_x bends shin backward.
		// Peak bend (~50°) during swing (phi ≈ 0), nearly straight during mid-stance (phi ≈ pi).
		const kneeAngle = (phi: number) => {
			const swing = Math.max(0, Math.cos(phi + 0.2)) ** 1.6 * 0.82;
			const loading = Math.max(0, Math.sin(phi - 0.55)) ** 2 * 0.14;
			return 0.05 + swing + loading;
		};
		const lKnee = kneeAngle(phiL);
		const rKnee = kneeAngle(phiR);

		// Ankle pitch: slight dorsiflexion during swing to clear toes, gentle push-off near toe-off.
		const ankleAngle = (phi: number, hip: number, knee: number) =>
			-hip * 0.32 - knee * 0.22 + Math.max(0, -Math.sin(phi)) * 0.26;
		const lAnkle = ankleAngle(phiL, lHip, lKnee);
		const rAnkle = ankleAngle(phiR, rHip, rKnee);

		set(row, "left_hip_x", -lHip);
		set(row, "right_hip_x", -rHip);
		set(row, "left_knee_x", lKnee);
		set(row, "right_knee_x", rKnee);
		set(row, "left_ankle_x", lAnkle);
		set(row, "right_ankle_x", rAnkle);

		// Relaxed shoulders + arms hanging naturally down from T-pose
		set(row, "left_collar_z", -0.07);
		set(row, "right_collar_z", 0.07);
		set(row, "left_shoulder_z", -1.3);
		set(row, "right_shoulder_z", 1.3);

		// Opposite arm-leg counter-swing:
		// Left arm: +Y rotates hanging arm backward (-Z), so +lHip swings left arm back when left leg goes forward.
		// Right arm: -Y rotates hanging arm backward (-Z), so -rHip swings right arm back when right leg goes forward.
		set(row, "left_shoulder_y", lHip * 0.72);
		set(row, "right_shoulder_y", -rHip * 0.72);
		set(row, "left_elbow_y", -(0.24 + Math.max(0, -lHip) * 0.32));
		set(row, "right_elbow_y", 0.24 + Math.max(0, -rHip) * 0.32);

		// Subtle natural spine counter-rotation and pelvic sway
		const twist = Math.sin(phase) * 0.07;
		set(row, "spine1_y", -twist);
		set(row, "spine2_y", -twist);
		set(row, "spine3_y", -twist * 0.5);
		row[0] = Math.cos(phase) * 0.018; // subtle lateral weight shift over stance foot

		// Evaluate FK with root at y = 0 to compute exact stance foot grounding and zero-slip forward step
		row[1] = 0;
		row[2] = human.rest[2];
		pose(human, row);
		const pts = getFootPoints();
		const lMinZ = Math.min(pts.lA.z, pts.lF.z);
		const rMinZ = Math.min(pts.rA.z, pts.rF.z);
		const stanceSide: "L" | "R" = lMinZ <= rMinZ ? "L" : "R";
		const stanceMinZ = stanceSide === "L" ? lMinZ : rMinZ;
		const stanceLocalY =
			stanceSide === "L"
				? 0.5 * (pts.lA.y + pts.lF.y)
				: 0.5 * (pts.rA.y + pts.rF.y);

		// Lock planted stance foot horizontally to eliminate foot skating
		if (prevStanceSide === stanceSide) {
			const dy = stanceLocalY - prevStanceLocalY;
			if (dy > 0) worldY -= dy; // foot moves +Y in local frame => pelvis moves -Y forward
		} else if (prevStanceSide !== null) {
			// Tiny forward carry across stance-switch frame to keep velocity continuous
			worldY -= 1.05 / fps;
		}
		prevStanceSide = stanceSide;
		prevStanceLocalY = stanceLocalY;

		row[1] = worldY;
		// Place stance foot flush on ground plane (Z = 0)
		row[2] = human.rest[2] + (footFloorZ - stanceMinZ);
		return row;
	});

	pose(human, human.rest);
	return {
		name: "SMPL walk demo",
		rows,
		fps,
		times,
		tracks: [],
		source: "SMPL · Built-in human demo",
	};
}

const SMPL_DB = "motion-viewer-smpl";
const SMPL_STORE = "models";
const SMPL_KEY = "SMPL_NEUTRAL";

function openSmplDb(): Promise<IDBDatabase | undefined> {
	if (typeof indexedDB === "undefined") return Promise.resolve(undefined);
	return new Promise((resolve) => {
		const req = indexedDB.open(SMPL_DB, 1);
		req.onupgradeneeded = () => {
			if (!req.result.objectStoreNames.contains(SMPL_STORE))
				req.result.createObjectStore(SMPL_STORE);
		};
		req.onsuccess = () => resolve(req.result);
		req.onerror = () => resolve(undefined);
		req.onblocked = () => resolve(undefined);
	});
}

export async function saveSmplNeutral(name: string, bytes: Uint8Array) {
	cachedDefaultSmpl = undefined;
	try {
		const db = await openSmplDb();
		if (!db) return;
		await new Promise<void>((resolve) => {
			const tx = db.transaction(SMPL_STORE, "readwrite");
			tx.objectStore(SMPL_STORE).put({ name, bytes }, SMPL_KEY);
			tx.oncomplete = () => resolve();
			tx.onerror = () => resolve();
			tx.onabort = () => resolve();
		});
		db.close();
	} catch {
		// ignore storage errors
	}
}

export async function clearSmplNeutral() {
	cachedDefaultSmpl = undefined;
	try {
		const db = await openSmplDb();
		if (!db) return;
		await new Promise<void>((resolve) => {
			const tx = db.transaction(SMPL_STORE, "readwrite");
			tx.objectStore(SMPL_STORE).delete(SMPL_KEY);
			tx.oncomplete = () => resolve();
			tx.onerror = () => resolve();
			tx.onabort = () => resolve();
		});
		db.close();
	} catch {
		// ignore storage errors
	}
}

function decodeSmplBytes(name: string, bytes: Uint8Array): Fields | undefined {
	try {
		const parsed = normalizeFields(
			/\.pkl$/i.test(name) ? unpickle(bytes) : numpy(bytes, true),
		);
		return isOfficialSmplModelFile(parsed) ? parsed : undefined;
	} catch {
		return undefined;
	}
}

export type LoadedHumanModel = {
	name: string;
	data: Fields;
	custom: boolean;
};

let cachedDefaultSmpl: Promise<LoadedHumanModel | undefined> | undefined;

export function loadDefaultSmplNeutral(
	signal?: AbortSignal,
): Promise<LoadedHumanModel | undefined> {
	if (cachedDefaultSmpl) return cachedDefaultSmpl;
	const pending = (async () => {
		const metaEnv = (import.meta as { env?: { BASE_URL?: string } }).env;
		const base = (metaEnv?.BASE_URL || "/").replace(/\/?$/, "/");
		const fetchSmpl = async (
			relPath: string,
			displayName?: string,
		): Promise<LoadedHumanModel | undefined> => {
			if (typeof fetch === "undefined") return undefined;
			try {
				const r = await fetch(`${base}${relPath}`, { signal });
				if (!r.ok) return undefined;
				const ct = r.headers.get("content-type") || "";
				if (ct.includes("text/html")) return undefined;
				const bytes = new Uint8Array(await r.arrayBuffer());
				const fileName = relPath.split("/").pop() || "neutral_human.npz";
				const data = decodeSmplBytes(fileName, bytes);
				if (data) return { name: displayName ?? fileName, data, custom: false };
			} catch {
				signal?.throwIfAborted();
			}
			return undefined;
		};

		// 1. Check locally cached user-imported SMPL model in this browser's IndexedDB.
		try {
			const db = await openSmplDb();
			if (db) {
				const saved = await new Promise<
					{ name: string; bytes: Uint8Array } | undefined
				>((resolve) => {
					const tx = db.transaction(SMPL_STORE, "readonly");
					const req = tx.objectStore(SMPL_STORE).get(SMPL_KEY);
					req.onsuccess = () =>
						resolve(
							req.result as { name: string; bytes: Uint8Array } | undefined,
						);
					req.onerror = () => resolve(undefined);
					tx.onabort = () => resolve(undefined);
				});
				db.close();
				if (saved?.bytes) {
					const data = decodeSmplBytes(saved.name, saved.bytes);
					if (data) return { name: saved.name, data, custom: true };
				}
			}
		} catch {
			// ignore
		}
		// 2. Default bundled CC0 gender-neutral human model (public/human/neutral_human.npz).
		const bundled = await fetchSmpl(
			"human/neutral_human.npz",
			DEFAULT_HUMAN_NAME,
		);
		if (bundled) return bundled;
		return undefined;
	})();
	return pending.then((model) => {
		signal?.throwIfAborted();
		if (model) cachedDefaultSmpl = Promise.resolve(model);
		return model;
	});
}
