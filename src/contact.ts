import * as T from "three";
import { DEFAULT_CONTACT_MM, DEFAULT_NEAR_MM } from "./contactThresholds";
import { type Link, pose, type Robot } from "./robot";
import { contactMeshes, rigidChecker } from "./studio/selfCollision";
import type { Item } from "./view";

export type ContactKind = "ground" | "object" | "near" | "self";

export type ContactPoint = {
	kind: ContactKind;
	position: T.Vector3;
	a: string;
	b: string;
};

export type ContactSummary = {
	ground: number;
	object: number;
	near: number;
	self: number;
	byItem: Map<Item, ContactKind>;
	byMesh: Map<T.Mesh, ContactKind>;
	byBone: Map<number, ContactKind>;
	points: ContactPoint[];
};

export const CONTACT_COLORS: Record<
	ContactKind,
	{ color: number; emissive: number }
> = {
	ground: { color: 0x22c55e, emissive: 0x15803d },
	object: { color: 0xf59e0b, emissive: 0xb45309 },
	near: { color: 0xb47aff, emissive: 0x7432be },
	self: { color: 0xef4444, emissive: 0xb91c1c },
};

const KIND_PRIORITY: Record<ContactKind, number> = {
	ground: 1,
	near: 2,
	object: 3,
	self: 4,
};

function mergeKind(
	map: Map<unknown, ContactKind>,
	key: unknown,
	kind: ContactKind,
) {
	const prev = map.get(key);
	if (!prev || KIND_PRIORITY[kind] > KIND_PRIORITY[prev]) map.set(key, kind);
}

type LocalPart = {
	id: number;
	name: string;
	node: T.Object3D;
	link?: Link;
	boneIndex?: number;
	localBox: T.Box3;
	samples: T.Vector3[];
};

type RobotContactCache = {
	skinned?: T.SkinnedMesh;
	parts: LocalPart[];
	ignoredSelfPairs: Set<string>;
};

type HeightfieldInfo = {
	grid: number[][];
	rows: number;
	cols: number;
	spacing: number;
};

type MeshObbCache = {
	localBox: T.Box3;
	samples: T.Vector3[];
	heightfield?: HeightfieldInfo;
};

const robotCache = new WeakMap<Robot, RobotContactCache>();
const meshCache = new WeakMap<T.Mesh, MeshObbCache>();

// SMPL 24-joint parent hierarchy (for SkinnedMesh bone adjacency filtering)
const SMPL_PARENTS = [
	-1, 0, 0, 0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 9, 9, 12, 13, 14, 16, 17, 18, 19, 20,
	21,
];

function pairKey(a: number, b: number) {
	return a < b ? `${a}:${b}` : `${b}:${a}`;
}

function subsamplePoints(pts: T.Vector3[], maxCount = 48): T.Vector3[] {
	if (pts.length <= maxCount) return pts;
	const out: T.Vector3[] = [];
	// Always keep the 6 extreme points along +/- X, Y, Z for accurate ground & boundary contacts
	let minX = 0,
		maxX = 0,
		minY = 0,
		maxY = 0,
		minZ = 0,
		maxZ = 0;
	for (let i = 1; i < pts.length; i++) {
		const p = pts[i];
		if (p.x < pts[minX].x) minX = i;
		if (p.x > pts[maxX].x) maxX = i;
		if (p.y < pts[minY].y) minY = i;
		if (p.y > pts[maxY].y) maxY = i;
		if (p.z < pts[minZ].z) minZ = i;
		if (p.z > pts[maxZ].z) maxZ = i;
	}
	const extreme = new Set([minX, maxX, minY, maxY, minZ, maxZ]);
	for (const i of extreme) out.push(pts[i]);
	const remain = Math.max(1, maxCount - out.length);
	const step = Math.max(1, Math.floor(pts.length / remain));
	for (let i = 0; i < pts.length && out.length < maxCount; i += step) {
		if (!extreme.has(i)) out.push(pts[i]);
	}
	return out;
}

