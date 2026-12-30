import { Vector3 } from "three";
import { expect, it } from "vitest";
import { ellipsoid, principalAxes } from "./inertia";

it("recovers the three radii of a uniform ellipsoid", () => {
	const e = ellipsoid(5, [
		[13, 0, 0],
		[0, 10, 0],
		[0, 0, 5],
	]);
	expect(e?.radii).toEqual([1, 2, 3]);
	expect(
		ellipsoid(1, [
			[1, 0, 0],
			[0, 1, 0],
			[0, 0, 4],
		]),
	).toBeUndefined();
});
it("rotates a full symmetric tensor to its principal axes", () => {
	const t = [
		[3, 0.4, -0.3],
		[0.4, 5, 0.8],
		[-0.3, 0.8, 7],
	];
	const { rotation, moments } = principalAxes(t);
	moments.forEach((v, i) => {
		const col = new Vector3().setFromMatrixColumn(rotation, i);
		for (const [k, row] of t.entries())
			expect(col.dot(new Vector3().fromArray(row))).toBeCloseTo(
				v * col.getComponent(k),
				9,
			);
	});
	expect(rotation.determinant()).toBeCloseTo(1);
});
