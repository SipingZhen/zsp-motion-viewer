import { expect, it } from "vitest";
import type { Robot } from "../robot";
import {
	bindRobot,
	forkMotions,
	type Library,
	libraryKey,
	take,
} from "./library";
import {
	defaultPair,
	identifyImport,
	modelOptions,
	robotForMotion,
} from "./roster";

function model(path: string, body = path) {
	return {
		path,
		name: "Arm",
		files: new Map([[path, new File([body], path)]]),
		joints: [],
		rest: [0, 0, 0, 0, 0, 0, 1],
	} as unknown as Robot;
}

it("binds motions to the nearest model directory, accounting for URDF packages and ties", () => {
	const parent = model("root/a.urdf"),
		child = model("root/arm/urdf/b.urdf");
	for (const models of [
		[parent, child],
		[child, parent],
	]) {
		expect(robotForMotion("root/arm/motions/test.json", models)).toBe(child);
		expect(robotForMotion("root/arms/test.json", models)).toBe(parent);
		expect(robotForMotion("other/test.json", models)).toBeUndefined();
		expect(
			robotForMotion("root/arm/test.json", [
				...models,
				model("root/arm/c.urdf"),
			]),
		).toBeUndefined();
	}
});

it("prefers motions beside a scene over another model in the same package", () => {
	const urdf = model("arm/urdf/arm.urdf");
	const scene = model("arm/mjcf/scene.xml");
	const models = [urdf, scene];
	expect(robotForMotion("arm/mjcf/run.json", models)).toBe(scene);
	expect(robotForMotion("arm/urdf/run.json", models)).toBe(urdf);
	expect(robotForMotion("arm/run.json", models)).toBeUndefined();

	const meshUrdf = model("bumi_v2_2/meshes/bumi_v2.urdf");
	expect(robotForMotion("bumi_v2_2/bumi.py", [meshUrdf])).toBe(meshUrdf);
});

it("remaps derived clips when copying a library and remembers missing sources", () => {
	const [rest] = bindRobot(model("arm.urdf"), undefined, new Map()).takes;
	const source = take(rest.clip);
	const derived = { ...take(rest.clip), sourceId: source.id };
	const copies = forkMotions([rest, source, derived], (item) => item);
	expect(copies[1].id).not.toBe(source.id);
	expect(copies[2].sourceId).toBe(copies[1].id);
	expect(forkMotions([rest, derived], (item) => item)[1].sourceId).toBeNull();
});

it("keeps distinct meshes with the same path and URDF in separate libraries", async () => {
	function asset(contents: string) {
		const arm = model("arm.urdf");
		arm.usedMeshes = new Set(["base.stl"]);
		arm.files.set("base.stl", new File([contents], "base.stl"));
		return arm;
	}
	const first = asset("abc");
	first.importOrder = 1;
	const groups = new Map([["urdf:1", bindRobot(first, undefined, new Map())]]);
	const changed = asset("abd"),
		same = asset("abc");
	await identifyImport(changed, groups);
	await identifyImport(same, groups);
	expect(changed.importOrder).toBe(2);
	expect(same.importOrder).toBe(1);
});

it("keeps the active demo on the left when starting comparison", () => {
	const options = modelOptions(new Map());
	expect(defaultPair(options, "bumi")).toEqual(["bumi", "g1"]);
	expect(defaultPair(options, "g1")).toEqual(["g1", "bumi"]);
});

it("uses uploaded model order, including empty libraries and matching joint sets", async () => {
	const groups = new Map<string, Library>();
	const insert = async (robot: Robot) => {
		await identifyImport(robot, groups);
		const group = bindRobot(robot, undefined, new Map());
		groups.set(libraryKey(group), group);
		return libraryKey(group);
	};
	const pair = () => defaultPair(modelOptions(groups));
	expect(pair()).toEqual(["g1", "bumi"]);
	const first = await insert(model("z.urdf"));
	expect(pair()).toEqual([first, "g1"]);
	const second = await insert(model("a.urdf"));
	await insert(model("b.urdf"));
	expect(second).not.toBe(first);
	const parked = groups.get(first) as Library;
	groups.delete(first);
	groups.set(first, parked);
	expect(pair()).toEqual([first, second]);
	expect(await insert(model("a.urdf"))).toBe(second);
	expect(await insert(model("a.urdf", "changed"))).not.toBe(second);
	expect(groups.size).toBe(4);
});
