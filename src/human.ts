import * as T from "three";
import {
	createBuiltInHumanMesh,
	createOfficialSmplMesh,
	isOfficialSmplModelFile,
	officialSmplJointOffsets,
	smplMaterial,
} from "./humanMesh";
import type { Clip } from "./motion";
import { matrix, recordedRate } from "./motion";
import { normalizeFields, type Fields } from "./motion/adapters";
import { numpy } from "./motion/numpy";
import { unpickle } from "./motion/pickle";
import { lowest, pose, type Link, type Robot } from "./robot";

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
	{ name: "left_shoulder", parent: "left_collar", offset: [0.105, -0.005, -0.005] },
	{ name: "right_shoulder", parent: "right_collar", offset: [-0.105, -0.005, -0.005] },
	{ name: "left_elbow", parent: "left_shoulder", offset: [0.265, -0.012, -0.008] },
	{ name: "right_elbow", parent: "right_shoulder", offset: [-0.265, -0.012, -0.008] },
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

export function buildSmplHuman(
	name = "SMPL Neutral",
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
		: { offsets: undefined, pelvisShift: [0, 0, 0] as [number, number, number] };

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

		const offVec = new T.Vector3(
			...(officialOffsets?.[defIdx] ?? def.offset),
		);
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
		if (jCount === 17)
			return { rows: arr, jointsCount: 17, kind: "h36m17" };
		if (jCount === 21)
			return { rows: arr, jointsCount: 21, kind: "kit21" };
	}
	return null;
}

function isMotionX322(d: Fields) {
	const m = matrix(d.motion);
	return m.length > 0 && m[0].length === 322 && !d.joint_names && !d.dof_names;
}

export function isSmplHumanData(d: Fields): boolean {
	if (isMotionX322(d)) return true;
	if (findJointPositionField(d)) return true;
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
			matrix(d.pose_body).length > 0 ||
			matrix(d.body_pose).length > 0 ||
			matrix(d.smpl_poses).length > 0 ||
			matrix(d.full_pose).length > 0 ||
			matrix(d.poses_6d).length > 0 ||
			matrix(d.rot6d).length > 0;
		if (hasPose) return true;
	}
	// AMASS / 3DPW / AIST++-like poses array with trans/transl and no robot joint_names
	if (!d.joint_names && !d.dof_names) {
		const poses = matrix(d.poses ?? d.pose);
		const cols = poses[0]?.length ?? 0;
		if (
			poses.length > 0 &&
			[63, 66, 69, 72, 132, 144, 156, 165, 189, 207, 216].includes(cols) &&
			(matrix(d.trans).length === poses.length ||
				matrix(d.transl).length === poses.length ||
				matrix(d.pred_cam_t).length === poses.length ||
				d.gender !== undefined ||
				d.mocap_framerate !== undefined ||
				d.mocap_frame_rate !== undefined)
		)
			return true;
	}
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
	const fps = recordedRate(d)?.fps ?? defaultFps;
	const times = Array.from({ length: n }, (_, i) => i / fps);

	// Auto-detect mm/cm -> m scaling and Y-up -> Z-up from frame 0 torso height
	const f0 = framesPts[0];
	const torsoVec0 = f0[15].clone().sub(f0[0]);
	const torsoLen = torsoVec0.length();
	const scale = torsoLen > 200 ? 0.001 : torsoLen > 20 ? 0.01 : 1;
	const explicitUp = String(d.up_axis || "").toUpperCase();
	const isYUp =
		explicitUp === "Y" ||
		(explicitUp !== "Z" && Math.abs(torsoVec0.y) >= Math.abs(torsoVec0.z));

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
	return {
		name,
		rows,
		fps,
		times,
		tracks: [],
		source: `${labelMap[info.kind]} · ${isYUp ? "Y-up → Z-up" : "Z-up"} · ${n} frames`,
	};
}

