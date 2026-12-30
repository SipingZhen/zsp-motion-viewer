import { BoxGeometry, BufferGeometry, Mesh } from "three";
import { expect, it } from "vitest";
import { isJsonMotionText, linkTableCsv, looseMeshes, resolve } from "./files";
import { lowest } from "./robot";

it("keeps package mesh references local to each robot when folders repeat", () => {
	const paths = ["a/arm/meshes/base.stl", "b/arm/meshes/base.stl"];
	const files = new Map(paths.map((k) => [k, {} as File]));
	for (const dir of ["a", "b"]) {
		const uri = "package://arm/meshes/base.stl";
		expect(resolve(files, `${dir}/arm/urdf/r.urdf`, uri)).toBe(
			`${dir}/arm/meshes/base.stl`,
		);
		expect(resolve(files, `${dir}/arm/urdf/r.urdf`, "meshes/base.stl")).toBe(
			`${dir}/arm/meshes/base.stl`,
		);
		expect(() => resolve(files, "r.urdf", uri)).toThrow(/Ambiguous/);
	}
});
it("resolves case-insensitive extensions, percent signs, and URI schemes", () => {
	const files = new Map(
		["bot/meshes/Part_50%.STL", "bot/meshes/cap.DAE"].map((k) => [
			k,
			{} as File,
		]),
	);
	expect(resolve(files, "bot/urdf/r.urdf", "../meshes/part_50%.stl")).toBe(
		"bot/meshes/Part_50%.STL",
	);
	expect(resolve(files, "bot/urdf/r.urdf", "file://meshes/cap.dae")).toBe(
		"bot/meshes/cap.DAE",
	);
	expect(resolve(files, "bot/urdf/r.urdf", "model://bot/meshes/cap.dae")).toBe(
		"bot/meshes/cap.DAE",
	);
});
it("resolves nested package paths and refuses ambiguous names", () => {
	const files = new Map(
		["目录/robot/meshes/a.stl", "b/meshes/a.stl"].map((k) => [k, {} as File]),
	);
	for (const uri of ["../meshes/a.stl", "package://robot/meshes/a.stl"])
		expect(resolve(files, "目录/robot/urdf/r.urdf", uri)).toBe(
			"目录/robot/meshes/a.stl",
		);
	expect(() => resolve(files, "r.urdf", "a.stl")).toThrow(/Ambiguous/);
	expect(() => resolve(files, "r.urdf", "wrong.obj")).toThrow(/Missing/);
});
it("does not drop duplicate robot meshes on the ground", () => {
	const paths = [
		"Minione/meshes/waist_yaw_link.STL",
		"Minione/mujoco/assets/waist_yaw_link.STL",
		"Minione/meshes/base_link.STL",
		"props/ball.stl",
	];
	const used = [
		"Minione/meshes/waist_yaw_link.STL",
		"Minione/meshes/base_link.STL",
	];
	expect(looseMeshes(paths, used, 1)).toEqual(["props/ball.stl"]);
	expect(looseMeshes(paths, used, 0)).toEqual([
		"Minione/mujoco/assets/waist_yaw_link.STL",
		"props/ball.stl",
	]);
});
it("recognizes a SolidWorks link table and leaves motion csv alone", () => {
	expect(
		linkTableCsv("Link Name,Mesh Filename,Joint Name\nbase_link,a.stl,waist"),
	).toBe(true);
	expect(
		linkTableCsv(
			"joint_name,parent_link,child_link,urdf_original_type\nhip,pelvis,thigh,revolute",
		),
	).toBe(true);
	expect(linkTableCsv("root_x,root_y,joint\n0,0,0.1")).toBe(false);
});
it("recognizes DeepMimic/AMP JSON motion .txt files and ignores plain text", () => {
	expect(isJsonMotionText('{"Loop": "wrap", "Frames": [[0.033, 0, 0]]}')).toBe(
		true,
	);
	expect(
		isJsonMotionText(
			'{"LoopMode": "Wrap", "FrameDuration": 0.02, "Frames": [[0, 0, 0]]}',
		),
	).toBe(true);
	expect(isJsonMotionText("CC0 1.0 Universal\nPublic Domain Dedication")).toBe(
		false,
	);
	expect(isJsonMotionText("cmake_minimum_required(VERSION 3.10)")).toBe(false);
});
it("measures the transformed lowest vertex and skips empty meshes", () => {
	const foot = new Mesh(new BoxGeometry(1, 2, 3));
	foot.position.z = 0.8;
	foot.rotation.x = Math.PI / 2;
	foot.updateMatrixWorld();
	expect(lowest(foot)).toBeCloseTo(-0.2);
	expect(lowest(new Mesh(new BufferGeometry()))).toBe(Infinity);
});
