import {
	Box3,
	BufferAttribute,
	BufferGeometry,
	DoubleSide,
	Matrix4,
	Mesh,
	Ray,
	SkinnedMesh,
	Vector3,
} from "three";
import { MeshBVH } from "three-mesh-bvh";

import { type Link, pose, type Robot } from "../robot";

export function contactMeshes(robot: Robot, link: Link) {
	// Skeletons use generated proxies. Robot visuals never imply a collider.
	const group =
		robot.bvhHierarchy || robot.path === "builtin://smpl-human"
			? link.visual
			: link.collision;
	const meshes: Mesh[] = [];
	group.traverse((o) => {
		if (
			o instanceof Mesh &&
			!(o instanceof SkinnedMesh) &&
			o.geometry?.attributes.position
		)
			meshes.push(o);
	});
	return meshes;
}

type Detail = (
	a: Link,
	b: Link,
	kind: "near" | "self",
	position: Vector3,
) => void;
type Checker = {
	mode: "mesh" | "none";
	check: (
		row: number[],
		hit: (name: string) => void,
		detail?: Detail,
		margin?: number,
		ignoreAssembly?: boolean,
	) => void;
};
type Shape = { frame: Matrix4; mesh: Mesh; box: Box3 };
type Part = { link: Link; name: string; shapes: Shape[]; box: Box3 };
const trees = new WeakMap<BufferGeometry, MeshBVH>();
const checkers = new WeakMap<Robot, Checker>();

// BVH construction reorders indices. Never modify the renderer's geometry.
function tree(source: BufferGeometry) {
	const cached = trees.get(source);
	if (cached) return cached;
	const g = new BufferGeometry();
	g.setAttribute("position", source.getAttribute("position"));
	if (source.index) g.setIndex(source.index.clone());
	const bvh = new MeshBVH(g);
	g.boundsTree = bvh;
	trees.set(source, bvh);
	return bvh;
}
const ray = new Ray(new Vector3(), new Vector3(1, 0.371, 0.639).normalize());
const relative = new Matrix4();
function inside(inner: MeshBVH, outer: MeshBVH) {
	// Closed solids may overlap without their surfaces intersecting.
	ray.origin
		.fromBufferAttribute(inner.geometry.attributes.position, 0)
		.applyMatrix4(relative);
	return outer.raycast(ray, DoubleSide).length % 2 === 1;
}
function intersects(a: Shape, b: Shape) {
	if (!a.box.intersectsBox(b.box)) return false;
	const left = tree(a.mesh.geometry),
		right = tree(b.mesh.geometry);
	relative.copy(a.mesh.matrixWorld).invert().multiply(b.mesh.matrixWorld);
	if (left.intersectsGeometry(right.geometry, relative)) return true;
	if (a.box.containsBox(b.box) && inside(right, left)) return true;
	relative.invert();
	return b.box.containsBox(a.box) && inside(left, right);
}
function intersectsParts(a: Part, b: Part) {
	if (!a.box.intersectsBox(b.box)) return false;
	for (const sa of a.shapes)
		for (const sb of b.shapes) if (intersects(sa, sb)) return true;
	return false;
}

