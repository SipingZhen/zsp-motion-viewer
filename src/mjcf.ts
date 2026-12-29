import * as T from "three";
import type { Files } from "./files";
import { buildInertial } from "./inertia";
import { linkNodes, pose, type Link, type Robot } from "./robot";
import { geometryLoader } from "./mjcfGeometry";
import { numbers, readMjcf, transform, vec } from "./mjcfXml";

const visualOnly = (el: Element) =>
	el.getAttribute("contype") === "0" && el.getAttribute("conaffinity") === "0";

export async function mjcf(files: Files, path: string): Promise<Robot> {
	const usedMeshes = new Set<string>();
	const model = await readMjcf(files, path, usedMeshes);
	const xml = model.root;
	const root = new T.Group(),
		world = new T.Group();
	// World geoms belong to this model, but never follow its floating base.
	world.matrixWorldAutoUpdate = false;
	root.add(world);
	const warnings: string[] = [];
	const geometry = geometryLoader(model, files, path, usedMeshes, warnings);
	const links: Link[] = [],
		joints: Link[] = [];
	const names = new Set<string>(),
		channels = new Set<string>();
	const jobs: Promise<void>[] = [];
	const rest = [0, 0, 0, 0, 0, 0, 1];
	const worlds = Array.from(xml.querySelectorAll(":scope > worldbody"));
	const roots = worlds.flatMap((w) =>
		Array.from(w.querySelectorAll(":scope > body")),
	);
	const floating = roots.filter((body) =>
		body.querySelector(':scope > freejoint,:scope > joint[type="free"]'),
	);
	if (floating.length > 1)
		throw Error("Multiple MJCF free bodies are not supported");
	if (xml.querySelector(":scope > equality > *"))
		warnings.push("MJCF equality constraints are not simulated.");
	if (
		xml.querySelector(
			"worldbody replicate, worldbody composite, worldbody attach, worldbody frame",
		)
	)
		throw Error("Unsupported MJCF worldbody extension");

	function visit(body: Element, parent: Link | undefined, target: T.Group) {
		const name = body.getAttribute("name") || `body_${links.length + 1}`;
		const base = new T.Group();
		transform(body, base, model);
		target.add(base);
		const elements = Array.from(
			body.querySelectorAll(":scope > joint,:scope > freejoint"),
		);
		if (body === floating[0]) {
			if (elements.length !== 1) throw Error(`Invalid free joint: ${name}`);
			rest.splice(
				0,
				7,
				...base.position.toArray(),
				...base.quaternion.toArray(),
			);
			base.position.set(0, 0, 0);
			base.quaternion.identity();
			elements.length = 0;
		}
		// Use the same intrinsic ZYX channels as the BVH and human models.
		const axes: {
			el: Element;
			joint: string;
			eulerAxis?: Link["eulerAxis"];
		}[] = [];
		for (const el of elements) {
			const kind =
				el.tagName === "freejoint"
					? "free"
					: (el.getAttribute("type") ?? "hinge");
			const joint =
				el.getAttribute("name") || `joint_${joints.length + axes.length + 1}`;
			if (kind === "ball") {
				if (
					el.getAttribute("limited") === "true" ||
					(el.hasAttribute("range") && el.getAttribute("limited") !== "false")
				)
					warnings.push(`MJCF ball joint cone limit ignored: ${joint}`);
				for (const eulerAxis of ["z", "y", "x"] as const)
					axes.push({ el, joint: `${joint}_${eulerAxis}`, eulerAxis });
			} else if (kind === "hinge" || kind === "slide") axes.push({ el, joint });
			else throw Error(`Unsupported MJCF joint: ${kind} (${name})`);
		}
		// Several scalar joints on one MJCF body compose in document order.
		let previous = parent;
		let anchor = base;
		for (let i = 0; i < Math.max(1, axes.length); i++) {
			const { el, joint, eulerAxis } = axes[i] ?? { joint: "" };
			const id = i < axes.length - 1 ? `${name}__axis_${i + 1}` : name;
			if (names.has(id)) throw Error(`Duplicate MJCF body: ${id}`);
			names.add(id);
			const kind = el?.getAttribute("type") || "hinge";
			if (joint && channels.has(joint))
				throw Error(`Duplicate MJCF joint: ${joint}`);
			if (joint) channels.add(joint);
			const axis = eulerAxis
				? new T.Vector3().setComponent("xyz".indexOf(eulerAxis), 1)
				: el
					? vec(el, "axis", "0 0 1").normalize()
					: new T.Vector3(0, 0, 1);
			if (!axis.lengthSq()) throw Error(`Zero axis ${joint}`);
			const scale = kind === "slide" ? 1 : model.angle;
			const limited = el?.getAttribute("limited");
			const bounded =
				limited === "true" ||
				(limited !== "false" &&
					el?.hasAttribute("range") &&
					model.compiler.get("autolimits") !== "false");
			const [min, max] =
				bounded && !eulerAxis
					? numbers(el, "range", 2).map((n) => n * scale)
					: [-Infinity, Infinity];
			if (min > max) throw Error(`Reversed limits for ${joint}`);
			const reference =
				el && !eulerAxis ? numbers(el, "ref", 1, "0")[0] * scale : 0;
			const link: Link = {
				...linkNodes(anchor, axis),
				name: id,
				parent: previous?.name ?? "",
				depth: previous ? previous.depth + 1 : 0,
				type: !el
					? parent
						? "fixed"
						: "root"
					: kind === "slide"
						? "prismatic"
						: bounded && !eulerAxis
							? "revolute"
							: "continuous",
				joint,
				eulerAxis,
				axis,
				min,
				max,
				reference,
				index: el ? joints.length + 7 : -1,
			};
			if (el) {
				const pivot = vec(el, "pos");
				if (pivot.lengthSq()) {
					link.pivot = pivot;
					link.arrow.position.copy(pivot);
				}
				if (
					el.hasAttribute("actuatorfrcrange") &&
					el.getAttribute("actuatorfrclimited") !== "false"
				)
					link.effortLimit = Math.max(
						...numbers(el, "actuatorfrcrange", 2).map(Math.abs),
					);
				joints.push(link);
				rest.push(T.MathUtils.clamp(reference, min, max));
			}
			links.push(link);
			previous = link;
			anchor = link.node;
		}
		const link = links[links.length - 1];
		const inertia = body.querySelector(":scope > inertial");
		if (inertia) {
			const frame = new T.Group();
			transform(inertia, frame, model);
			const mass = numbers(inertia, "mass", 1)[0];
			if (mass > 0) {
				const tensor = inertia.hasAttribute("fullinertia")
					? numbers(inertia, "fullinertia", 6)
					: numbers(inertia, "diaginertia", 3, "0 0 0");
				link.inertial = buildInertial(frame, mass, tensor);
				link.node.add(frame);
			}
		}
		const geoms = Array.from(body.querySelectorAll(":scope > geom"));
		// A contact geom doubles as the surface when no visual set was supplied.
		const separate = geoms.some(visualOnly);
		for (const geom of geoms) {
			if (visualOnly(geom) || !separate) jobs.push(geometry(geom, link.visual));
			if (!visualOnly(geom)) jobs.push(geometry(geom, link.collision, true));
		}
		for (const child of body.querySelectorAll(":scope > body"))
			visit(child, link, link.node);
	}
	for (const w of worlds)
		for (const geom of w.querySelectorAll(":scope > geom"))
			jobs.push(geometry(geom, world));
	for (const body of roots) {
		const stationary = floating.length > 0 && body !== floating[0];
		if (stationary && body.querySelector("joint,freejoint"))
			throw Error("Unsupported MJCF articulated body outside floating base");
		visit(body, undefined, stationary ? world : root);
	}
	await Promise.all(jobs);
	if (!links.length && !world.children.length)
		throw Error("Empty MJCF worldbody");
	if (links.length && !links.some((l) => l.visual.children.length))
		warnings.push(
			"No visible geometry loaded. Check the mesh folder or enable collisions.",
		);
	const robot: Robot = {
		format: "mjcf",
		files,
		path,
		name: xml.getAttribute("model") || path,
		root,
		links,
		joints,
		rest,
		usedMeshes,
		warnings: [...new Set(warnings)],
		inertials: links.flatMap((l) => (l.inertial ? [l.inertial] : [])),
	};
	pose(robot, rest);
	return robot;
}
