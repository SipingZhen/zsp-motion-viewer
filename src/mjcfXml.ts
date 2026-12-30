import * as T from "three";
import { type Files, mjcfPattern, resolve } from "./files";

async function read(files: Files, path: string) {
	const source = await files.get(path)?.text();
	if (!source || /<!DOCTYPE/i.test(source))
		throw Error(`Invalid MJCF: ${path}`);
	const doc = new DOMParser().parseFromString(source, "application/xml");
	if (doc.querySelector("parsererror"))
		throw Error(`Invalid MJCF XML: ${path}`);
	return doc.documentElement;
}

function includePath(files: Files, base: string, el: Element) {
	const file = el.getAttribute("file");
	if (!file) throw Error("MJCF include has no file");
	try {
		return resolve(files, base, file);
	} catch {
		throw Error(`Missing or ambiguous MJCF include: ${file}`);
	}
}

// ROS packages also contain package.xml, plugin descriptions, etc. A scene
// that includes a model is one import, even when both have a mujoco root.
export async function mjcfEntries(
	files: Files,
	paths: string[],
	signal?: AbortSignal,
) {
	const candidates: string[] = [];
	const included = new Set<string>();
	for (const path of paths) {
		if (!mjcfPattern.test(path)) continue;
		signal?.throwIfAborted();
		const root = await read(files, path).catch(() => null);
		if (!root) {
			if (
				/\.mjcf$/i.test(path) ||
				/<mujoco[\s>]/.test((await files.get(path)?.text()) ?? "")
			)
				candidates.push(path);
			continue;
		}
		if (root.tagName === "mujoco") candidates.push(path);
		else if (root.tagName !== "mujocoinclude") continue;
		for (const el of root.querySelectorAll("include[file]")) {
			try {
				included.add(includePath(files, path, el));
			} catch {
				/* Report missing files when opening the actual entry point. */
			}
		}
	}
	const entries = candidates.filter((p) => !included.has(p));
	return entries.length ? entries : candidates.slice(0, 1);
}

const orientations = ["quat", "euler", "axisangle", "xyaxes", "zaxis"];
function defaults(root: Element) {
	type Rules = Map<string, Map<string, string>>;
	const classes = new Map<string, Rules>();
	function merge(attrs: Map<string, string>, el: Element) {
		if (orientations.some((k) => el.hasAttribute(k)))
			for (const key of orientations) attrs.delete(key);
		for (const { name, value } of el.attributes) attrs.set(name, value);
	}
	function collect(el: Element, parent: Rules) {
		const name = el.getAttribute("class") || "main";
		const rules = new Map(parent);
		for (const child of el.children) {
			if (child.tagName === "default") continue;
			const attrs = new Map(rules.get(child.tagName));
			merge(attrs, child);
			rules.set(child.tagName, attrs);
		}
		classes.set(name, rules);
		for (const nested of el.querySelectorAll(":scope > default"))
			collect(nested, rules);
	}
	for (const el of root.querySelectorAll(":scope > default"))
		collect(el, classes.get("main") ?? new Map());
	for (const el of root.querySelectorAll(
		"worldbody geom, worldbody joint, asset mesh, asset material",
	)) {
		const name =
			el.getAttribute("class") ||
			el.closest("[childclass]")?.getAttribute("childclass") ||
			"main";
		if (name !== "main" && !classes.has(name))
			throw Error(`Unknown MJCF class: ${name}`);
		const attrs = new Map(classes.get(name)?.get(el.tagName));
		// A geom with an explicit mesh attribute defaults to type="mesh" even if
		// an ancestor default class specifies a primitive type such as capsule.
		if (
			el.tagName === "geom" &&
			el.hasAttribute("mesh") &&
			!el.hasAttribute("type")
		)
			attrs.delete("type");
		merge(attrs, el);
		for (const [key, value] of attrs) el.setAttribute(key, value);
	}
}

