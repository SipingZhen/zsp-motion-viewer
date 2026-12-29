import * as T from "three";

// Jacobi rotations for a symmetric 3x3 tensor, retaining its orthonormal basis.
export function principalAxes(tensor: number[][]) {
	const a = tensor.map((row) => row.slice());
	const basis: number[][] = [
		[1, 0, 0],
		[0, 1, 0],
		[0, 0, 1],
	];
	const tol = Math.max(...tensor.flat().map(Math.abs)) * 1e-12;
	for (let iter = 0; iter < 32; iter++) {
		let p = 0,
			q = 1;
		for (const [i, j] of [
			[0, 2],
			[1, 2],
		])
			if (Math.abs(a[i][j]) > Math.abs(a[p][q])) {
				p = i;
				q = j;
			}
		if (Math.abs(a[p][q]) <= tol) break;
		const angle = 0.5 * Math.atan2(2 * a[p][q], a[q][q] - a[p][p]);
		const c = Math.cos(angle),
			s = Math.sin(angle);
		function rotate(x: number, y: number) {
			return [c * x - s * y, s * x + c * y];
		}
		for (const row of [...a, ...basis])
			[row[p], row[q]] = rotate(row[p], row[q]);
		for (let i = 0; i < 3; i++) [a[p][i], a[q][i]] = rotate(a[p][i], a[q][i]);
	}
	const moments = a.map((r, i) => r[i]);
	const [x, y, z] = [0, 1, 2].map((i) =>
		new T.Vector3().fromArray(basis.map((r) => r[i])),
	);
	return { moments, rotation: new T.Matrix4().makeBasis(x, y, z) };
}
export function ellipsoid(mass: number, tensor: number[][]) {
	const { moments, rotation } = principalAxes(tensor);
	const sum = moments.reduce((x, y) => x + y, 0);
	const radii = moments.map((v) => Math.sqrt((2.5 * (sum - 2 * v)) / mass));
	if (mass <= 0 || radii.some((x) => !Number.isFinite(x) || x <= 0)) return;
	return { moments, radii, rotation };
}
export function marker(radius: number, color: number) {
	const m = new T.Mesh(
		new T.SphereGeometry(radius, 16, 12),
		new T.MeshBasicMaterial({
			color,
			depthTest: false,
			depthWrite: false,
			transparent: true,
		}),
	);
	m.renderOrder = 98;
	m.visible = false;
	return m;
}
export function massProperties(e: Element, frame: T.Group) {
	const mass = Number(e.querySelector("mass")?.getAttribute("value"));
	if (!Number.isFinite(mass) || mass <= 0) return;
	const data = e.querySelector("inertia");
	const moment = (key: string) => Number(data?.getAttribute(key) ?? 0);
	return buildInertial(
		frame,
		mass,
		["ixx", "iyy", "izz", "ixy", "ixz", "iyz"].map(moment),
	);
}

export function buildInertial(frame: T.Group, mass: number, tensor: number[]) {
	const center = marker(0.012, 0xff6599);
	frame.add(center);
	const [xx, yy, zz, xy = 0, xz = 0, yz = 0] = tensor;
	const axes = ellipsoid(mass, [
		[xx, xy, xz],
		[xy, yy, yz],
		[xz, yz, zz],
	]);
	let shape: T.Mesh | undefined;
	if (axes) {
		shape = new T.Mesh(
			new T.SphereGeometry(1, 20, 12),
			new T.MeshBasicMaterial({
				color: 0xc5a0ff,
				transparent: true,
				opacity: 0.31,
				depthTest: false,
				depthWrite: false,
			}),
		);
		shape.scale.fromArray(axes.radii);
		shape.quaternion.setFromRotationMatrix(axes.rotation);
		shape.visible = false;
		shape.renderOrder = 80;
		frame.add(shape);
	}
	return { mass, frame, center, shape, moments: axes?.moments };
}
export type Inertial = NonNullable<ReturnType<typeof massProperties>>;
export function centerOfMass(parts: Inertial[]) {
	const center = new T.Vector3(),
		p = new T.Vector3();
	let total = 0;
	for (const part of parts) {
		center.addScaledVector(
			p.setFromMatrixPosition(part.frame.matrixWorld),
			part.mass,
		);
		total += part.mass;
	}
	return total ? center.divideScalar(total) : undefined;
}