export function convertSmplMotion(
	name: string,
	d: Fields,
	human: Robot,
): Clip {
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
				fps: d.fps ?? 30,
				root_orient: m.map((r) => r.slice(0, 3)),
				pose_body: m.map((r) => r.slice(3, 66)),
				...(hasTrans ? { trans } : {}),
			},
			human,
		);
	}

	// 2. Handle 3D joint-position human datasets (HumanML3D, KIT-ML, H36M, SMPL 3D joints)
	const posInfo = findJointPositionField(d);
	if (posInfo) return convertJointPositionsToSmpl(name, d, human, posInfo);

	const posesFull = matrix(
		d.poses ?? d.pose ?? d.smpl_poses ?? d.full_pose ?? d.poses_6d ?? d.rot6d,
	);
	const bodyPose = matrix(d.pose_body ?? d.body_pose);
	const rootOrient = matrix(d.root_orient ?? d.global_orient);
	const rawTrans = matrix(
		d.trans ??
			d.transl ??
			d.root_pos ??
			d.root_trans ??
			d.smpl_trans ??
			d.pred_cam_t ??
			d.trans_world,
	);
	// AIST++ stores smpl_trans scaled by smpl_scaling (~93.0)
	const smplScaleRaw = Array.isArray(d.smpl_scaling)
		? Number(d.smpl_scaling[0])
		: Number(d.smpl_scaling);
	const transScale =
		Number.isFinite(smplScaleRaw) && smplScaleRaw > 1 ? 1 / smplScaleRaw : 1;
	const trans =
		transScale === 1
			? rawTrans
			: rawTrans.map((r) => r.map((v) => v * transScale));

	const n = posesFull.length || bodyPose.length || rootOrient.length;
	if (!n) throw Error("No SMPL pose frames found");

	const fps = recordedRate(d)?.fps ?? (d.smpl_scaling ? 60 : 30);
	const timeField = d.time ?? d.times ?? d.timestamp ?? d.timestamps;
	const timeCol = matrix(timeField);
	if (timeField !== undefined && (timeCol.length !== n || timeCol[0].length !== 1 ||
		timeCol.some((row, i) => i > 0 && row[0] <= timeCol[i - 1][0])))
		throw Error("Time must increase strictly in seconds, one value per frame.");
	const times = Array.from({ length: n }, (_, i) =>
		timeCol.length === n ? timeCol[i][0] - timeCol[0][0] : i / fps,
	);

	// Detect body representation: axis-angle (3), quat (4), rot6d (6), or 3x3 rotmat (9)
	const bodySrc = bodyPose.length ? bodyPose : posesFull;
	const hasEmbeddedRoot =
		!bodyPose.length && posesFull.length > 0 && !rootOrient.length;
	const bodyCols = bodySrc[0]?.length ?? 0;
	const isRotMat = [189, 198, 207, 216].includes(bodyCols); // 21/22/23/24 * 9
	const isRot6d =
		d.poses_6d !== undefined ||
		d.rot6d !== undefined ||
		[126, 132, 138, 144].includes(bodyCols); // 21/22/23/24 * 6
	const isQuatBody =
		!hasEmbeddedRoot && [84, 92, 96].includes(bodyCols); // 21/23/24 * 4
	const stride = isRotMat ? 9 : isRot6d ? 6 : isQuatBody ? 4 : 3;

	const decodeJoint = (arr: number[], off: number) => {
		if (isRotMat) return rotmatToQuat(arr, off);
		if (isRot6d) return rot6dToQuat(arr, off);
		if (isQuatBody)
			return new T.Quaternion(
				arr[off],
				arr[off + 1],
				arr[off + 2],
				arr[off + 3],
			).normalize();
		return rotvecToQuat(arr[off], arr[off + 1], arr[off + 2]);
	};

	// Sample frame 0 root orientation to auto-detect Y-up (raw SMPL/AIST++/WHAM/SONIC) vs Z-up (AMASS).
	const getRawRootQuat = (i: number) => {
		if (rootOrient.length === n) {
			const r = rootOrient[i];
			if (r.length === 9) return rotmatToQuat(r, 0);
			if (r.length === 6) return rot6dToQuat(r, 0);
			if (r.length === 4) {
				const wxyz = String(d.quat_order || "").toLowerCase() === "wxyz";
				return wxyz
					? new T.Quaternion(r[1], r[2], r[3], r[0]).normalize()
					: new T.Quaternion(r[0], r[1], r[2], r[3]).normalize();
			}
			return rotvecToQuat(r[0], r[1], r[2]);
		}
		if (hasEmbeddedRoot && posesFull[i].length >= stride) {
			return decodeJoint(posesFull[i], 0);
		}
		return new T.Quaternion();
	};

	const q0 = getRawRootQuat(0);
	const upTest = new T.Vector3(0, 1, 0).applyQuaternion(q0);
	const explicitUp = String(d.up_axis || "").toUpperCase();
	const needsYtoZ =
		explicitUp === "Y" ||
		(explicitUp !== "Z" && Math.abs(upTest.y) > Math.abs(upTest.z));
	const yToZQuat = new T.Quaternion().setFromAxisAngle(
		new T.Vector3(1, 0, 0),
		Math.PI / 2,
	);

	const euler = new T.Euler(0, 0, 0, "ZYX");
	const numBodyJoints = SMPL_JOINTS.length - 1;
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

		const src = bodySrc[i] ?? [];
		const baseOffset = hasEmbeddedRoot ? stride : 0;
		for (let j = 0; j < numBodyJoints; j++) {
			const off = baseOffset + j * stride;
			if (off + stride > src.length) break;
			const q = decodeJoint(src, off);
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
		: bodyCols >= 165
			? "SMPL-X"
			: bodyCols >= 156
				? "SMPL-H (AMASS)"
				: isRot6d
					? "SMPL (6D)"
					: isRotMat
						? "SMPL (RotMat)"
						: "SMPL";
	return {
		name,
		rows,
		fps,
		times,
		tracks: [],
		source: `${label} · ${needsYtoZ ? "Y-up → Z-up" : "Z-up"} · ${n} frames`,
	};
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
		const lF = lFootL ? lFootL.node.getWorldPosition(new T.Vector3()) : lA.clone();
		const rF = rFootL ? rFootL.node.getWorldPosition(new T.Vector3()) : rA.clone();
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
	});
}