function closeBoxes(a: Box3, b: Box3, margin: number) {
	const dx = Math.max(0, a.min.x - b.max.x, b.min.x - a.max.x);
	const dy = Math.max(0, a.min.y - b.max.y, b.min.y - a.max.y);
	const dz = Math.max(0, a.min.z - b.max.z, b.min.z - a.max.z);
	return dx * dx + dy * dy + dz * dz <= margin * margin;
}
// Work in metres even for meshes with a nonuniform URDF or glTF scale.
// Bake scale/shear into local vertices once for scaled meshes.
const metricGeometry = new WeakMap<Mesh, BufferGeometry>();
function metricTree(shape: Shape) {
	const { mesh } = shape;
	let geo = metricGeometry.get(mesh);
	if (!geo) {
		const transform = shape.frame.clone().invert().multiply(mesh.matrixWorld);
		const pos = mesh.geometry.attributes.position;
		const vertices = new Float32Array(pos.count * 3);
		const v = new Vector3();
		for (let i = 0; i < pos.count; i++)
			v.fromBufferAttribute(pos, i)
				.applyMatrix4(transform)
				.toArray(vertices, i * 3);
		geo = new BufferGeometry();
		geo.setAttribute("position", new BufferAttribute(vertices, 3));
		geo.setIndex(mesh.geometry.index);
		metricGeometry.set(mesh, geo);
	}
	return tree(geo);
}
// Prune whole subtrees before comparing triangles. Both triangles and
// witness points are in the second link's metric frame.
function contactPoint(a: Part, b: Part, margin: number, collision: boolean) {
	if (!closeBoxes(a.box, b.box, margin)) return;
	const query = new Box3(),
		other = new Box3(),
		first = new Vector3(),
		second = new Vector3();
	for (const sa of a.shapes)
		for (const sb of b.shapes) {
			if (!closeBoxes(sa.box, sb.box, margin)) continue;
			if (collision && !intersects(sa, sb)) continue;
			const left = metricTree(sa),
				right = metricTree(sb);
			relative.copy(sb.frame).invert().multiply(sa.frame);
			const bound = collision ? 1e-8 : margin + 1e-8;
			const overlaps = (box: Box3) => closeBoxes(query, box, bound);
			const center = sb.box
				.getCenter(new Vector3())
				.applyMatrix4(sa.frame.clone().invert());
			const point = new Vector3();
			const found = left.shapecast({
				boundsTraverseOrder: (box) => box.distanceToPoint(center),
				intersectsBounds(box) {
					query.copy(box).applyMatrix4(relative);
					return right.shapecast({
						intersectsBounds: overlaps,
						intersectsRange: () => true,
					});
				},
				intersectsTriangle(t) {
					t.a.applyMatrix4(relative);
					t.b.applyMatrix4(relative);
					t.c.applyMatrix4(relative);
					t.needsUpdate = true;
					query.setFromPoints([t.a, t.b, t.c]);
					query.getCenter(point);
					return right.shapecast({
						boundsTraverseOrder: (box) => box.distanceToPoint(point),
						intersectsBounds: overlaps,
						intersectsTriangle(u) {
							if (!overlaps(other.setFromPoints([u.a, u.b, u.c]))) return false;
							// three-mesh-bvh 0.9 omits the two optional witnesses in its typings.
							const distance = t.distanceToTriangle as (
								tri: typeof u,
								p: Vector3,
								q: Vector3,
							) => number;
							return distance.call(t, u, first, second) <= bound;
						},
					});
				},
			});
			if (found) return first.lerp(second, 0.5).applyMatrix4(sb.frame);
			if (collision)
				return sa.box.clone().intersect(sb.box).getCenter(new Vector3());
		}
}
function update(parts: Part[]) {
	for (const part of parts) {
		part.box.makeEmpty();
		for (const { mesh, box } of part.shapes) {
			const g = mesh.geometry;
			if (!g.boundingBox) g.computeBoundingBox();
			if (g.boundingBox) box.copy(g.boundingBox).applyMatrix4(mesh.matrixWorld);
			part.box.union(box);
		}
	}
}
// Keep the root and each movable joint. Fixed covers and sensors belong to
// their parent's rigid body, even when drawn with separate meshes.
function rigidPath(link: Link, links: Map<string, Link>) {
	const path: Link[] = [];
	let current: Link | undefined = link;
	while (current) {
		const parent: Link | undefined = links.get(current.parent);
		if (!parent || current.type !== "fixed") path.push(current);
		current = parent;
	}
	return path.reverse();
}

