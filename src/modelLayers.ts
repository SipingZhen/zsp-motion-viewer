import * as T from "three";
import { applyContactVisuals, detectContacts } from "./contact";
import { centerOfMass, marker } from "./inertia";
import { pose } from "./robot";
import { apply, type ModelView } from "./scene";

export type Proximity = {
	contactMm: number;
	nearMm: number;
	ignoreAssembly: boolean;
};

// Each viewport owns its helpers. Robot meshes belong to the model library
// and can move between groups without cloning or replacing their materials.
export function modelLayers() {
	const group = new T.Group();
	const balance = marker(0.027, 0xffd04e);
	balance.renderOrder = 99;
	const root = new T.Group();
	const path = new T.Line(
		new T.BufferGeometry(),
		new T.LineBasicMaterial({ color: 0x92c5ef, fog: false }),
	);
	const contactMarkers = new T.Group();
	root.add(group, balance, path, contactMarkers);
	function update(
		s: ModelView,
		prev: ModelView | undefined,
		options: Proximity,
	) {
		const has = (n: string) => s.flags.includes(n);
		const changed = prev?.items !== s.items;
		if (changed) {
			if (prev?.flags.includes("Contacts"))
				applyContactVisuals(
					prev.robot,
					prev.items,
					undefined,
					undefined,
					contactMarkers,
				);
			group.clear();
			if (s.robot) group.add(s.robot.root);
			for (const item of s.items) if (!item.link) group.add(item.body);
		}
		if (changed || s.flags !== prev?.flags || prev?.selected !== s.selected) {
			for (const item of s.items) {
				const l = item.link;
				if (item.source) item.body.visible = has("Meshes");
				if (l) {
					l.frame.visible = has("Frames");
					l.arrow.visible = has("Joints") && l.index >= 0;
					l.collision.visible = has("Collision");
					for (const part of l.visual.children)
						part.visible =
							has("Visual") && (!part.userData.meshPath || has("Meshes"));
					if (l.inertial) {
						l.inertial.center.visible = has("Centers");
						if (l.inertial.shape) l.inertial.shape.visible = has("Inertia");
					}
				}
				// Only blend collisions when this link also has a visible surface.
				const overlay =
					l?.visual.children.some((part) => part.visible) ?? false;
				for (const obj of [item.geometry, l?.collision])
					obj?.traverse((o) => {
						if (o instanceof T.Mesh) {
							o.userData.owner = item;
							for (const m of [o.material].flat()) {
								// Keep model colors stable as the grid fades into the distance.
								m.fog = false;
								m.wireframe = has("Wire");
								if (obj !== item.geometry) {
									if (m.transparent !== overlay) m.needsUpdate = true;
									m.transparent = overlay;
									m.opacity = overlay ? 0.68 : 1;
									m.depthWrite = !overlay;
									m.polygonOffset = overlay;
									continue;
								}
								if (m.emissive)
									m.emissive.setHex(item === s.selected ? 0x163962 : 0);
							}
						}
					});
			}
		}
		const com =
			s.robot && has("Centers") ? centerOfMass(s.robot.inertials) : undefined;
		balance.visible = !!com;
		if (com) balance.position.copy(com);
		path.position.fromArray(s.trailOffset ?? [0, 0, 0]);
		path.visible = has("Trail") && s.clip.rows.length > 1;
		if (
			path.visible &&
			(prev?.clip !== s.clip ||
				prev.selected !== s.selected ||
				prev.flags !== s.flags)
		) {
			const k =
				s.selected && !s.selected.link && s.selected.index >= 0
					? s.selected.index
					: 0;
			path.geometry.dispose();
			const count = Math.min(1500, s.clip.rows.length);
			const samples = Array.from({ length: count }, (_, i) => {
				const r =
					s.clip.rows[Math.round((i * (s.clip.rows.length - 1)) / (count - 1))];
				if (s.selected?.link && s.robot) {
					pose(s.robot, r);
					return s.selected.body.getWorldPosition(new T.Vector3());
				}
				return new T.Vector3().fromArray(r, k);
			});
			apply(s);
			path.geometry = new T.BufferGeometry().setFromPoints(samples);
		}
		if (has("Contacts")) {
			const summary = detectContacts(
				s.robot,
				s.items,
				s.row,
				options.nearMm / 1000,
				options.ignoreAssembly,
				options.contactMm / 1000,
			);
			applyContactVisuals(
				s.robot,
				s.items,
				s.selected,
				summary,
				contactMarkers,
			);
			return summary;
		} else if (prev?.flags.includes("Contacts") || changed) {
			applyContactVisuals(
				s.robot,
				s.items,
				s.selected,
				undefined,
				contactMarkers,
			);
		}
	}
	function clear(prev?: ModelView) {
		if (prev?.flags.includes("Contacts"))
			applyContactVisuals(
				prev.robot,
				prev.items,
				undefined,
				undefined,
				contactMarkers,
			);
		group.clear();
		contactMarkers.clear();
	}
	return { root, group, update, clear };
}