function getMeshCache(m: T.Mesh): MeshObbCache {
	const hit = meshCache.get(m);
	if (hit) return hit;
	const geo = m.geometry;
	const pos = geo.attributes.position;
	const localBox = new T.Box3();
	const raw: T.Vector3[] = [];
	if (pos) {
		const step = Math.max(1, Math.floor(pos.count / 256));
		for (let i = 0; i < pos.count; i += step) {
			const v = new T.Vector3().fromBufferAttribute(pos, i);
			localBox.expandByPoint(v);
			raw.push(v);
		}
		if (!geo.boundingBox) geo.computeBoundingBox();
		if (geo.boundingBox) localBox.union(geo.boundingBox);
	}
	const entry: MeshObbCache = {
		localBox,
		samples: subsamplePoints(raw, 48),
		heightfield: m.userData.heightfield as HeightfieldInfo | undefined,
	};
	meshCache.set(m, entry);
	return entry;
}

function collectLinkLocalPoints(
	robot: Robot,
	link: Link,
): {
	localBox: T.Box3;
	samples: T.Vector3[];
} | null {
	const meshes = contactMeshes(robot, link);
	if (!meshes.length) return null;

	link.node.updateMatrixWorld(true);
	const invNode = link.node.matrixWorld.clone().invert();
	const localBox = new T.Box3();
	const raw: T.Vector3[] = [];
	const tmpMat = new T.Matrix4();
	for (const m of meshes) {
		m.updateMatrixWorld(true);
		tmpMat.multiplyMatrices(invNode, m.matrixWorld);
		const pos = m.geometry.attributes.position;
		const step = Math.max(1, Math.floor(pos.count / 120));
		for (let i = 0; i < pos.count; i += step) {
			const v = new T.Vector3()
				.fromBufferAttribute(pos, i)
				.applyMatrix4(tmpMat);
			localBox.expandByPoint(v);
			raw.push(v);
		}
	}
	if (localBox.isEmpty()) return null;
	return { localBox, samples: subsamplePoints(raw, 42) };
}

type WorldObb = {
	center: T.Vector3;
	axes: [T.Vector3, T.Vector3, T.Vector3];
	half: [number, number, number];
	worldBox: T.Box3;
	invMatrix: T.Matrix4;
	localBox: T.Box3;
	worldSamples: T.Vector3[];
};

const _corners = Array.from({ length: 8 }, () => new T.Vector3());

function buildWorldObb(
	localBox: T.Box3,
	samples: T.Vector3[],
	matrixWorld: T.Matrix4,
): WorldObb {
	const min = localBox.min;
	const max = localBox.max;
	const worldBox = new T.Box3();
	let k = 0;
	for (let ix = 0; ix < 2; ix++) {
		for (let iy = 0; iy < 2; iy++) {
			for (let iz = 0; iz < 2; iz++) {
				_corners[k]
					.set(ix ? max.x : min.x, iy ? max.y : min.y, iz ? max.z : min.z)
					.applyMatrix4(matrixWorld);
				worldBox.expandByPoint(_corners[k]);
				k++;
			}
		}
	}
	const localCenter = localBox.getCenter(new T.Vector3());
	const localHalf = localBox.getSize(new T.Vector3()).multiplyScalar(0.5);
	const center = localCenter.clone().applyMatrix4(matrixWorld);

	const ax = new T.Vector3();
	const ay = new T.Vector3();
	const az = new T.Vector3();
	matrixWorld.extractBasis(ax, ay, az);
	const sx = ax.length() || 1;
	const sy = ay.length() || 1;
	const sz = az.length() || 1;
	ax.divideScalar(sx);
	ay.divideScalar(sy);
	az.divideScalar(sz);

	const worldSamples = samples.map((p) => p.clone().applyMatrix4(matrixWorld));
	return {
		center,
		axes: [ax, ay, az],
		half: [localHalf.x * sx, localHalf.y * sy, localHalf.z * sz],
		worldBox,
		invMatrix: matrixWorld.clone().invert(),
		localBox,
		worldSamples,
	};
}

