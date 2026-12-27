import { Euler, Quaternion, Vector3 } from "three";
import type { Robot } from "../robot";

// BVH channel order has already been converted to intrinsic ZYX by the parser.
export function readRotation(
	row: number[],
	k: number,
	out = new Quaternion(),
	euler = new Euler(),
) {
	return out.setFromEuler(euler.set(row[k + 2], row[k + 1], row[k], "ZYX"));
}
export function writeRotation(row: number[], k: number, q: Quaternion) {
	const e = new Euler().setFromQuaternion(q, "ZYX");
	row[k] = e.z;
	row[k + 1] = e.y;
	row[k + 2] = e.x;
}

// Each bone has its own local reflection F. The child offset must map
// from its opposite to itself under the parent's F. Represent F by the
// proper rotation -F so that R' = F_parent R F_child^-1 uses quaternions.
export function bvhReflection(
	robot: Robot,
	opposite: (name: string) => string,
) {
	const root = robot.links[0].name;
	const bones = robot.joints
		.filter((j) => j.eulerAxis === "z")
		.map((j) => {
			if (!j.node.parent) throw Error("Missing BVH parent");
			return {
				name: robot.joints[j.index - 7 + 2].name,
				parent: j.parent,
				index: j.index,
				offset: j.node.parent.position,
			};
		});
	const byName = new Map(bones.map((b) => [b.name, b]));
	const signs = [
		new Vector3(-1, 1, 1),
		new Vector3(1, -1, 1),
		new Vector3(1, 1, -1),
		new Vector3(-1, -1, -1),
	];
	const rotations = [
		new Quaternion(1, 0, 0, 0),
		new Quaternion(0, 1, 0, 0),
		new Quaternion(0, 0, 1, 0),
		new Quaternion(),
	];
	const bases = new Map<string, number>();
	for (const name of [root, ...bones.map((b) => b.name)]) {
		const bone = byName.get(name);
		const parent = bone ? bases.get(bone.parent) : undefined;
		const children = bones
			.filter((b) => b.parent === name)
			.map((b) => {
				const paired = byName.get(opposite(b.name));
				if (!paired || paired.parent !== opposite(b.parent))
					throw Error(`Incompatible BVH mirror pair · ${b.name}`);
				return { a: b.offset, b: paired.offset };
			});
		const scores = signs.map((sign) =>
			children.reduce(
				(s, { a, b }) => s + a.distanceToSquared(b.clone().multiply(sign)),
				0,
			),
		);
		// Prefer the inherited convention on short or underdetermined bones.
		// Mirrored SOMA limbs have opposite-signed offsets on all axes.
		const preferred = parent ?? 0;
		let best = preferred;
		for (const k of [3, 0, 1, 2]) if (scores[k] + 1e-8 < scores[best]) best = k;
		if (
			children.some(
				({ a, b }) => a.distanceTo(b.clone().multiply(signs[best])) > 0.04,
			)
		)
			throw Error(`Asymmetric BVH offsets · ${name}`);
		bases.set(name, best);
	}
	const basis = (name: string) => {
		const id = bases.get(name);
		if (id === undefined) throw Error("Missing BVH basis");
		return rotations[id];
	};
	const pairs = bones.map((b) => {
		const other = byName.get(opposite(b.name));
		if (!other) throw Error("Missing mirror joint");
		return {
			from: other.index,
			to: b.index,
			before: basis(b.parent),
			after: basis(b.name).clone().invert(),
		};
	});
	const world = rotations[1],
		local = basis(root).clone().invert();
	return (row: number[], out: number[]) => {
		new Quaternion()
			.fromArray(row, 3)
			.premultiply(world)
			.multiply(local)
			.normalize()
			.toArray(out, 3);
		for (const { from, to, before, after } of pairs)
			writeRotation(
				out,
				to,
				readRotation(row, from).premultiply(before).multiply(after),
			);
	};
}
