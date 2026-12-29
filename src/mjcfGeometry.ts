import * as T from "three";
import { type Files, resolve } from "./files";
import { collisionMaterial, mesh } from "./robot";
import { type Mjcf, numbers, transform, vec } from "./mjcfXml";

function primitive(el: Element, type: string, frame: T.Group) {
	const sizes = el.getAttribute("size")?.trim().split(/\s+/).map(Number) ?? [];
	const [x, y, z] = sizes;
	let half = y;
	if (el.hasAttribute("fromto")) {
		const values = numbers(el, "fromto", 6);
		const a = new T.Vector3().fromArray(values),
			b = new T.Vector3().fromArray(values, 3);
		frame.position.lerpVectors(a, b, 0.5);
		const axis = b.sub(a);
		half = axis.length() / 2;
		frame.quaternion.setFromUnitVectors(
			new T.Vector3(0, 0, 1),
			axis.normalize(),
		);
	}
	if (!sizes.every(Number.isFinite) || (type !== "plane" && !(x > 0)))
		throw Error(`Invalid MJCF ${type} size`);
	if (type === "plane")
		return new T.PlaneGeometry(2 * (x || 10), 2 * (y || 10));
	if (type === "sphere") return new T.SphereGeometry(x);
	if (type === "box" && y > 0 && z > 0)
		return new T.BoxGeometry(2 * x, 2 * y, 2 * z);
	if (type === "ellipsoid" && y > 0 && z > 0)
		return new T.SphereGeometry(1).scale(x, y, z);
	if (type === "capsule" && half > 0)
		return new T.CapsuleGeometry(x, 2 * half, 8, 24).rotateX(Math.PI / 2);
	if (type === "cylinder" && half > 0)
		return new T.CylinderGeometry(x, x, 2 * half, 32).rotateX(Math.PI / 2);
	throw Error(`Unsupported MJCF geometry or invalid size: ${type}`);
}

function assets(root: Element, tag: string) {
	const result = new Map<string, Element>();
	for (const el of root.querySelectorAll(`:scope > asset > ${tag}`)) {
		const name =
			el.getAttribute("name") ||
			el
				.getAttribute("file")
				?.split(/[\\/]/)
				.pop()
				?.replace(/\.[^.]+$/, "");
		if (!name) continue;
		if (result.has(name)) throw Error(`Duplicate MJCF ${tag}: ${name}`);
		result.set(name, el);
	}
	return result;
}

export function geometryLoader(
	model: Mjcf,
	files: Files,
	path: string,
	used: Set<string>,
	warnings: string[],
) {
	const { root, compiler } = model;
	const meshes = assets(root, "mesh"),
		materials = assets(root, "material"),
		textures = assets(root, "texture");
	const cache = new Map<string, Promise<T.Object3D>>();
	const maps = new Map<string, Promise<T.Texture>>();
	function assetPath(el: Element, dir: string) {
		let file = el.getAttribute("file")?.replaceAll("\\", "/");
		if (!file) throw Error(`Missing MJCF ${el.tagName} file`);
		if (compiler.get("strippath") === "true")
			file = file.slice(file.lastIndexOf("/") + 1);
		const prefix = compiler.get(dir) ?? compiler.get("assetdir");
		const key = resolve(
			files,
			path,
			prefix && !file.startsWith("/") ? `${prefix}/${file}` : file,
		);
		used.add(key);
		return key;
	}
	async function texture(name: string) {
		const el = textures.get(name);
		if (!el) throw Error(`Unknown MJCF texture: ${name}`);
		let map: T.Texture;
		if (el.getAttribute("builtin") === "checker") {
			const a = numbers(el, "rgb1", 3, "0.8 0.8 0.8"),
				b = numbers(el, "rgb2", 3, "0.5 0.5 0.5");
			const pixels = [a, b, b, a].flatMap((rgb) =>
				[...rgb, 1].map((c) => Math.round(c * 255)),
			);
			map = new T.DataTexture(new Uint8Array(pixels), 2, 2);
			map.needsUpdate = true;
		} else {
			const key = assetPath(el, "texturedir");
			const image = files.get(key);
			if (!image) throw Error(`Missing texture: ${key}`);
			const url = URL.createObjectURL(image);
			try {
				map = await new T.TextureLoader().loadAsync(url);
			} finally {
				URL.revokeObjectURL(url);
			}
		}
		map.colorSpace = T.SRGBColorSpace;
		map.wrapS = map.wrapT = T.RepeatWrapping;
		return map;
	}
	async function add(el: Element, group: T.Group, collision: boolean) {
		const frame = new T.Group();
		transform(el, frame, model);
		const id = el.getAttribute("mesh");
		const type = el.getAttribute("type") || (id ? "mesh" : "sphere");
		let shape: T.Object3D;
		if (type === "mesh") {
			const asset = meshes.get(id ?? "");
			if (!asset) throw Error(`Unknown MJCF mesh: ${id}`);
			const key = assetPath(asset, "meshdir");
			frame.userData.meshPath = key;
			const loading = cache.get(key) ?? mesh(files, key, used);
			cache.set(key, loading);
			const source = await loading;
			shape = new T.Group();
			shape.scale.copy(vec(asset, "scale", "1 1 1"));
			shape.add(source.clone());
		} else {
			shape = new T.Mesh(primitive(el, type, frame));
		}
		const mat = materials.get(el.getAttribute("material") ?? "");
		const rgba = numbers(
			el.hasAttribute("rgba") ? el : (mat ?? el),
			"rgba",
			4,
			"0.5 0.5 0.5 1",
		);
		const surface = collision
			? collisionMaterial()
			: new T.MeshStandardMaterial({
					color: new T.Color().fromArray(rgba).convertSRGBToLinear(),
					opacity: rgba[3],
					transparent: rgba[3] < 1,
					side: T.DoubleSide,
					roughness: 0.65,
				});
		const name = mat?.getAttribute("texture");
		if (!collision && mat && name) {
			try {
				const loading = maps.get(name) ?? texture(name);
				maps.set(name, loading);
				const map = (await loading).clone();
				map.repeat.fromArray(numbers(mat, "texrepeat", 2, "1 1"));
				if (type === "plane" && mat.getAttribute("texuniform") === "true") {
					const [x, y] =
						el.getAttribute("size")?.split(/\s+/).map(Number) ?? [];
					map.repeat.multiply(new T.Vector2(2 * (x || 10), 2 * (y || 10)));
				}
				surface.map = map;
				if (!el.hasAttribute("rgba") && !mat.hasAttribute("rgba"))
					surface.color.set(0xffffff);
			} catch (error) {
				warnings.push(String(error));
			}
		}
		shape.traverse((obj) => {
			if (obj instanceof T.Mesh) {
				obj.material = surface;
				obj.castShadow = !collision && type !== "plane";
				obj.receiveShadow = type === "plane";
			}
		});
		frame.add(shape);
		group.add(frame);
	}
	return function geometry(el: Element, group: T.Group, collision = false) {
		return add(el, group, collision).catch((error) => {
			warnings.push(String(error));
		});
	};
}