// 15-axis Separating Axis Theorem for two OBBs expanded by margin
function obbIntersects(a: WorldObb, b: WorldObb, margin: number): boolean {
	if (
		a.worldBox.max.x + margin < b.worldBox.min.x ||
		a.worldBox.min.x - margin > b.worldBox.max.x ||
		a.worldBox.max.y + margin < b.worldBox.min.y ||
		a.worldBox.min.y - margin > b.worldBox.max.y ||
		a.worldBox.max.z + margin < b.worldBox.min.z ||
		a.worldBox.min.z - margin > b.worldBox.max.z
	) {
		return false;
	}
	const ha = [
		a.half[0] + margin * 0.5,
		a.half[1] + margin * 0.5,
		a.half[2] + margin * 0.5,
	];
	const hb = [
		b.half[0] + margin * 0.5,
		b.half[1] + margin * 0.5,
		b.half[2] + margin * 0.5,
	];
	const t = b.center.clone().sub(a.center);
	const R: number[][] = [
		[0, 0, 0],
		[0, 0, 0],
		[0, 0, 0],
	];
	const absR: number[][] = [
		[0, 0, 0],
		[0, 0, 0],
		[0, 0, 0],
	];
	const eps = 1e-6;
	for (let i = 0; i < 3; i++) {
		for (let j = 0; j < 3; j++) {
			const r = a.axes[i].dot(b.axes[j]);
			R[i][j] = r;
			absR[i][j] = Math.abs(r) + eps;
		}
	}
	const tA = [t.dot(a.axes[0]), t.dot(a.axes[1]), t.dot(a.axes[2])];
	// Test A's 3 axes
	for (let i = 0; i < 3; i++) {
		const ra = ha[i];
		const rb = hb[0] * absR[i][0] + hb[1] * absR[i][1] + hb[2] * absR[i][2];
		if (Math.abs(tA[i]) > ra + rb) return false;
	}
	// Test B's 3 axes
	for (let j = 0; j < 3; j++) {
		const ra = ha[0] * absR[0][j] + ha[1] * absR[1][j] + ha[2] * absR[2][j];
		const rb = hb[j];
		const proj = Math.abs(tA[0] * R[0][j] + tA[1] * R[1][j] + tA[2] * R[2][j]);
		if (proj > ra + rb) return false;
	}
	// Test 9 cross-product axes A_i x B_j
	for (let i = 0; i < 3; i++) {
		const i1 = (i + 1) % 3;
		const i2 = (i + 2) % 3;
		for (let j = 0; j < 3; j++) {
			const j1 = (j + 1) % 3;
			const j2 = (j + 2) % 3;
			const ra = ha[i1] * absR[i2][j] + ha[i2] * absR[i1][j];
			const rb = hb[j1] * absR[i][j2] + hb[j2] * absR[i][j1];
			const proj = Math.abs(tA[i2] * R[i1][j] - tA[i1] * R[i2][j]);
			if (proj > ra + rb) return false;
		}
	}
	return true;
}

// Check whether any real surface sample of A lies within `margin` of B's local box (or vice versa),
// returning the closest contact world point if found.
function findObbContactPoint(
	a: WorldObb,
	b: WorldObb,
	margin: number,
	requireSurfaceSample: boolean,
): T.Vector3 | null {
	if (!obbIntersects(a, b, margin)) return null;
	let bestDistSq = margin * margin;
	let bestPoint: T.Vector3 | null = null;
	const checkSamplesFast = (
		srcSamples: T.Vector3[],
		dstAxes: [T.Vector3, T.Vector3, T.Vector3],
		dstCenter: T.Vector3,
		dstHalf: [number, number, number],
	) => {
		for (const wp of srcSamples) {
			const dx = wp.x - dstCenter.x;
			const dy = wp.y - dstCenter.y;
			const dz = wp.z - dstCenter.z;
			const lx = dx * dstAxes[0].x + dy * dstAxes[0].y + dz * dstAxes[0].z;
			const ly = dx * dstAxes[1].x + dy * dstAxes[1].y + dz * dstAxes[1].z;
			const lz = dx * dstAxes[2].x + dy * dstAxes[2].y + dz * dstAxes[2].z;
			const cx = Math.max(-dstHalf[0], Math.min(dstHalf[0], lx));
			const cy = Math.max(-dstHalf[1], Math.min(dstHalf[1], ly));
			const cz = Math.max(-dstHalf[2], Math.min(dstHalf[2], lz));
			const ex = lx - cx;
			const ey = ly - cy;
			const ez = lz - cz;
			const dSq = ex * ex + ey * ey + ez * ez;
			if (dSq <= bestDistSq) {
				bestDistSq = dSq;
				const wx =
					dstCenter.x +
					dstAxes[0].x * cx +
					dstAxes[1].x * cy +
					dstAxes[2].x * cz;
				const wy =
					dstCenter.y +
					dstAxes[0].y * cx +
					dstAxes[1].y * cy +
					dstAxes[2].y * cz;
				const wz =
					dstCenter.z +
					dstAxes[0].z * cx +
					dstAxes[1].z * cy +
					dstAxes[2].z * cz;
				bestPoint = new T.Vector3(
					0.5 * (wp.x + wx),
					0.5 * (wp.y + wy),
					0.5 * (wp.z + wz),
				);
			}
		}
	};
	checkSamplesFast(a.worldSamples, b.axes, b.center, b.half);
	checkSamplesFast(b.worldSamples, a.axes, a.center, a.half);
	if (bestPoint) return bestPoint;
	if (!requireSurfaceSample) {
		return a.center.clone().lerp(b.center, 0.5);
	}
	return null;
}

