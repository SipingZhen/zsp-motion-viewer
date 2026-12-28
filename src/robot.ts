import { massProperties, type Inertial } from "./inertia";
import * as T from "three";
import { STLLoader } from "three/examples/jsm/loaders/STLLoader.js";

import { type Files, resolve } from "./files";
export function dispose(o: T.Object3D) {
	o.traverse((x) => {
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
const material = (color: T.ColorRepresentation = 0xc3c4c5) =>
	new T.MeshStandardMaterial({ color, roughness: 0.55, metalness: 0.19 });
export async function mesh(files: Files, path: string) {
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
		return new T.Mesh(new STLLoader().parse(b), material());
	}
	if (/\.obj$/i.test(path)) {
		const { OBJLoader } = await import(
			"three/examples/jsm/loaders/OBJLoader.js"
		);
		return new OBJLoader().parse(await f.text());
	}
	const { GLTFLoader } = await import(
		"three/examples/jsm/loaders/GLTFLoader.js"
	);
	const urls: string[] = [];
	const manager = new T.LoadingManager();
	manager.setURLModifier((uri) => {
		if (uri.startsWith("data:") || uri.startsWith("blob:")) return uri;
		const asset = files.get(resolve(files, path, uri));
		if (!asset) throw Error(`Missing ${uri}`);
		const url = URL.createObjectURL(asset);
		urls.push(url);
		return url;
	});
	try {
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
export type Link = {
	/** Channels of a generated intrinsic ZYX rotation, not mechanical stops. */
	eulerAxis?: "z" | "y" | "x";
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
	if (raw === null) return fallback;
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
export function pose(robot: Robot, row: number[]) {
	robot.root.position.fromArray(row);
	robot.root.quaternion.fromArray(row, 3);
	for (const j of robot.joints) {
		if (j.type === "prismatic")
			j.node.position.copy(j.axis).multiplyScalar(row[j.index]);
		else j.node.quaternion.setFromAxisAngle(j.axis, row[j.index]);
	}
	robot.root.updateMatrixWorld(true);
}
export function lowest(group: T.Object3D) {
	let low = Infinity;
	group.traverse((x) => {
		if (!(x instanceof T.Mesh)) return;
		const p = x.geometry.getAttribute("position");
		const m = x.matrixWorld.elements;
		for (let i = 0; i < p.count; i++)
			low = Math.min(
				low,
				p.getX(i) * m[2] + p.getY(i) * m[6] + p.getZ(i) * m[10] + m[14],
			);
	});
	return low;
}
export async function urdf(files: Files, path: string): Promise<Robot> {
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
	const usedMeshes = new Set<string>();
	async function geometry(e: Element, group: T.Group, collision: boolean) {
		const g = e.querySelector("geometry")?.firstElementChild;
		if (!g) throw Error("Missing geometry");
		const frame = new T.Group();
		origin(frame, e);
		group.add(frame);
		let shape: T.Object3D;
		if (g.tagName === "mesh") {
			const key = resolve(files, path, g.getAttribute("filename") || "");
			usedMeshes.add(key);
			frame.userData.meshPath = key;
			if (!cache.has(key)) cache.set(key, mesh(files, key));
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
		const rgba = (
			m?.querySelector("color") ||
			Array.from(r.querySelectorAll(":scope > material"))
				.find((x) => x.getAttribute("name") === m?.getAttribute("name"))
				?.querySelector("color")
		)
			?.getAttribute("rgba")
			?.split(/\s+/)
			.map(Number);
		shape.traverse((x) => {
			if (x instanceof T.Mesh) {
				if (collision)
					x.material = new T.MeshLambertMaterial({
						color: 0xb3996b,
						transparent: true,
						opacity: 0.42,
						depthTest: false,
						depthWrite: false,
						wireframe: true,
					});
				else if (rgba)
					x.material = material(
						new T.Color().fromArray(rgba).convertSRGBToLinear(),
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
			base = new T.Group(),
			node = new T.Group(),
			visual = new T.Group(),
			collision = new T.Group();
		target.add(base);
		base.add(node);
		if (e) origin(base, e);
		const type = e?.getAttribute("type") || "root",
			joint = e?.getAttribute("name") || "";
		const axis = vector(
			e?.querySelector("axis")?.getAttribute("xyz"),
			"1 0 0",
		).normalize();
		const limit = e?.querySelector("limit");
		const moving = ["revolute", "prismatic", "continuous"].includes(type);
		if (!moving && e && type !== "fixed")
			warnings.push(`${type} treated as fixed: ${joint}`);
		if (e?.querySelector("mimic"))
			warnings.push(`Mimic constraint ignored: ${joint}`);
		if (moving && !axis.length()) throw Error(`Zero axis ${joint}`);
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
export async function g1(signal?: AbortSignal) {
	const base = `${import.meta.env.BASE_URL}g1/`;
	const r = await fetch(`${base}G1.urdf`, { signal });
	if (!r.ok) throw Error("Cannot load G1.urdf");
	const source = await r.text();
	const files: Files = new Map([["G1.urdf", new File([source], "G1.urdf")]]);
	await Promise.all(
		[
			...new Set(
				Array.from(source.matchAll(/filename="([^"]+\.STL)"/g), (m) => m[1]),
			),
		].map(async (name) => {
			const r = await fetch(`${base}${name}`, { signal });
			if (!r.ok) throw Error(name);
			files.set(name, new File([await r.blob()], name));
		}),
	);
	const model = await urdf(files, "G1.urdf");
	model.builtin = "g1";
	model.name = "Unitree G1";
	return model;
}

export async function bumi(signal?: AbortSignal) {
	const base = `${import.meta.env.BASE_URL}bumi/`;
	const [source, meshes, { unzip }] = await Promise.all([
		fetch(`${base}Bumi.urdf`, { signal }),
		fetch(`${base}meshes.zip`, { signal }),
		import("fflate"),
	]);
	if (!source.ok || !meshes.ok) throw Error("Cannot load Bumi model");
	const bytes = new Uint8Array(await meshes.arrayBuffer());
	const entries = await new Promise<Record<string, Uint8Array>>(
		(resolve, reject) => {
			const stop = unzip(bytes, (error, data) => {
				signal?.removeEventListener("abort", cancel);
				if (error) reject(error);
				else resolve(data);
			});
			function cancel() {
				stop();
				reject(signal?.reason);
			}
			if (signal?.aborted) cancel();
			else signal?.addEventListener("abort", cancel, { once: true });
		},
	);
	const path = "Bumi.urdf";
	const files: Files = new Map([[path, new File([await source.text()], path)]]);
	for (const [name, data] of Object.entries(entries))
		files.set(name, new File([new Uint8Array(data)], name));
	const model = await urdf(files, path);
	model.builtin = "bumi";
	return model;
}