// Only cap the purple warning. Independent branches (e.g. two legs or
// a hand and a hip) keep the selected distance even if close at rest.
function proximityLimit(a: Link, b: Link, paths: Map<Link, Link[]>) {
	const x = paths.get(a),
		y = paths.get(b);
	if (!x || !y) return Infinity;
	let common = 0;
	while (common < x.length && x[common] === y[common]) common++;
	if (!common) return Infinity;
	const steps = x.length + y.length - 2 * common;
	if (!steps) return 0;
	const pair = [a.name.toLowerCase(), b.name.toLowerCase()];
	const has = (part: string) => pair.some((name) => name.includes(part));
	if (common < Math.min(x.length, y.length)) {
		if (steps <= 4 && has("waist") && has("hip")) return 0.01;
		return Infinity;
	}
	if (steps <= 3 && has("head") && has("shoulder")) return 0.02;
	if (steps === 1) return 0;
	if (steps > 3) return Infinity;
	if (has("wrist") || has("hand")) return 0.02;
	if (steps === 2 || has("pelvis") || has("shoulder")) return 0.01;
	return 0.02;
}

function build(robot: Robot, row: number[]): Checker {
	const links = new Map(robot.links.map((l) => [l.name, l]));
	const parts: Part[] = [];
	for (const l of robot.links) {
		const shapes = contactMeshes(robot, l)
			.filter((m) => m.geometry.attributes.position.count >= 3)
			.map((mesh) => ({ mesh, frame: l.node.matrixWorld, box: new Box3() }));
		if (shapes.length)
			parts.push({ link: l, name: l.name, shapes, box: new Box3() });
	}
	// Euler rigs may contain empty intermediate links. Ignore the nearest
	// geometry-bearing ancestor, but keep independent siblings eligible.
	const names = new Set(parts.map((p) => p.name));
	const parents = new Map<string, string>();
	for (const p of parts) {
		let parent = links.get(p.name)?.parent;
		while (parent && !names.has(parent)) parent = links.get(parent)?.parent;
		if (parent) parents.set(p.name, parent);
	}
	const paths = new Map(parts.map((p) => [p.link, rigidPath(p.link, links)]));
	const pairs: { a: Part; b: Part; name: string; limit: number }[] = [];
	// BVH bones can share a joint centre even on different branches. Calibrate
	// those skeleton proxies only. URDF intersections at rest must be reported.
	if (robot.bvhHierarchy) {
		pose(robot, robot.rest);
		update(parts);
	}
	try {
		for (const [i, a] of parts.entries()) {
			for (const b of parts.slice(i + 1)) {
				if (parents.get(a.name) === b.name || parents.get(b.name) === a.name)
					continue;
				if (robot.bvhHierarchy && intersectsParts(a, b)) continue;
				pairs.push({
					a,
					b,
					// Keep the existing exclusion for two successive mesh joints.
					limit:
						parents.get(parents.get(a.name) ?? "") === b.name ||
						parents.get(parents.get(b.name) ?? "") === a.name
							? 0
							: proximityLimit(a.link, b.link, paths),
					name: `${a.name} ↔ ${b.name}`,
				});
			}
		}
	} finally {
		if (robot.bvhHierarchy) pose(robot, row);
	}
	return {
		mode: pairs.length ? "mesh" : "none",
		check(_row, hit, detail, margin = 0, ignoreAssembly = true) {
			update(parts);
			for (const { a, b, name, limit } of pairs) {
				const collision = intersectsParts(a, b);
				if (collision) hit(name);
				if (!detail) continue;
				const distance = ignoreAssembly ? Math.min(margin, limit) : margin;
				if (!collision && distance <= 0) continue;
				const point = contactPoint(a, b, distance, collision);
				if (point) detail(a.link, b.link, collision ? "self" : "near", point);
			}
		},
	};
}

// The caller has already applied this frame's pose.
export function rigidChecker(robot: Robot, row: number[]) {
	let checker = checkers.get(robot);
	if (!checker) {
		checker = build(robot, row);
		checkers.set(robot, checker);
	}
	return checker;
}