function buildRobotContactCache(
	robot: Robot,
	currentRow: number[],
): RobotContactCache {
	let skinned: T.SkinnedMesh | undefined;
	robot.root.traverse((o) => {
		if (!skinned && o instanceof T.SkinnedMesh) skinned = o;
	});

	const parts: LocalPart[] = [];
	const parentMap = new Map<number, number>();

	if (skinned?.skeleton?.bones.length) {
		const geo = skinned.geometry;
		const pos = geo.attributes.position;
		const sIdx = geo.attributes.skinIndex;
		const sW = geo.attributes.skinWeight;
		const bones = skinned.skeleton.bones;
		const inverses = skinned.skeleton.boneInverses;
		if (pos && sIdx && sW) {
			const boneVerts: T.Vector3[][] = Array.from(
				{ length: bones.length },
				() => [],
			);
			const v = new T.Vector3();
			const useSmplParents = bones.length === SMPL_PARENTS.length;
			for (let i = 0; i < pos.count; i++) {
				let bestB = 0;
				let bestW = -1;
				for (let k = 0; k < 4; k++) {
					const w = sW.getComponent(i, k);
					if (w > bestW) {
						bestW = w;
						bestB = sIdx.getComponent(i, k);
					}
				}
				if (
					bestB >= 0 &&
					bestB < bones.length &&
					bestW > 0.25 &&
					inverses[bestB]
				) {
					v.fromBufferAttribute(pos, i)
						.applyMatrix4(skinned.bindMatrix)
						.applyMatrix4(inverses[bestB]);
					boneVerts[bestB].push(v.clone());
				}
			}
			for (let b = 0; b < bones.length; b++) {
				if (boneVerts[b].length < 4) continue;
				const localBox = new T.Box3();
				for (const pt of boneVerts[b]) localBox.expandByPoint(pt);
				const linkName =
					robot.links.find((l) => l.node.children.includes(bones[b]))?.name ??
					`bone_${b}`;
				parts.push({
					id: b,
					name: linkName,
					node: bones[b],
					boneIndex: b,
					localBox,
					samples: subsamplePoints(boneVerts[b], 44),
				});
				const p = useSmplParents
					? SMPL_PARENTS[b]
					: bones.indexOf(bones[b].parent as T.Bone);
				if (p !== undefined && p >= 0) parentMap.set(b, p);
			}
		}
	} else {
		// Rigid-link robot (URDF or BVH skeleton)
		const byName = new Map<string, Link>();
		for (const l of robot.links) byName.set(l.name, l);
		const meshPartIdByLink = new Map<string, number>();

		for (let i = 0; i < robot.links.length; i++) {
			const link = robot.links[i];
			const info = collectLinkLocalPoints(robot, link);
			if (!info) continue;
			const id = parts.length;
			meshPartIdByLink.set(link.name, id);
			parts.push({
				id,
				name: link.name,
				node: link.node,
				link,
				localBox: info.localBox,
				samples: info.samples,
			});
		}
		// Connect each mesh-bearing link to its nearest mesh-bearing ancestor (skipping empty _z/_y Euler links)
		for (const part of parts) {
			let cur = part.link?.parent;
			let guard = 0;
			while (cur && guard++ < 64) {
				const pid = meshPartIdByLink.get(cur);
				if (pid !== undefined) {
					parentMap.set(part.id, pid);
					break;
				}
				cur = byName.get(cur)?.parent;
			}
		}
	}

	// Build undirected kinematic adjacency to skip pairs within hop distance <= 2
	const adj = new Map<number, Set<number>>();
	for (const p of parts) adj.set(p.id, new Set());
	for (const [child, parent] of parentMap) {
		adj.get(child)?.add(parent);
		adj.get(parent)?.add(child);
	}
	const ignoredSelfPairs = new Set<string>();
	for (const p of parts) {
		const n1 = adj.get(p.id) ?? new Set<number>();
		for (const a of n1) {
			ignoredSelfPairs.add(pairKey(p.id, a));
			for (const b of adj.get(a) ?? []) {
				if (b !== p.id) ignoredSelfPairs.add(pairKey(p.id, b));
			}
		}
	}

	// Rest-pose calibration: any pair already touching/overlapping in rest pose is ignored
	pose(robot, robot.rest);
	const restObbs = parts.map((p) => {
		p.node.updateMatrixWorld(true);
		return buildWorldObb(p.localBox, p.samples, p.node.matrixWorld);
	});
	for (let i = 0; i < parts.length; i++) {
		for (let j = i + 1; j < parts.length; j++) {
			const key = pairKey(parts[i].id, parts[j].id);
			if (ignoredSelfPairs.has(key)) continue;
			if (findObbContactPoint(restObbs[i], restObbs[j], 0.015, true)) {
				ignoredSelfPairs.add(key);
			}
		}
	}
	// Restore current pose immediately
	pose(robot, currentRow);

	const entry: RobotContactCache = { skinned, parts, ignoredSelfPairs };
	robotCache.set(robot, entry);
	return entry;
}

