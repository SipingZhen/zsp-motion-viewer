import { massProperties, type Inertial } from "./inertia";
import * as T from "three";
import { STLLoader } from "three/examples/jsm/loaders/STLLoader.js";

import { type Files, mjcfPattern, resolve } from "./files";
export function dispose(o: T.Object3D) {
	o.traverse((x) => {
		if (x instanceof T.SkinnedMesh) x.skeleton?.dispose();
		if (x instanceof T.Mesh || x instanceof T.Line) {
			x.geometry.dispose();
			for (const m of [x.material].flat()) {
				for (const v of Object.values(m))
					if (v instanceof T.Texture) v.dispose();
				m.dispose();
			}
		}
	});
}
export const collisionMaterial = () =>
	new T.MeshLambertMaterial({
		color: 0xb3996b,
		transparent: true,
		opacity: 0.42,
		depthTest: false,
		depthWrite: false,
		wireframe: true,
	});
const material = (
	color: T.ColorRepresentation = 0xc3c4c5,
	alpha = 1,
	isDefault = false,
) => {
	const m = new T.MeshStandardMaterial({
		color,
		roughness: 0.55,
		metalness: 0.19,
		opacity: alpha,
		transparent: alpha < 1,
	});
	if (isDefault) m.userData.defaultMaterial = true;
	return m;
};
const MISSING_TEXTURE_URL =
	"data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7";
