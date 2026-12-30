import type { Robot } from "../robot";
import { type Library, libraryKey, rigKey } from "./library";

export type ModelOption = { key: string; name: string; user: boolean };

// The active library is outside the shelf. Its insertion order changes on every switch.
export function modelOptions(groups: Map<string, Library>): ModelOption[] {
	const models = [...groups.values()].sort(
		(a, b) =>
			(a.robot.importOrder ?? Infinity) - (b.robot.importOrder ?? Infinity),
	);
	const options = models.map((group) => {
		const { robot } = group;
		const user = robot.importOrder !== undefined;
		const name = user
			? `${robot.name} · ${robot.path} (#${robot.importOrder})`
			: robot.name;
		return { key: libraryKey(group), name, user };
	});
	for (const [key, name] of [
		["g1", "Unitree G1"],
		["bumi", "Noetix Bumi"],
	])
		if (!groups.has(key)) options.push({ key, name, user: false });
	return options;
}

export function defaultPair(
	options: ModelOption[],
	activeKey?: string,
): [string, string] {
	if (activeKey === "bumi") return ["bumi", "g1"];
	const users = options.filter((o) => o.user);
	return users.length ? [users[0].key, users[1]?.key ?? "g1"] : ["g1", "bumi"];
}

// Match the closest containing directory. Two models in that directory are ambiguous.
export function robotForMotion<T extends Pick<Robot, "path">>(
	path: string,
	models: T[],
) {
	let longest = -1;
	let match: T | undefined;
	for (const model of models) {
		const folder = model.path.slice(0, model.path.lastIndexOf("/") + 1);
		const dir = path.startsWith(folder)
			? folder
			: folder.replace(/(^|\/)(?:urdf|mjcf|mujoco|xml|meshes)\/$/i, "$1");
		if (!path.startsWith(dir) || dir.length < longest) continue;
		match = dir.length === longest ? undefined : model;
		longest = dir.length;
	}
	return match;
}

async function sameMeshes(a: Robot, b: Robot) {
	if (a.usedMeshes?.size !== b.usedMeshes?.size) return false;
	for (const path of a.usedMeshes ?? []) {
		const first = a.files.get(path),
			second = b.files.get(path);
		if (
			!b.usedMeshes?.has(path) ||
			!first ||
			!second ||
			first.size !== second.size
		)
			return false;
		if (first === second) continue;
		// Bound memory when checking whether a repeated import changed a large mesh.
		const chunk = 1024 * 1024;
		for (let i = 0; i < first.size; i += chunk) {
			const x = new Uint8Array(await first.slice(i, i + chunk).arrayBuffer());
			const y = new Uint8Array(await second.slice(i, i + chunk).arrayBuffer());
			for (let j = 0; j < x.length; j++) if (x[j] !== y[j]) return false;
		}
	}
	return true;
}

export async function identifyImport(
	model: Robot,
	groups: Map<string, Library>,
) {
	let last = 0;
	for (const saved of groups.values()) {
		const other = saved.robot;
		if (other.importOrder === undefined) continue;
		last = Math.max(last, other.importOrder);
		if (
			other.path === model.path &&
			rigKey(other) === rigKey(model) &&
			(await other.files.get(other.path)?.text()) ===
				(await model.files.get(model.path)?.text()) &&
			(await sameMeshes(other, model))
		) {
			model.importOrder = other.importOrder;
			return;
		}
	}
	model.importOrder = last + 1;
}