export async function readMjcf(
	files: Files,
	path: string,
	dependencies: Set<string>,
) {
	const sources = new WeakMap<Element, string>();
	const fileCompilers = new Map<string, Map<string, string>>();
	async function expand(file: string, stack: Set<string>): Promise<Element> {
		const root = await read(files, file);
		const localCompiler = fileCompilers.get(file) ?? new Map<string, string>();
		for (const c of root.querySelectorAll(":scope > compiler"))
			for (const { name, value } of c.attributes)
				localCompiler.set(name, value);
		if (localCompiler.size) fileCompilers.set(file, localCompiler);
		for (const el of root.querySelectorAll("mesh, texture"))
			if (!sources.has(el)) sources.set(el, file);
		for (const el of root.querySelectorAll("include")) {
			const target = includePath(files, file, el);
			if (stack.has(target))
				throw Error(`Repeated or circular MJCF include: ${target}`);
			dependencies.add(target);
			const nextStack = new Set(stack);
			nextStack.add(target);
			const child = await expand(target, nextStack);
			el.replaceWith(...Array.from(child.children));
		}
		return root;
	}
	const root = await expand(path, new Set([path]));
	if (root.tagName !== "mujoco" || !root.querySelector(":scope > worldbody"))
		throw Error("Expected MJCF <mujoco> with <worldbody>");
	defaults(root);
	const compiler = new Map<string, string>();
	for (const c of root.querySelectorAll(":scope > compiler"))
		for (const { name, value } of c.attributes) compiler.set(name, value);
	const angle = compiler.get("angle") === "radian" ? 1 : Math.PI / 180;
	const sequence = compiler.get("eulerseq") ?? "xyz";
	if (!/^[xyz]{3}$/i.test(sequence)) throw Error("Invalid MJCF eulerseq");
	return { root, compiler, angle, sequence, sources, fileCompilers };
}
export type Mjcf = Awaited<ReturnType<typeof readMjcf>>;

export function numbers(
	el: Element,
	key: string,
	count: number,
	fallback?: string,
) {
	const raw = el.getAttribute(key) ?? fallback;
	const values = raw?.trim().split(/\s+/).map(Number);
	if (
		!raw?.trim() ||
		!values ||
		values.length !== count ||
		!values.every(Number.isFinite)
	)
		throw Error(`Invalid MJCF ${el.tagName} ${key}: ${raw}`);
	return values;
}
export function vec(el: Element, key: string, fallback = "0 0 0") {
	return new T.Vector3().fromArray(numbers(el, key, 3, fallback));
}
function unit(v: T.Vector3) {
	if (!v.lengthSq()) throw Error("Zero MJCF axis");
	return v.normalize();
}
export function transform(
	el: Element,
	node: T.Object3D,
	{ angle, sequence }: Mjcf,
) {
	node.position.copy(vec(el, "pos"));
	const q = node.quaternion;
	if (el.hasAttribute("quat")) {
		const [w, x, y, z] = numbers(el, "quat", 4);
		if (!q.set(x, y, z, w).lengthSq()) throw Error("Zero MJCF quaternion");
		q.normalize();
	} else if (el.hasAttribute("axisangle")) {
		const [x, y, z, a] = numbers(el, "axisangle", 4);
		q.setFromAxisAngle(unit(new T.Vector3(x, y, z)), a * angle);
	} else if (el.hasAttribute("euler")) {
		const values = numbers(el, "euler", 3);
		for (const [i, key] of [...sequence].entries()) {
			const axis = new T.Vector3().setComponent(
				"xyz".indexOf(key.toLowerCase()),
				1,
			);
			const rotation = new T.Quaternion().setFromAxisAngle(
				axis,
				values[i] * angle,
			);
			if (key === key.toLowerCase()) q.multiply(rotation);
			else q.premultiply(rotation);
		}
	} else if (el.hasAttribute("xyaxes")) {
		const v = numbers(el, "xyaxes", 6);
		const x = unit(new T.Vector3().fromArray(v));
		const z = unit(
			new T.Vector3().crossVectors(x, new T.Vector3().fromArray(v, 3)),
		);
		q.setFromRotationMatrix(
			new T.Matrix4().makeBasis(x, new T.Vector3().crossVectors(z, x), z),
		);
	} else if (el.hasAttribute("zaxis")) {
		q.setFromUnitVectors(new T.Vector3(0, 0, 1), unit(vec(el, "zaxis")));
	}
}
