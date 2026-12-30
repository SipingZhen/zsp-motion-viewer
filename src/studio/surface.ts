import {
	DoubleSide,
	Matrix3,
	Matrix4,
	Mesh,
	Quaternion,
	Ray,
	Vector3,
	type BufferGeometry,
} from "three";
import { MeshBVH } from "three-mesh-bvh";
import type { Item } from "../view";

const trees = new WeakMap<BufferGeometry, MeshBVH>();
export type Patch = {
	body: Item;
	gap: number;
	point: Vector3;
	normal: Vector3;
	world: Matrix4;
};
export function surfaces(items: Item[]) {
	const meshes = items.flatMap((body) => {
		if (!body.body.visible) return [];
		body.body.updateWorldMatrix(true, true);
		const inverse = body.body.matrixWorld.clone().invert();
		const list: {
			tree: MeshBVH;
			local: Matrix4;
			bodyWorld: Matrix4;
			world: Matrix4;
			inverse: Matrix4;
			body: Item;
		}[] = [];
		body.geometry.traverseVisible((obj) => {
			if (!(obj instanceof Mesh) || !obj.geometry.attributes.position) return;
			let tree = trees.get(obj.geometry);
			if (!tree) {
				tree = new MeshBVH(obj.geometry, { indirect: true });
				trees.set(obj.geometry, tree);
			}
			list.push({
				body,
				tree,
				bodyWorld: new Matrix4(),
				local: inverse.clone().multiply(obj.matrixWorld),
				world: new Matrix4(),
				inverse: new Matrix4(),
			});
		});
		return list;
	});
	const pos = new Vector3(),
		rotation = new Quaternion(),
		ray = new Ray();
	return {
		update(row: number[]) {
			for (const m of meshes) {
				const { index, body } = m.body;
				if (index < 0) m.bodyWorld.copy(body.matrixWorld);
				else
					m.bodyWorld.compose(
						pos.fromArray(row, index),
						rotation.fromArray(row, index + 3),
						body.scale,
					);
				m.world.multiplyMatrices(m.bodyWorld, m.local);
				m.inverse.copy(m.world).invert();
			}
		},
		// Sample the low rim and center of the sole. Ignore overhead geometry and steep walls.
		probe(points: Vector3[], transform: Matrix4, z: number, tolerance: number) {
			if (!meshes.length) return;
			const center = new Vector3(),
				ring: Vector3[] = [];
			const p = new Vector3();
			for (const local of points) {
				p.copy(local).applyMatrix4(transform);
				if (p.z > z + 0.045) continue;
				center.add(p);
				ring.push(p.clone());
			}
			if (!ring.length) return;
			center.divideScalar(ring.length);
			const probes = [center];
			for (let j = 0; j < 8; j++) {
				const x = Math.cos((j * Math.PI) / 4),
					y = Math.sin((j * Math.PI) / 4);
				const edge = ring.reduce((a, b) =>
					x * (a.x - b.x) + y * (a.y - b.y) > 0 ? a : b,
				);
				if (!probes.includes(edge)) probes.push(edge);
			}
			let best: Patch | undefined;
			for (const m of meshes)
				for (const point of probes) {
					ray.origin.copy(point);
					ray.origin.z += 0.04;
					ray.direction.set(0, 0, -1);
					ray.applyMatrix4(m.inverse);
					const hit = m.tree.raycastFirst(ray, DoubleSide);
					if (!hit?.face) continue;
					const normal = hit.face.normal
						.clone()
						.applyNormalMatrix(new Matrix3().getNormalMatrix(m.world));
					if (normal.z < 0) normal.negate();
					if (normal.z < 0.35) continue;
					const gap = (point.z - hit.point.applyMatrix4(m.world).z) * normal.z;
					if (gap > tolerance || (best && Math.abs(best.gap) <= Math.abs(gap)))
						continue;
					best = {
						gap,
						point,
						normal,
						world: m.bodyWorld.clone(),
						body: m.body,
					};
				}
			return best;
		},
	};
}
