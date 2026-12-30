import * as T from "three";
import { type Files, resolve } from "./files";
import { mesh } from "./robot";

function parsePose(text?: string | null) {
	const vals = (text || "")
		.trim()
		.split(/\s+/)
		.map(Number)
		.filter(Number.isFinite);
	const pos = new T.Vector3(vals[0] || 0, vals[1] || 0, vals[2] || 0);
	const euler = new T.Euler(vals[3] || 0, vals[4] || 0, vals[5] || 0, "ZYX");
	return { pos, euler };
}

function applyPose(node: T.Object3D, el: Element) {
	const p = el.querySelector(":scope > pose");
	if (!p) return;
	const { pos, euler } = parsePose(p.textContent);
	node.position.copy(pos);
	node.rotation.copy(euler);
}

function nums(text?: string | null, def = [1, 1, 1]) {
	const arr = (text || "").trim().split(/\s+/).map(Number);
	return arr.length >= def.length && arr.every(Number.isFinite) ? arr : def;
}

export async function loadSdf(
	files: Files,
	path: string,
	usedMeshes?: Set<string>,
): Promise<T.Group> {
	const text = await files.get(path)?.text();
	if (!text || /<!DOCTYPE/i.test(text)) throw Error("Invalid SDF file");
	const xml = new DOMParser().parseFromString(text, "application/xml");
	if (xml.querySelector("parsererror")) throw Error("Invalid SDF XML");
	const root = new T.Group();
	const models = Array.from(xml.querySelectorAll("model"));
	const containers = models.length ? models : [xml.documentElement];

	for (const model of containers) {
		const mGroup = new T.Group();
		applyPose(mGroup, model);
		const links = Array.from(model.querySelectorAll(":scope > link"));
		const linkEls = links.length ? links : [model];
		for (const link of linkEls) {
			const lGroup = new T.Group();
			applyPose(lGroup, link);
			const visuals = Array.from(link.querySelectorAll(":scope > visual"));
			const geomHolders = visuals.length
				? visuals
				: Array.from(link.querySelectorAll(":scope > collision"));
			for (const vis of geomHolders) {
				const geom = vis.querySelector(":scope > geometry")?.firstElementChild;
				if (!geom) continue;
				const vGroup = new T.Group();
				applyPose(vGroup, vis);
				const matColor = vis.querySelector("material > diffuse")?.textContent;
				const rgba = matColor ? nums(matColor, [0.7, 0.72, 0.75, 1]) : null;
				const mat = new T.MeshStandardMaterial({
					color: rgba
						? new T.Color(rgba[0], rgba[1], rgba[2]).convertSRGBToLinear()
						: new T.Color(0x9ea4ab),
					roughness: 0.65,
					metalness: 0.12,
				});
				let obj: T.Object3D | undefined;
				const tag = geom.tagName.toLowerCase();
				if (tag === "box") {
					const [sx, sy, sz] = nums(
						geom.querySelector("size")?.textContent,
						[0.5, 0.5, 0.5],
					);
					obj = new T.Mesh(new T.BoxGeometry(sx, sy, sz), mat);
				} else if (tag === "sphere") {
					const r = nums(geom.querySelector("radius")?.textContent, [0.2])[0];
					obj = new T.Mesh(new T.SphereGeometry(r, 24, 16), mat);
				} else if (tag === "cylinder") {
					const r = nums(geom.querySelector("radius")?.textContent, [0.2])[0];
					const len = nums(geom.querySelector("length")?.textContent, [0.5])[0];
					obj = new T.Mesh(
						new T.CylinderGeometry(r, r, len, 28).rotateX(Math.PI / 2),
						mat,
					);
				} else if (tag === "plane") {
					const [sx, sy] = nums(
						geom.querySelector("size")?.textContent,
						[4, 4],
					);
					obj = new T.Mesh(new T.PlaneGeometry(sx, sy), mat);
				} else if (tag === "mesh") {
					const uri = geom.querySelector("uri")?.textContent?.trim();
					if (uri) {
						const key = resolve(files, path, uri.replace(/^model:\/\//, ""));
						usedMeshes?.add(key);
						obj = await mesh(files, key);
						const [sx, sy, sz] = nums(
							geom.querySelector("scale")?.textContent,
							[1, 1, 1],
						);
						obj.scale.multiply(new T.Vector3(sx, sy, sz));
					}
				}
				if (obj) {
					obj.traverse((x) => {
						if (x instanceof T.Mesh) {
							x.castShadow = true;
							x.receiveShadow = true;
						}
					});
					vGroup.add(obj);
					lGroup.add(vGroup);
				}
			}
			if (lGroup.children.length) mGroup.add(lGroup);
		}
		if (mGroup.children.length) root.add(mGroup);
	}
	if (!root.children.length) throw Error(`No geometry found in ${path}`);
	return root;
}

export function heightfieldFromGrid(raw: unknown, spacing = 0.1): T.Mesh {
	if (
		!Array.isArray(raw) ||
		raw.length < 2 ||
		!Array.isArray(raw[0]) ||
		raw[0].length < 2 ||
		!raw.every((row) => Array.isArray(row) && row.length === raw[0].length)
	)
		throw Error("Expected a 2D numeric heightfield array");
	const rows = raw.length,
		cols = raw[0].length;
	if (rows * cols > 8_000_000)
		throw Error("Heightfield exceeds 8 million samples");
	// Contacts and saved projects must use the same heights as the mesh.
	const grid = (raw as number[][]).map((row) =>
		row.every(Number.isFinite)
			? row
			: row.map((v) => (Number.isFinite(Number(v)) ? Number(v) : 0)),
	);
	const geo = new T.PlaneGeometry(
		(cols - 1) * spacing,
		(rows - 1) * spacing,
		cols - 1,
		rows - 1,
	);
	const pos = geo.attributes.position;
	for (let r = 0; r < rows; r++) {
		for (let c = 0; c < cols; c++) {
			const idx = r * cols + c;
			pos.setZ(idx, grid[r][c]);
		}
	}
	geo.computeVertexNormals();
	const meshObj = new T.Mesh(
		geo,
		new T.MeshStandardMaterial({
			color: 0x7b8691,
			roughness: 0.8,
			metalness: 0.08,
			side: T.DoubleSide,
		}),
	);
	meshObj.receiveShadow = true;
	meshObj.userData.heightfield = { grid, rows, cols, spacing };
	return meshObj;
}