function sampleHeightfieldContact(
	partSamples: T.Vector3[],
	mesh: T.Mesh,
	hf: HeightfieldInfo,
	margin: number,
): T.Vector3 | null {
	const inv = mesh.matrixWorld.clone().invert();
	const w = (hf.cols - 1) * hf.spacing;
	const h = (hf.rows - 1) * hf.spacing;
	const local = new T.Vector3();
	for (const wp of partSamples) {
		local.copy(wp).applyMatrix4(inv);
		const fx = (local.x + w * 0.5) / hf.spacing;
		const fy = (h * 0.5 - local.y) / hf.spacing;
		if (fx < 0 || fy < 0 || fx > hf.cols - 1 || fy > hf.rows - 1) continue;
		const c0 = Math.min(hf.cols - 2, Math.floor(fx));
		const r0 = Math.min(hf.rows - 2, Math.floor(fy));
		const tx = fx - c0;
		const ty = fy - r0;
		const z00 = hf.grid[r0][c0];
		const z10 = hf.grid[r0][c0 + 1];
		const z01 = hf.grid[r0 + 1][c0];
		const z11 = hf.grid[r0 + 1][c0 + 1];
		const zSurf =
			(z00 * (1 - tx) + z10 * tx) * (1 - ty) + (z01 * (1 - tx) + z11 * tx) * ty;
		if (local.z <= zSurf + margin && local.z >= zSurf - 0.12) {
			return new T.Vector3(local.x, local.y, zSurf).applyMatrix4(
				mesh.matrixWorld,
			);
		}
	}
	return null;
}