export function hasEmbeddedMaterial(meshObj: T.Mesh, key?: string) {
	if (!key || !/\.(dae|glb|gltf)$/i.test(key)) return false;
	if (Array.isArray(meshObj.material)) return meshObj.material.length > 0;
	const m = meshObj.material as T.MeshStandardMaterial & {
		map?: T.Texture | null;
		color?: T.Color;
		vertexColors?: boolean;
	};
	if (!m || m.userData?.defaultMaterial) return false;
	return Boolean(
		m.map ||
			m.vertexColors ||
			m.name ||
			(m.color && m.color.getHex() !== 0xffffff),
	);
}
export async function mesh(
	files: Files,
	path: string,
	dependencies?: Set<string>,
	warnings?: string[],
) {
	const f = files.get(path);
	if (!f) throw Error(`Missing ${path}`);
	if (/\.stl$/i.test(path)) {
		const b = await f.arrayBuffer();
		if (
			b.byteLength < 84 ||
			(!new TextDecoder().decode(b.slice(0, 16)).trim().startsWith("solid") &&
				new DataView(b).getUint32(80, true) * 50 + 84 > b.byteLength)
		)
			throw Error(`Invalid STL: ${path}`);
		return new T.Mesh(new STLLoader().parse(b), material(undefined, 1, true));
	}
	if (/\.obj$/i.test(path)) {
		const { OBJLoader } = await import(
			"three/examples/jsm/loaders/OBJLoader.js"
		);
		const obj = new OBJLoader().parse(await f.text());
		obj.traverse((node) => {
			if (node instanceof T.Mesh) node.material = material(undefined, 1, true);
		});
		return obj;
	}
	const isDae = /\.dae$/i.test(path);
	const urls: string[] = [];
	let missingTextures = false;
	const manager = new T.LoadingManager();
	manager.setURLModifier((uri) => {
		if (uri.startsWith("data:") || uri.startsWith("blob:")) return uri;
		try {
			const key = resolve(files, path, uri);
			const asset = files.get(key);
			dependencies?.add(key);
			if (!asset) throw Error(`Missing ${uri}`);
			const url = URL.createObjectURL(asset);
			urls.push(url);
			return url;
		} catch (error) {
			if (isDae) {
				missingTextures = true;
				warnings?.push(`Missing texture: ${uri}`);
				return MISSING_TEXTURE_URL;
			}
			throw error;
		}
	});
	try {
		if (isDae) {
			const { ColladaLoader } = await import(
				"three/examples/jsm/loaders/ColladaLoader.js"
			);
			const source = await f.text();
			if (!source.trim() || /<!DOCTYPE/i.test(source))
				throw Error(`Invalid COLLADA: ${path}`);
			// parse() returns before local textures finish using their blob URLs.
			const ready = new Promise<void>((done) => {
				manager.onLoad = done;
			});
			manager.itemStart(path);
			const scene = new ColladaLoader(manager).parse(source, "")?.scene;
			manager.itemEnd(path);
			if (!scene) throw Error(`Invalid COLLADA: ${path}`);
			// Blender exports can include lights and cameras in every robot part.
			const extras: T.Object3D[] = [];
			scene.traverse((node) => {
				if (node instanceof T.Light || node instanceof T.Camera)
					extras.push(node);
			});
			for (const node of extras) node.removeFromParent();
			await ready;
			if (missingTextures) {
				scene.traverse((node) => {
					if (!(node instanceof T.Mesh)) return;
					for (const mat of [node.material].flat()) {
						const record = mat as unknown as Record<string, unknown>;
						let cleared = false;
						for (const [prop, val] of Object.entries(record)) {
							if (
								val instanceof T.Texture &&
								(val.image as { src?: string } | undefined)?.src ===
									MISSING_TEXTURE_URL
							) {
								val.dispose();
								record[prop] = null;
								cleared = true;
							}
						}
						if (cleared) mat.needsUpdate = true;
					}
				});
			}
			// Replace ColladaLoader's fallback pure-white MeshPhongMaterial on
			// bare DAEs with the viewer's standard default material.
			scene.traverse((node) => {
				if (node instanceof T.Mesh && !hasEmbeddedMaterial(node, path))
					node.material = material(undefined, 1, true);
			});
			// ColladaLoader rotates Z_UP assets by -90° around X into Three.js Y-up,
			// while Y_UP exports (MeshLab, Assimp, Cinema 4D) leave rotation at 0.
			// ROS/URDF treats COLLADA scenes directly in Z-up, so reset the root
			// rotation instead of unconditionally rotating +90°.
			scene.rotation.set(0, 0, 0);
			return scene;
		}
		const { GLTFLoader } = await import(
			"three/examples/jsm/loaders/GLTFLoader.js"
		);
		const gltf = await new GLTFLoader(manager).parseAsync(
			await f.arrayBuffer(),
			"",
		);
		gltf.scene.rotateX(Math.PI / 2);
		return gltf.scene;
	} finally {
		for (const url of urls) URL.revokeObjectURL(url);
	}
}
export type Mimic = {
	joint: string;
	multiplier: number;
	offset: number;
};
export type Link = {
	/** MJCF positions are absolute coordinates relative to the reference pose. */
	reference?: number;
	pivot?: T.Vector3;
	/** Channels of a generated intrinsic ZYX rotation, not mechanical stops. */
	eulerAxis?: "z" | "y" | "x";
	mimic?: Mimic;
	name: string;
	joint: string;
	type: string;
	parent: string;
	depth: number;
	index: number;
	axis: T.Vector3;
	min: number;
	max: number;
	velocityLimit?: number;
	effortLimit?: number;
	node: T.Group;
	visual: T.Group;
	collision: T.Group;
	frame: T.AxesHelper;
	arrow: T.ArrowHelper;
	inertial?: Inertial;
};
export type Robot = {
	format?: "mjcf";
	name: string;
	root: T.Group;
	links: Link[];
	joints: Link[];
	rest: number[];
	warnings: string[];
	files: Files;
	path: string;
	inertials: Inertial[];
	usedMeshes?: Set<string>;
	bvhHierarchy?: string;
	builtin?: "g1" | "bumi";
	importOrder?: number;
};
function num(raw: string | null, fallback: number) {
	if (raw === null || !raw.trim()) return fallback;
	const n = Number(raw);
	if (!Number.isFinite(n)) throw Error(`Invalid URDF number ${raw}`);
	return n;
}
function positiveLimit(raw: string | null) {
	if (raw === null) return undefined;
	const n = Number(raw);
	return Number.isFinite(n) && n > 0 ? n : undefined;
}
function vector(raw?: string | null, def = "0 0 0") {
	const a = (raw || def).trim().split(/\s+/).map(Number);
	if (a.length !== 3 || !a.every(Number.isFinite))
		throw Error(`Invalid vector ${raw}`);
	return new T.Vector3().fromArray(a);
}
function origin(node: T.Object3D, e: Element) {
	const o = e.querySelector(":scope > origin");
	node.position.copy(vector(o?.getAttribute("xyz")));
	const r = vector(o?.getAttribute("rpy"));
	node.rotation.set(r.x, r.y, r.z, "ZYX");
}
export function jointOrigin(j: Link, target: T.Vector3) {
	return j.pivot
		? target.copy(j.pivot).applyMatrix4(j.node.matrixWorld)
		: target.setFromMatrixPosition(j.node.matrixWorld);
}
export function applyMimicRow(
	robot: Robot,
	row: number[],
	locked?: ReadonlySet<number>,
	bounds?: (joint: Link) => { min: number; max: number },
) {
	const byJoint = new Map(robot.joints.map((j) => [j.joint, j]));
	for (let pass = 0; pass < robot.joints.length; pass++) {
		let changed = false;
		for (const j of robot.joints) {
			if (!j.mimic || locked?.has(j.index)) continue;
			const master = byJoint.get(j.mimic.joint);
			if (!master) continue;
			const { min, max } = bounds ? bounds(j) : j;
			const next = T.MathUtils.clamp(
				j.mimic.multiplier * row[master.index] + j.mimic.offset,
				min,
				max,
			);
			if (Math.abs(next - row[j.index]) > 1e-12) {
				row[j.index] = next;
				changed = true;
			}
		}
		if (!changed) break;
	}
}
export function mimicDependents(
	robot: Robot,
	values: ReadonlyMap<number, number>,
	bounds?: (joint: Link) => { min: number; max: number },
): { joint: Link; value: number }[] {
	if (!values.size || !robot.joints.some((j) => j.mimic)) return [];
	const byJoint = new Map(robot.joints.map((j) => [j.joint, j]));
	const current = new Map(values);
	const derived = new Map<number, { joint: Link; value: number }>();
	for (let pass = 0; pass < robot.joints.length; pass++) {
		let changed = false;
		for (const j of robot.joints) {
			if (!j.mimic || values.has(j.index)) continue;
			const master = byJoint.get(j.mimic.joint);
			if (!master || !current.has(master.index)) continue;
			const { min, max } = bounds ? bounds(j) : j;
			const next = T.MathUtils.clamp(
				j.mimic.multiplier * (current.get(master.index) ?? 0) + j.mimic.offset,
				min,
				max,
			);
			const prev = current.get(j.index);
			if (prev === undefined || Math.abs(next - prev) > 1e-12) {
				current.set(j.index, next);
				derived.set(j.index, { joint: j, value: next });
				changed = true;
			}
		}
		if (!changed) break;
	}
	return [...derived.values()];
}
export function pose(robot: Robot, row: number[]) {
	robot.root.position.fromArray(row);
	robot.root.quaternion.fromArray(row, 3);
	for (const j of robot.joints) {
		const value = row[j.index] - (j.reference ?? 0);
		if (j.type === "prismatic")
			j.node.position.copy(j.axis).multiplyScalar(value);
		else {
			j.node.quaternion.setFromAxisAngle(j.axis, value);
			// Keep the joint anchor stationary in the parent frame.
			if (j.pivot)
				j.node.position
					.copy(j.pivot)
					.applyQuaternion(j.node.quaternion)
					.negate()
					.add(j.pivot);
		}
	}
	robot.root.updateMatrixWorld(true);
}
const _lowestVertex = new T.Vector3();
export function lowest(group: T.Object3D) {
	let low = Infinity;
	group.traverse((x) => {
		if (!(x instanceof T.Mesh)) return;
		const p = x.geometry.getAttribute("position");
		if (!p) return;
		const m = x.matrixWorld.elements;
		if (x instanceof T.SkinnedMesh && x.skeleton) {
			x.skeleton.update();
			for (let i = 0; i < p.count; i++) {
				x.getVertexPosition(i, _lowestVertex);
				const z =
					_lowestVertex.x * m[2] +
					_lowestVertex.y * m[6] +
					_lowestVertex.z * m[10] +
					m[14];
				if (Number.isFinite(z) && z < low) low = z;
			}
			return;
		}
		for (let i = 0; i < p.count; i++) {
			const z = p.getX(i) * m[2] + p.getY(i) * m[6] + p.getZ(i) * m[10] + m[14];
			if (Number.isFinite(z) && z < low) low = z;
		}
	});
	return low;
}
export function linkNodes(base: T.Group, axis: T.Vector3) {
	const node = new T.Group(),
		visual = new T.Group(),
		collision = new T.Group();
	base.add(node);
	const frame = new T.AxesHelper(0.09),
		arrow = new T.ArrowHelper(axis, new T.Vector3(), 0.14, 0xffb052);
	frame.visible = arrow.visible = collision.visible = false;
	node.add(visual, collision, frame, arrow);
	for (const helper of [frame, arrow])
		helper.traverse((o) => {
			if (o instanceof T.Mesh || o instanceof T.Line) {
				o.material.depthTest = false;
				o.material.transparent = true;
				o.material.depthWrite = false;
				o.renderOrder = 92;
			}
		});
	return { node, visual, collision, frame, arrow };
}

