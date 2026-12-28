import { it, expect } from "vitest";
import { resolve } from "./files";
import { lowest } from "./robot";
import { BoxGeometry, Mesh } from "three";
it("keeps package mesh references local to each robot when folders repeat", () => {
	const paths = ["a/arm/meshes/base.stl", "b/arm/meshes/base.stl"];
	const files = new Map(paths.map((k) => [k, {} as File]));
	for (const dir of ["a", "b"]) {
		const uri = "package://arm/meshes/base.stl";
		expect(resolve(files, `${dir}/arm/urdf/r.urdf`, uri)).toBe(
			`${dir}/arm/meshes/base.stl`,
		);
		expect(() => resolve(files, "r.urdf", uri)).toThrow(/Ambiguous/);
	}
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
it("measures the transformed lowest vertex, not the frame origin", () => {
	const foot = new Mesh(new BoxGeometry(1, 2, 3));
	foot.position.z = 0.8;
	foot.rotation.x = Math.PI / 2;
	foot.updateMatrixWorld();
	expect(lowest(foot)).toBeCloseTo(-0.2);
});