export function detectContacts(
	robot: Robot | undefined,
	items: Item[],
	currentRow: number[],
	selfMargin = DEFAULT_NEAR_MM / 1000,
	ignoreAssembly = true,
	contactMargin = DEFAULT_CONTACT_MM / 1000,
): ContactSummary {
	const byItem = new Map<Item, ContactKind>();
	const byMesh = new Map<T.Mesh, ContactKind>();
	const byBone = new Map<number, ContactKind>();
	const points: ContactPoint[] = [];
	let groundCount = 0;
	let objectCount = 0;
	let selfCount = 0,
		nearCount = 0;

	if (!robot) {
		return {
			ground: 0,
			object: 0,
			near: 0,
			self: 0,
			byItem,
			byMesh,
			byBone,
			points,
		};
	}

	const cache =
		robotCache.get(robot) ?? buildRobotContactCache(robot, currentRow);
	const itemByLink = new Map<Link, Item>();
	const sceneObjects: {
		item: Item;
		mesh: T.Mesh;
		obb: WorldObb;
		hf?: HeightfieldInfo;
	}[] = [];

	for (const item of items) {
		if (item.link) {
			itemByLink.set(item.link, item);
		} else if (item.body.visible) {
			item.body.updateMatrixWorld(true);
			item.body.traverseVisible((o) => {
				if (o instanceof T.Mesh && o.geometry?.attributes.position) {
					const mc = getMeshCache(o);
					if (!mc.localBox.isEmpty()) {
						sceneObjects.push({
							item,
							mesh: o,
							obb: buildWorldObb(mc.localBox, mc.samples, o.matrixWorld),
							hf: mc.heightfield,
						});
					}
				}
			});
		}
	}

	const obbs = cache.parts.map((part) => {
		part.node.updateMatrixWorld(true);
		return buildWorldObb(part.localBox, part.samples, part.node.matrixWorld);
	});

	const markPart = (part: LocalPart, kind: ContactKind) => {
		if (part.boneIndex !== undefined) {
			mergeKind(byBone as Map<unknown, ContactKind>, part.boneIndex, kind);
		}
		if (part.link) {
			const it = itemByLink.get(part.link);
			if (it) mergeKind(byItem as Map<unknown, ContactKind>, it, kind);
		}
	};

	// 1. Ground contact (Z <= contactMargin)
	for (let i = 0; i < cache.parts.length; i++) {
		const obb = obbs[i];
		if (obb.worldBox.min.z > contactMargin) continue;
		let minZ = Infinity;
		let sumX = 0,
			sumY = 0,
			cnt = 0;
		for (const wp of obb.worldSamples) {
			if (wp.z < minZ) minZ = wp.z;
			if (wp.z <= contactMargin) {
				sumX += wp.x;
				sumY += wp.y;
				cnt++;
			}
		}
		if (cnt > 0 && minZ <= contactMargin) {
			const part = cache.parts[i];
			markPart(part, "ground");
			groundCount++;
			points.push({
				kind: "ground",
				position: new T.Vector3(sumX / cnt, sumY / cnt, Math.max(0, minZ)),
				a: part.name,
				b: "Ground",
			});
		}
	}

	// 2. Object / terrain contact
	for (let i = 0; i < cache.parts.length; i++) {
		const part = cache.parts[i];
		const pObb = obbs[i];
		for (const obj of sceneObjects) {
			const pt = obj.hf
				? sampleHeightfieldContact(
						pObb.worldSamples,
						obj.mesh,
						obj.hf,
						contactMargin,
					)
				: findObbContactPoint(pObb, obj.obb, contactMargin, false);
			if (pt) {
				markPart(part, "object");
				mergeKind(byItem as Map<unknown, ContactKind>, obj.item, "object");
				mergeKind(byMesh as Map<unknown, ContactKind>, obj.mesh, "object");
				objectCount++;
				points.push({
					kind: "object",
					position: pt,
					a: part.name,
					b: obj.item.name,
				});
			}
		}
	}

	// Skinned meshes use the same bone proxies as the motion scan.
	if (cache.skinned) {
		for (const [i, pA] of cache.parts.entries()) {
			for (let j = i + 1; j < cache.parts.length; j++) {
				const pB = cache.parts[j];
				if (cache.ignoredSelfPairs.has(pairKey(pA.id, pB.id))) continue;
				const collision = findObbContactPoint(obbs[i], obbs[j], 0, true);
				const position =
					collision ??
					(selfMargin > 0
						? findObbContactPoint(obbs[i], obbs[j], selfMargin, true)
						: null);
				if (!position) continue;
				const kind = collision ? "self" : "near";
				markPart(pA, kind);
				markPart(pB, kind);
				if (collision) selfCount++;
				else nearCount++;
				points.push({ kind, position, a: pA.name, b: pB.name });
			}
		}
	} else {
		rigidChecker(robot, currentRow).check(
			currentRow,
			() => {},
			(a, b, kind, position) => {
				for (const link of [a, b]) {
					const item = itemByLink.get(link);
					if (item) mergeKind(byItem, item, kind);
				}
				if (kind === "self") selfCount++;
				else nearCount++;
				points.push({ kind, position, a: a.name, b: b.name });
			},
			selfMargin,
			ignoreAssembly,
		);
	}

	return {
		ground: groundCount,
		object: objectCount,
		near: nearCount,
		self: selfCount,
		byItem,
		byMesh,
		byBone,
		points,
	};
}

export function selfChecker(robot: Robot, row: number[]) {
	const cache = robotCache.get(robot) ?? buildRobotContactCache(robot, row);
	if (!cache.skinned) return rigidChecker(robot, row);
	return {
		mode: "skin" as const,
		check(current: number[], hit: (pair: string) => void) {
			for (const p of detectContacts(robot, [], current, 0).points)
				if (p.kind === "self") hit(`${p.a} ↔ ${p.b}`);
		},
	};
}
type SavedMat = {
	color: number;
	emissive: number;
};

const savedMats = new WeakMap<T.Material, SavedMat>();
const savedSkinColors = new WeakMap<T.BufferGeometry, Float32Array | null>();

export function originalColorHex(mat: T.Material | undefined) {
	if (!mat) return undefined;
	const saved = savedMats.get(mat);
	if (saved) return saved.color;
	const colored = mat as { color?: T.Color };
	return colored.color?.getHex();
}

