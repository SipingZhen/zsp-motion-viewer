import * as T from "three";
import { clone } from "three/examples/jsm/utils/SkeletonUtils.js";
import { pose, type Robot } from "../robot";

// Exclude picking references, which point back into the live scene graph.
export function withoutOwners<TValue>(root: T.Object3D, fn: () => TValue) {
	const owners = new Map<T.Object3D, unknown>();
	root.traverse((o) => {
		if (o.userData.owner) {
			owners.set(o, o.userData.owner);
			delete o.userData.owner;
		}
	});
	try {
		return fn();
	} finally {
		for (const [obj, owner] of owners) obj.userData.owner = owner;
	}
}
export function ghost(
	robot: Robot,
	settings?: import("../Ghosts").GhostSettings,
	offset = 0,
	solid = false,
) {
	const material = solid
		? new T.MeshStandardMaterial({ color: 0x6dbafa, roughness: 0.65 })
		: new T.MeshBasicMaterial({
				color: offset < 0 ? 0x31dbed : offset > 0 ? 0xff9c45 : 0x6dbafa,
				transparent: true,
				opacity: 0.32 / Math.sqrt(Math.abs(offset) || 1),
				depthWrite: false,
				side: T.FrontSide,
			});
	const root = withoutOwners(robot.root, () => clone(robot.root)) as T.Group;
	const nodes: T.Object3D[] = [];
	root.traverse((o) => nodes.push(o));
	const map = new Map<T.Object3D, T.Object3D>();
	let index = 0;
	robot.root.traverse((o) => map.set(o, nodes[index++]));
	const visuals = new Set<T.Object3D>();
	const selected = robot.links.find((l) => l.name === settings?.link);
	const marker = new T.SphereGeometry(0.025, 10, 8);
	for (const link of robot.links) {
		if (
			selected &&
			link !== selected &&
			!(settings?.branch && selected.node.getObjectById(link.node.id))
		)
			continue;
		let rigid = false;
		link.visual.traverse((o) => {
			if (selected && o instanceof T.SkinnedMesh) return;
			if (o instanceof T.Mesh) rigid = true;
			visuals.add(o);
		});
		if (selected && !rigid)
			map.get(link.node)?.add(new T.Mesh(marker, material));
	}
	for (const [source, obj] of map) {
		if (obj instanceof T.Mesh) {
			obj.visible = visuals.has(source);
			obj.material = material;
			obj.renderOrder = 5;
			obj.castShadow = solid;
			obj.receiveShadow = false;
		} else if (obj instanceof T.Line || obj instanceof T.Points)
			obj.visible = false;
		else obj.visible = true;
	}
	const copy = {
		...robot,
		root,
		joints: robot.joints.map((j) => ({
			...j,
			node: map.get(j.node) as T.Group,
		})),
	};
	return {
		root,
		update: (row: number[]) => pose(copy, row),
		dispose() {
			root.removeFromParent();
			root.traverse((o) => {
				if (o instanceof T.SkinnedMesh) o.skeleton.dispose();
			});
			marker.dispose();
			material.dispose();
		},
	};
}