export async function loadRobot(files: Files, path: string) {
	if (mjcfPattern.test(path)) return (await import("./mjcf")).mjcf(files, path);
	return urdf(files, path);
}

export async function urdf(
	files: Files,
	path: string,
	prepared?: Map<string, T.BufferGeometry>,
): Promise<Robot> {
	const source = await files.get(path)?.text();
	if (!source || /<!DOCTYPE/i.test(source)) throw Error("Invalid URDF file");
	const xml = new DOMParser().parseFromString(source, "application/xml");
	const r = xml.documentElement;
	if (r.tagName !== "robot" || xml.querySelector("parsererror"))
		throw Error("Expected valid URDF XML");
	const elements = Array.from(r.querySelectorAll(":scope > link"));
	const byName = new Map(
		elements.map((e) => [e.getAttribute("name") || "", e]),
	);
	if (byName.size !== elements.length || byName.has(""))
		throw Error("Missing or duplicate link name");
	const warnings: string[] = [],
		links: Link[] = [],
		joints: Link[] = [];
	const root = new T.Group();
	const incoming = new Map<string, Element>();
	const jointNames = new Set<string>();
	for (const e of r.querySelectorAll(":scope > joint")) {
		const child = e.querySelector("child")?.getAttribute("link") || "",
			name = e.getAttribute("name");
		if (
			!name ||
			jointNames.has(name) ||
			incoming.has(child) ||
			!byName.has(child)
		)
			throw Error(`Invalid joint or duplicate child ${child}`);
		jointNames.add(name);
		incoming.set(child, e);
	}
	const roots = [...byName.keys()].filter((n) => !incoming.has(n));
	if (roots.length !== 1) throw Error("URDF needs one connected root link");
	const cache = new Map<string, Promise<T.Object3D>>();
	for (const [name, geometry] of prepared ?? [])
		cache.set(name, Promise.resolve(new T.Mesh(geometry, material())));
	const usedMeshes = new Set<string>();
	function parseRgba(el?: Element | null) {
		const raw = el?.getAttribute("rgba")?.trim();
		if (!raw) return undefined;
		const parts = raw.split(/\s+/).map(Number);
		if (parts.length < 3 || !parts.slice(0, 4).every(Number.isFinite))
			return undefined;
		return [parts[0], parts[1], parts[2], parts[3] ?? 1];
	}
	const namedColors = new Map<string, number[]>();
	// Top-level <robot><material> definitions take precedence, with earlier link
	// definitions available as fallback for URDFs that reuse named materials.
	for (const el of [
		...r.querySelectorAll(":scope > material"),
		...r.querySelectorAll("link > visual > material"),
	]) {
		const name = el.getAttribute("name");
		if (!name || namedColors.has(name)) continue;
		const color = parseRgba(el.querySelector("color"));
		if (color) namedColors.set(name, color);
	}
	async function geometry(e: Element, group: T.Group, collision: boolean) {
		const g = e.querySelector("geometry")?.firstElementChild;
		if (!g) throw Error("Missing geometry");
		const frame = new T.Group();
		origin(frame, e);
		group.add(frame);
		let shape: T.Object3D;
		let meshKey: string | undefined;
		if (g.tagName === "mesh") {
			const key = resolve(files, path, g.getAttribute("filename") || "");
			meshKey = key;
			usedMeshes.add(key);
			frame.userData.meshPath = key;
			if (!cache.has(key))
				cache.set(key, mesh(files, key, usedMeshes, warnings));
			const loaded = await cache.get(key);
			if (!loaded) throw Error(key);
			shape = loaded.clone();
			frame.scale.copy(vector(g.getAttribute("scale"), "1 1 1"));
		} else if (g.tagName === "box")
			shape = new T.Mesh(
				new T.BoxGeometry(...vector(g.getAttribute("size")).toArray()),
				material(),
			);
		else if (g.tagName === "sphere")
			shape = new T.Mesh(
				new T.SphereGeometry(num(g.getAttribute("radius"), 0.1)),
				material(),
			);
		else if (g.tagName === "cylinder") {
			const radius = num(g.getAttribute("radius"), 0.1);
			shape = new T.Mesh(
				new T.CylinderGeometry(
					radius,
					radius,
					num(g.getAttribute("length"), 0.1),
					36,
				).rotateX(Math.PI / 2),
				material(),
			);
		} else throw Error(`Unsupported geometry ${g.tagName}`);
		const m = e.querySelector("material");
		const rgba =
			parseRgba(m?.querySelector("color")) ??
			namedColors.get(m?.getAttribute("name") ?? "");
		shape.traverse((x) => {
			if (x instanceof T.Mesh) {
				if (collision) x.material = collisionMaterial();
				else if (rgba && !hasEmbeddedMaterial(x, meshKey))
					x.material = material(
						new T.Color().fromArray(rgba).convertSRGBToLinear(),
						rgba[3],
					);
				else
					x.material = Array.isArray(x.material)
						? x.material.map((a) => a.clone())
						: x.material.clone();
				x.castShadow = !collision;
			}
		});
		frame.add(shape);
	}
	const jobs: Promise<void>[] = [];
	function visit(name: string, parent: string, target: T.Group, depth: number) {
		const e = incoming.get(name),
			base = new T.Group();
		target.add(base);
		if (e) origin(base, e);
		const type = e?.getAttribute("type") || "root",
			joint = e?.getAttribute("name") || "";
		const axis = vector(
			e?.querySelector("axis")?.getAttribute("xyz"),
			"1 0 0",
		).normalize();
		const limit = e?.querySelector("limit");
		const moving = ["revolute", "prismatic", "continuous"].includes(type);
		const rootFloating =
			type === "floating" &&
			depth === 1 &&
			!byName.get(parent)?.querySelector(":scope > visual,:scope > collision");
		if (!moving && e && type !== "fixed" && !rootFloating)
			warnings.push(`${type} treated as fixed: ${joint}`);
		const mimicEl = moving ? e?.querySelector(":scope > mimic") : null;
		let mimic: Mimic | undefined;
		if (mimicEl) {
			const target = mimicEl.getAttribute("joint") || "";
			try {
				mimic = {
					joint: target,
					multiplier: num(mimicEl.getAttribute("multiplier"), 1),
					offset: num(mimicEl.getAttribute("offset"), 0),
				};
			} catch {
				warnings.push(`Mimic constraint ignored: ${joint}`);
			}
		}
		if (moving && !axis.length()) throw Error(`Zero axis ${joint}`);
		const { node, visual, collision, frame, arrow } = linkNodes(base, axis);
		const inertialElement = byName
			.get(name)
			?.querySelector(":scope > inertial");
		let inertial: Inertial | undefined;
		if (inertialElement) {
			const f = new T.Group();
			origin(f, inertialElement);
			inertial = massProperties(inertialElement, f);
			if (inertial) node.add(f);
		}
		const l: Link = {
			inertial,
			mimic,
			name,
			parent,
			depth,
			node,
			visual,
			collision,
			frame,
			arrow,
			joint,
			type,
			axis,
			index: moving ? 7 + joints.length : -1,
			min: num(limit?.getAttribute("lower") ?? null, -Infinity),
			max: num(limit?.getAttribute("upper") ?? null, Infinity),
			velocityLimit: positiveLimit(limit?.getAttribute("velocity") ?? null),
			effortLimit: positiveLimit(limit?.getAttribute("effort") ?? null),
		};
		if (moving && l.min > l.max) throw Error(`Reversed limits for ${joint}`);
		links.push(l);
		if (moving) joints.push(l);
		for (const v of byName
			.get(name)
			?.querySelectorAll(":scope > visual,:scope > collision") || []) {
			const c = v.tagName === "collision";
			jobs.push(
				geometry(v, c ? collision : visual, c).catch((err) => {
					warnings.push(`${name} · ${err.message}`);
				}),
			);
		}
		for (const [child, edge] of incoming)
			if (edge.querySelector("parent")?.getAttribute("link") === name)
				visit(child, name, node, depth + 1);
	}
	visit(roots[0], "", root, 0);
	if (links.length !== elements.length)
		throw Error("Disconnected links or cycle in URDF");
	await Promise.all(jobs);
	const byJoint = new Map(joints.map((j) => [j.joint, j]));
	const invalidMimic: Link[] = [];
	for (const j of joints) {
		if (!j.mimic) continue;
		const seen = new Set<string>([j.joint]);
		let cur: Link | undefined = byJoint.get(j.mimic.joint);
		while (cur?.mimic && !seen.has(cur.joint)) {
			seen.add(cur.joint);
			cur = byJoint.get(cur.mimic.joint);
		}
		if (!cur || seen.has(cur.joint)) invalidMimic.push(j);
	}
	for (const j of invalidMimic) {
		j.mimic = undefined;
		warnings.push(`Mimic constraint ignored: ${j.joint}`);
	}
	const rest = [
		0,
		0,
		0,
		0,
		0,
		0,
		1,
		...joints.map((j) => T.MathUtils.clamp(0, j.min, j.max)),
	];
	const result = {
		files,
		path,
		inertials: links.flatMap((l) => (l.inertial ? [l.inertial] : [])),
		usedMeshes,
		name: r.getAttribute("name") || path,
		links,
		root,
		joints,
		rest,
		warnings: [...new Set(warnings)],
	};
	applyMimicRow(result, rest);
	pose(result, rest);
	const bottom = Math.min(...links.map((l) => lowest(l.visual)));
	if (Number.isFinite(bottom)) rest[2] = -bottom;
	else
		result.warnings.push(
			"No visible geometry loaded. Check the mesh folder or enable collisions.",
		);
	pose(result, rest);
	return result;
}