function ensureUniqueMaterial(
	mesh: T.Mesh,
	claimed: Set<T.Material>,
	isSelected: boolean,
) {
	const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
	let changed = false;
	const next = mats.map((m) => {
		if (
			!m ||
			!(
				m instanceof T.MeshStandardMaterial ||
				m instanceof T.MeshPhongMaterial ||
				m instanceof T.MeshLambertMaterial
			)
		)
			return m;
		if (claimed.has(m)) {
			const c = m.clone();
			const base = savedMats.get(m);
			const color = base?.color ?? c.color.getHex();
			savedMats.set(c, {
				color,
				emissive: base?.emissive ?? (isSelected ? 0 : c.emissive.getHex()),
			});
			c.userData.contactBaseColor = color;
			claimed.add(c);
			changed = true;
			return c;
		}
		claimed.add(m);
		if (!savedMats.has(m)) {
			const color = m.color.getHex();
			savedMats.set(m, {
				color,
				emissive: isSelected ? 0 : m.emissive.getHex(),
			});
			m.userData.contactBaseColor = color;
		}
		return m;
	});
	if (changed) {
		mesh.material = Array.isArray(mesh.material) ? next : next[0];
	}
}

const _baseColor = new T.Color();
const _targetColor = new T.Color();

function updateSkinnedVertexColors(
	skinned: T.SkinnedMesh,
	byBone: Map<number, ContactKind> | undefined,
) {
	const geo = skinned.geometry;
	const posAttr = geo.attributes.position;
	const sIdx = geo.attributes.skinIndex;
	const sW = geo.attributes.skinWeight;
	if (!posAttr || !sIdx || !sW) return;
	const count = posAttr.count;
	let colorAttr = geo.attributes.color as T.BufferAttribute | undefined;

	if (!byBone || byBone.size === 0) {
		if (colorAttr) {
			const orig = savedSkinColors.get(geo);
			if (orig) {
				let dirty = false;
				for (let i = 0; i < count; i++) {
					const r = orig[i * 3],
						g = orig[i * 3 + 1],
						b = orig[i * 3 + 2];
					if (
						colorAttr.getX(i) !== r ||
						colorAttr.getY(i) !== g ||
						colorAttr.getZ(i) !== b
					) {
						colorAttr.setXYZ(i, r, g, b);
						dirty = true;
					}
				}
				if (dirty) colorAttr.needsUpdate = true;
			} else {
				let dirty = false;
				for (let i = 0; i < count; i++) {
					if (
						colorAttr.getX(i) !== 1 ||
						colorAttr.getY(i) !== 1 ||
						colorAttr.getZ(i) !== 1
					) {
						colorAttr.setXYZ(i, 1, 1, 1);
						dirty = true;
					}
				}
				if (dirty) colorAttr.needsUpdate = true;
			}
		}
		return;
	}

	if (!savedSkinColors.has(geo)) {
		if (colorAttr) {
			const snap = new Float32Array(count * 3);
			for (let i = 0; i < count; i++) {
				snap[i * 3] = colorAttr.getX(i);
				snap[i * 3 + 1] = colorAttr.getY(i);
				snap[i * 3 + 2] = colorAttr.getZ(i);
			}
			savedSkinColors.set(geo, snap);
		} else {
			savedSkinColors.set(geo, null);
		}
	}
	if (!colorAttr) {
		const arr = new Float32Array(count * 3).fill(1);
		colorAttr = new T.BufferAttribute(arr, 3);
		geo.setAttribute("color", colorAttr);
	}
	for (const mat of [skinned.material].flat()) {
		if (mat && !mat.vertexColors) {
			mat.vertexColors = true;
			mat.needsUpdate = true;
		}
	}

	const orig = savedSkinColors.get(geo);
	const cMap: Record<ContactKind, [number, number, number]> = {
		ground: [0.18, 0.92, 0.42],
		object: [1.0, 0.68, 0.12],
		near: [0.71, 0.48, 1],
		self: [1.0, 0.24, 0.24],
	};

	for (let i = 0; i < count; i++) {
		let r = orig ? orig[i * 3] : 1,
			g = orig ? orig[i * 3 + 1] : 1,
			b = orig ? orig[i * 3 + 2] : 1;
		let bestPrio = 0;
		let tintWeight = 0;
		let tintRgb: [number, number, number] | null = null;
		for (let k = 0; k < 4; k++) {
			const w = sW.getComponent(i, k);
			if (w <= 0.05) continue;
			const bone = sIdx.getComponent(i, k);
			const kind = byBone.get(bone);
			if (!kind) continue;
			const prio = KIND_PRIORITY[kind];
			if (prio > bestPrio) {
				bestPrio = prio;
				tintRgb = cMap[kind];
				tintWeight = w;
			} else if (prio === bestPrio) {
				tintWeight = Math.min(1, tintWeight + w);
			}
		}
		if (tintRgb && tintWeight > 0.08) {
			const alpha = Math.min(1, tintWeight * 1.15);
			r = r * (1 - alpha) + tintRgb[0] * alpha;
			g = g * (1 - alpha) + tintRgb[1] * alpha;
			b = b * (1 - alpha) + tintRgb[2] * alpha;
		}
		colorAttr.setXYZ(i, r, g, b);
	}
	colorAttr.needsUpdate = true;
}