export async function saveSmplNeutral(name: string, bytes: Uint8Array) {
	try {
		const db = await openSmplDb();
		if (!db) return;
		await new Promise<void>((resolve) => {
			const tx = db.transaction(SMPL_STORE, "readwrite");
			tx.objectStore(SMPL_STORE).put({ name, bytes }, SMPL_KEY);
			tx.oncomplete = () => resolve();
			tx.onerror = () => resolve();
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

let cachedDefaultSmpl:
	| Promise<{ name: string; data: Fields } | undefined>
	| undefined;

export function loadDefaultSmplNeutral(signal?: AbortSignal): Promise<
	{ name: string; data: Fields } | undefined
> {
	if (cachedDefaultSmpl) return cachedDefaultSmpl;
	const pending = (async () => {
		const metaEnv = (import.meta as { env?: { BASE_URL?: string } }).env;
		const base = (metaEnv?.BASE_URL || "/").replace(/\/?$/, "/");
		const fetchSmpl = async (
			relPath: string,
			displayName?: string,
		): Promise<{ name: string; data: Fields } | undefined> => {
			if (typeof fetch === "undefined") return undefined;
			try {
				const r = await fetch(`${base}${relPath}`, { signal });
				if (!r.ok) return undefined;
				const ct = r.headers.get("content-type") || "";
				if (ct.includes("text/html")) return undefined;
				const bytes = new Uint8Array(await r.arrayBuffer());
				const fileName = relPath.split("/").pop() || "SMPL_NEUTRAL.npz";
				const data = decodeSmplBytes(fileName, bytes);
				if (data) return { name: displayName ?? fileName, data };
			} catch {
				signal?.throwIfAborted();
				// try next candidate
			}
			return undefined;
		};

		// 1. Check optional user-hosted official SMPL_NEUTRAL.{npz,pkl}
		for (const rel of [
			"smpl/SMPL_NEUTRAL.npz",
			"smpl/SMPL_NEUTRAL.pkl",
			"smpl/SMPLH_NEUTRAL.npz",
			"smpl/SMPLX_NEUTRAL.npz",
		]) {
			const hit = await fetchSmpl(rel);
			if (hit) return hit;
		}
		// 2. Check locally cached official SMPL_NEUTRAL dropped into browser (IndexedDB)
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
				});
				db.close();
				if (saved?.bytes) {
					const data = decodeSmplBytes(saved.name, saved.bytes);
					if (data) return { name: saved.name, data };
				}
			}
		} catch {
			// ignore
		}
		// 3. Default bundled CC0 realistic gender-neutral human model (public/human/neutral_human.npz)
		const bundled = await fetchSmpl(
			"human/neutral_human.npz",
			"SMPL Neutral",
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
