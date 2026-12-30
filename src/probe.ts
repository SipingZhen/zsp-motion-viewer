import * as T from "three";
import type { Clip } from "./motion";
import { pose, type Robot } from "./robot";
import { type Item, type Mark, point } from "./scene";

export type AxisDir = "+X" | "-X" | "+Y" | "-Y" | "+Z" | "-Z";
export const axisDirs: AxisDir[] = ["+X", "-X", "+Y", "-Y", "+Z", "-Z"];

export type Probe = {
	id: number;
	name: string;
	origin: Mark;
	rotation: [number, number, number]; // [roll, pitch, yaw] rad (ZYX)
	frame: "world" | "local";
	dir: AxisDir;
	includeGround: boolean;
	skipOrigin: boolean;
};

export type ProbeHit = {
	origin: T.Vector3;
	direction: T.Vector3;
	basis: T.Quaternion;
	hit?: {
		point: T.Vector3;
		distance: number;
		target: string;
	};
};

export function axisVector(dir: AxisDir) {
	switch (dir) {
		case "+X":
			return new T.Vector3(1, 0, 0);
		case "-X":
			return new T.Vector3(-1, 0, 0);
		case "+Y":
			return new T.Vector3(0, 1, 0);
		case "-Y":
			return new T.Vector3(0, -1, 0);
		case "+Z":
			return new T.Vector3(0, 0, 1);
		case "-Z":
			return new T.Vector3(0, 0, -1);
	}
}

export function probeFrame(probe: Probe) {
	const origin = point(probe.origin);
	const localRot = new T.Quaternion().setFromEuler(
		new T.Euler(probe.rotation[0], probe.rotation[1], probe.rotation[2], "ZYX"),
	);
	const basis = new T.Quaternion();
	if (probe.frame === "local" && probe.origin.item) {
		probe.origin.item.body.getWorldQuaternion(basis).multiply(localRot);
	} else {
		basis.copy(localRot);
	}
	basis.normalize();
	const direction = axisVector(probe.dir).applyQuaternion(basis).normalize();
	return { origin, basis, direction };
}

function isObjectVisible(obj: T.Object3D) {
	let o: T.Object3D | null = obj;
	while (o) {
		if (!o.visible) return false;
		o = o.parent;
	}
	return true;
}

const sharedRay = new T.Raycaster();
const tempBox = new T.Box3();
const tempPoint = new T.Vector3();

export function castProbe(probe: Probe, items: Item[]): ProbeHit {
	const { origin, basis, direction } = probeFrame(probe);
	sharedRay.set(origin, direction);
	sharedRay.near = 1e-4;
	sharedRay.far = Infinity;

	let bestDist = Infinity;
	let bestPoint: T.Vector3 | undefined;
	let bestTarget = "";

	// Ground plane Z = 0 intersection
	if (probe.includeGround && Math.abs(direction.z) > 1e-7) {
		const t = -origin.z / direction.z;
		if (t > 1e-4) {
			bestDist = t;
			bestPoint = origin.clone().addScaledVector(direction, t);
			bestTarget = "Ground";
		}
	}

	// Collect visible candidate meshes sorted by world bounding-box hit distance
	// so we can early-exit before testing distant high-poly meshes.
	const candidates: { mesh: T.Mesh; owner: string; boundDist: number }[] = [];
	for (const item of items) {
		if (probe.skipOrigin && probe.origin.item === item) continue;
		if (!isObjectVisible(item.geometry)) continue;
		item.geometry.traverseVisible((obj) => {
			if (!(obj instanceof T.Mesh)) return;
			let bb: T.Box3 | null = null;
			if (obj instanceof T.SkinnedMesh) {
				obj.computeBoundingBox();
				obj.computeBoundingSphere();
				bb = obj.boundingBox;
			} else {
				if (!obj.geometry.boundingBox) obj.geometry.computeBoundingBox();
				bb = obj.geometry.boundingBox;
			}
			if (!bb) return;
			tempBox.copy(bb).applyMatrix4(obj.matrixWorld);
			const hitPt = sharedRay.ray.intersectBox(tempBox, tempPoint);
			if (!hitPt) return;
			const d = origin.distanceTo(hitPt);
			if (d >= bestDist) return;
			candidates.push({ mesh: obj, owner: item.name, boundDist: d });
		});
	}
	candidates.sort((a, b) => a.boundDist - b.boundDist);

	for (const c of candidates) {
		if (c.boundDist >= bestDist) break;
		sharedRay.far = bestDist;
		const hits = sharedRay.intersectObject(c.mesh, false);
		for (const h of hits) {
			if (h.distance > 1e-4 && h.distance < bestDist) {
				bestDist = h.distance;
				bestPoint = h.point.clone();
				bestTarget = c.owner;
			}
		}
	}

	return {
		origin,
		direction,
		basis,
		hit: bestPoint
			? { point: bestPoint, distance: bestDist, target: bestTarget }
			: undefined,
	};
}

export function sampleProbe(
	probe: Probe,
	clip: Clip,
	robot: Robot | undefined,
	items: Item[],
) {
	const savedRootPos = robot?.root.position.clone();
	const savedRootQuat = robot?.root.quaternion.clone();
	const savedJoints = robot?.joints.map(
		(j) => [j.node.position.clone(), j.node.quaternion.clone()] as const,
	);
	const tracked = items.filter((o) => !o.link && o.index >= 0);
	const savedTracked = tracked.map(
		(o) => [o.body.position.clone(), o.body.quaternion.clone()] as const,
	);

	const count = Math.min(360, clip.rows.length);
	const indices = Array.from({ length: count }, (_, i) =>
		count === 1 ? 0 : Math.round((i * (clip.rows.length - 1)) / (count - 1)),
	);
	let hits = 0;
	try {
		const values = indices.map((idx) => {
			const row = clip.rows[idx];
			if (robot) pose(robot, row);
			for (const o of tracked) {
				o.body.position.fromArray(row, o.index);
				o.body.quaternion.fromArray(row, o.index + 3);
				o.body.updateMatrixWorld(true);
			}
			const res = castProbe(probe, items);
			if (res.hit) {
				hits++;
				return res.hit.distance;
			}
			return Number.NaN;
		});
		return { indices, values, hits };
	} finally {
		if (robot && savedRootPos && savedRootQuat && savedJoints) {
			robot.root.position.copy(savedRootPos);
			robot.root.quaternion.copy(savedRootQuat);
			robot.joints.forEach((j, i) => {
				j.node.position.copy(savedJoints[i][0]);
				j.node.quaternion.copy(savedJoints[i][1]);
			});
			robot.root.updateMatrixWorld(true);
		}
		tracked.forEach((o, i) => {
			o.body.position.copy(savedTracked[i][0]);
			o.body.quaternion.copy(savedTracked[i][1]);
			o.body.updateMatrixWorld(true);
		});
	}
}