const markerGeo = new T.SphereGeometry(0.022, 14, 10);
const markerMats: Record<ContactKind, T.MeshBasicMaterial> = {
	ground: new T.MeshBasicMaterial({
		color: 0x22c55e,
		transparent: true,
		opacity: 0.9,
		depthTest: false,
	}),
	object: new T.MeshBasicMaterial({
		color: 0xf59e0b,
		transparent: true,
		opacity: 0.92,
		depthTest: false,
	}),
	near: new T.MeshBasicMaterial({
		color: CONTACT_COLORS.near.color,
		transparent: true,
		opacity: 0.92,
		depthTest: false,
	}),
	self: new T.MeshBasicMaterial({
		color: 0xef4444,
		transparent: true,
		opacity: 0.95,
		depthTest: false,
	}),
};

export function applyContactVisuals(
	robot: Robot | undefined,
	items: Item[],
	selected: Item | undefined,
	summary: ContactSummary | undefined,
	markerGroup: T.Group,
) {
	// Ensure each rigid mesh has a unique material before tinting so no link or
	// sub-mesh bleeds tints into another and original materials are never leaked.
	const claimed = new Set<T.Material>();

	// 1. Update SkinnedMesh human vertex colors if present
	const rCache = robot ? robotCache.get(robot) : undefined;
	if (rCache?.skinned) {
		updateSkinnedVertexColors(rCache.skinned, summary?.byBone);
	} else if (robot) {
		robot.root.traverse((o) => {
			if (o instanceof T.SkinnedMesh) {
				updateSkinnedVertexColors(o, summary?.byBone);
			}
		});
	}

	// 2. Update rigid link & scene object materials
	for (const item of items) {
		const itemKind = summary?.byItem.get(item);
		const isSelected = item === selected;
		item.geometry.traverse((o) => {
			if (!(o instanceof T.Mesh) || o instanceof T.SkinnedMesh) return;
			if (summary) ensureUniqueMaterial(o, claimed, isSelected);
			const kind = summary?.byMesh.get(o) ?? itemKind;
			for (const m of [o.material].flat()) {
				if (
					!(
						m instanceof T.MeshStandardMaterial ||
						m instanceof T.MeshPhongMaterial ||
						m instanceof T.MeshLambertMaterial
					)
				)
					continue;
				const saved = savedMats.get(m);
				if (kind) {
					const palette = CONTACT_COLORS[kind];
					if (saved) _baseColor.setHex(saved.color);
					else _baseColor.copy(m.color);
					_targetColor.setHex(palette.color);
					m.color.copy(_baseColor).lerp(_targetColor, 0.58);
					m.emissive.setHex(palette.emissive);
				} else if (saved) {
					m.color.setHex(saved.color);
					m.emissive.setHex(item === selected ? 0x163962 : saved.emissive);
				}
			}
		});
	}

	// 3. Update 3D contact point marker spheres
	const pts = summary?.points ?? [];
	while (markerGroup.children.length < pts.length) {
		const dot = new T.Mesh(markerGeo, markerMats.ground);
		dot.renderOrder = 101;
		markerGroup.add(dot);
	}
	for (let i = 0; i < markerGroup.children.length; i++) {
		const dot = markerGroup.children[i] as T.Mesh;
		if (i < pts.length) {
			dot.visible = true;
			dot.position.copy(pts[i].position);
			dot.material = markerMats[pts[i].kind];
		} else {
			dot.visible = false;
		}
	}
}
