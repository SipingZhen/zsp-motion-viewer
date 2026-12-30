import * as T from "three";
import { matrix } from "./motion";
import type { Fields } from "./motion/adapters";

type WeightEntry = [number, number]; // [boneIndex, weight]

type MeshBuilder = {
	positions: number[];
	indices: number[];
	skinIndices: number[];
	skinWeights: number[];
};

function createBuilder(): MeshBuilder {
	return { positions: [], indices: [], skinIndices: [], skinWeights: [] };
}

function pushVertex(
	b: MeshBuilder,
	x: number,
	y: number,
	z: number,
	weights: WeightEntry[],
) {
	const idx = b.positions.length / 3;
	b.positions.push(x, y, z);
	const sorted = weights
		.filter(([, w]) => w > 1e-4)
		.sort((a, c) => c[1] - a[1])
		.slice(0, 4);
	const sum = sorted.reduce((acc, [, w]) => acc + w, 0) || 1;
	for (let k = 0; k < 4; k++) {
		b.skinIndices.push(sorted[k]?.[0] ?? 0);
		b.skinWeights.push((sorted[k]?.[1] ?? 0) / sum);
	}
	return idx;
}

function addLoft(
	b: MeshBuilder,
	rings: {
		points: [number, number, number][];
		weights: WeightEntry[];
	}[],
	capStart = true,
	capEnd = true,
) {
	if (rings.length < 2) return;
	const segs = rings[0].points.length;
	const ringStart: number[] = [];
	for (const ring of rings) {
		ringStart.push(b.positions.length / 3);
		for (const pt of ring.points) {
			pushVertex(b, pt[0], pt[1], pt[2], ring.weights);
		}
	}
	for (let r = 0; r < rings.length - 1; r++) {
		const a0 = ringStart[r];
		const b0 = ringStart[r + 1];
		for (let s = 0; s < segs; s++) {
			const sNext = (s + 1) % segs;
			const v00 = a0 + s;
			const v01 = a0 + sNext;
			const v10 = b0 + s;
			const v11 = b0 + sNext;
			b.indices.push(v00, v10, v01, v01, v10, v11);
		}
	}
	if (capStart) {
		const pts = rings[0].points;
		const cx = pts.reduce((s, p) => s + p[0], 0) / segs;
		const cy = pts.reduce((s, p) => s + p[1], 0) / segs;
		const cz = pts.reduce((s, p) => s + p[2], 0) / segs;
		const cIdx = pushVertex(b, cx, cy, cz, rings[0].weights);
		const a0 = ringStart[0];
		for (let s = 0; s < segs; s++) {
			b.indices.push(cIdx, a0 + s, a0 + ((s + 1) % segs));
		}
	}
	if (capEnd) {
		const last = rings[rings.length - 1];
		const pts = last.points;
		const cx = pts.reduce((s, p) => s + p[0], 0) / segs;
		const cy = pts.reduce((s, p) => s + p[1], 0) / segs;
		const cz = pts.reduce((s, p) => s + p[2], 0) / segs;
		const cIdx = pushVertex(b, cx, cy, cz, last.weights);
		const b0 = ringStart[rings.length - 1];
		for (let s = 0; s < segs; s++) {
			b.indices.push(cIdx, b0 + ((s + 1) % segs), b0 + s);
		}
	}
}

function ellipseRingY(
	y: number,
	cx: number,
	cz: number,
	rx: number,
	rzFront: number,
	rzBack: number,
	segs: number,
	squash = 0,
): [number, number, number][] {
	const pts: [number, number, number][] = [];
	for (let i = 0; i < segs; i++) {
		const a = (i / segs) * Math.PI * 2;
		const ca = Math.cos(a);
		const sa = Math.sin(a);
		const rz = sa >= 0 ? rzFront : rzBack;
		// Subtle superellipse / anatomical ribcage shaping
		const x = cx + Math.sign(ca) * Math.abs(ca) ** (1 - squash * 0.18) * rx;
		const z = cz + Math.sign(sa) * Math.abs(sa) ** (1 - squash * 0.14) * rz;
		pts.push([x, y, z]);
	}
	return pts;
}

// SMPL bone indices:
// 0:pelvis, 1:l_hip, 2:r_hip, 3:spine1, 4:l_knee, 5:r_knee, 6:spine2,
// 7:l_ankle, 8:r_ankle, 9:spine3, 10:l_foot, 11:r_foot, 12:neck,
// 13:l_collar, 14:r_collar, 15:head, 16:l_shoulder, 17:r_shoulder,
// 18:l_elbow, 19:r_elbow, 20:l_wrist, 21:r_wrist, 22:l_hand, 23:r_hand
function buildTorsoAndHead(b: MeshBuilder) {
	const segs = 28;
	// [y, cz, rx, rzFront, rzBack, squash, weights]
	const profile: [
		number,
		number,
		number,
		number,
		number,
		number,
		WeightEntry[],
	][] = [
		[-0.125, -0.01, 0.055, 0.055, 0.065, 0, [[0, 1]]],
		[-0.095, -0.012, 0.125, 0.088, 0.105, 0.2, [[0, 1]]],
		[-0.055, -0.014, 0.162, 0.102, 0.128, 0.3, [[0, 1]]],
		[
			-0.01,
			-0.012,
			0.168,
			0.105,
			0.124,
			0.3,
			[
				[0, 0.9],
				[3, 0.1],
			],
		],
		[
			0.045,
			-0.008,
			0.154,
			0.1,
			0.108,
			0.25,
			[
				[0, 0.65],
				[3, 0.35],
			],
		],
		[
			0.105,
			-0.005,
			0.138,
			0.096,
			0.096,
			0.2,
			[
				[0, 0.25],
				[3, 0.75],
			],
		],
		[
			0.165,
			-0.004,
			0.135,
			0.098,
			0.095,
			0.2,
			[
				[3, 0.65],
				[6, 0.35],
			],
		],
		[
			0.23,
			-0.002,
			0.148,
			0.11,
			0.102,
			0.3,
			[
				[3, 0.2],
				[6, 0.8],
			],
		],
		[
			0.295,
			0.002,
			0.164,
			0.122,
			0.108,
			0.4,
			[
				[6, 0.5],
				[9, 0.5],
			],
		],
		[
			0.355,
			0.002,
			0.184,
			0.125,
			0.108,
			0.45,
			[
				[6, 0.15],
				[9, 0.85],
			],
		],
		[
			0.405,
			-0.002,
			0.194,
			0.112,
			0.102,
			0.45,
			[
				[9, 0.9],
				[12, 0.1],
			],
		],
		[
			0.445,
			-0.008,
			0.152,
			0.086,
			0.086,
			0.25,
			[
				[9, 0.7],
				[12, 0.3],
			],
		],
		[
			0.478,
			-0.01,
			0.072,
			0.064,
			0.066,
			0.05,
			[
				[9, 0.3],
				[12, 0.7],
			],
		],
		// Slender anatomical neck
		[
			0.505,
			-0.01,
			0.053,
			0.055,
			0.056,
			0,
			[
				[12, 0.85],
				[15, 0.15],
			],
		],
		[
			0.545,
			-0.008,
			0.051,
			0.054,
			0.055,
			0,
			[
				[12, 0.55],
				[15, 0.45],
			],
		],
		[
			0.575,
			-0.004,
			0.056,
			0.068,
			0.06,
			0,
			[
				[12, 0.2],
				[15, 0.8],
			],
		],
		// Sculpted chin -> jaw -> face -> forehead -> crown
		[0.595, 0.01, 0.064, 0.088, 0.07, 0.1, [[15, 1]]],
		[0.625, 0.012, 0.073, 0.1, 0.084, 0.12, [[15, 1]]],
		[0.655, 0.012, 0.078, 0.108, 0.095, 0.1, [[15, 1]]],
		[0.688, 0.008, 0.079, 0.102, 0.098, 0.08, [[15, 1]]],
		[0.722, 0.003, 0.075, 0.094, 0.094, 0.05, [[15, 1]]],
		[0.752, -0.002, 0.06, 0.074, 0.075, 0, [[15, 1]]],
		[0.774, -0.005, 0.032, 0.04, 0.04, 0, [[15, 1]]],
	];

	const rings = profile.map(([y, cz, rx, rzF, rzB, sq, weights]) => ({
		points: ellipseRingY(y, 0, cz, rx, rzF, rzB, segs, sq),
		weights,
	}));
	// Add subtle nose bridge contour on face rings (indices 17..19, +Z front = segs/4)
	const noseIdx = Math.round(segs / 4);
	rings[17].points[noseIdx][2] += 0.012;
	rings[18].points[noseIdx][2] += 0.018;
	rings[19].points[noseIdx][2] += 0.008;

	addLoft(b, rings, true, true);
}

function buildLeg(b: MeshBuilder, side: 1 | -1) {
	const segs = 22;
	const hipB = side === 1 ? 1 : 2;
	const kneeB = side === 1 ? 4 : 5;
	const ankleB = side === 1 ? 7 : 8;
	const footB = side === 1 ? 10 : 11;

	// Thigh -> knee -> calf -> ankle
	const legProfile: [
		number,
		number,
		number,
		number,
		number,
		number,
		WeightEntry[],
	][] = [
		[
			-0.035,
			side * 0.085,
			-0.01,
			0.076,
			0.084,
			0.092,
			[
				[0, 0.7],
				[hipB, 0.3],
			],
		],
		[
			-0.08,
			side * 0.096,
			-0.006,
			0.081,
			0.084,
			0.09,
			[
				[0, 0.3],
				[hipB, 0.7],
			],
		],
		[-0.15, side * 0.102, 0.0, 0.078, 0.08, 0.082, [[hipB, 1]]],
		[-0.25, side * 0.106, 0.002, 0.068, 0.071, 0.07, [[hipB, 1]]],
		[
			-0.36,
			side * 0.108,
			0.002,
			0.058,
			0.06,
			0.058,
			[
				[hipB, 0.85],
				[kneeB, 0.15],
			],
		],
		[
			-0.44,
			side * 0.11,
			0.004,
			0.052,
			0.056,
			0.053,
			[
				[hipB, 0.55],
				[kneeB, 0.45],
			],
		],
		[
			-0.485,
			side * 0.11,
			0.002,
			0.051,
			0.054,
			0.052,
			[
				[hipB, 0.3],
				[kneeB, 0.7],
			],
		],
		[-0.54, side * 0.11, -0.006, 0.052, 0.052, 0.062, [[kneeB, 1]]],
		// Sculpted calf muscle (slightly back in -Z)
		[-0.61, side * 0.11, -0.014, 0.054, 0.05, 0.066, [[kneeB, 1]]],
		[
			-0.71,
			side * 0.11,
			-0.016,
			0.044,
			0.044,
			0.05,
			[
				[kneeB, 0.9],
				[ankleB, 0.1],
			],
		],
		[
			-0.81,
			side * 0.11,
			-0.018,
			0.036,
			0.038,
			0.04,
			[
				[kneeB, 0.6],
				[ankleB, 0.4],
			],
		],
		[
			-0.87,
			side * 0.11,
			-0.02,
			0.035,
			0.04,
			0.042,
			[
				[kneeB, 0.2],
				[ankleB, 0.8],
			],
		],
		[-0.91, side * 0.11, -0.015, 0.038, 0.048, 0.044, [[ankleB, 1]]],
	];
	addLoft(
		b,
		legProfile
			.slice()
			.reverse()
			.map(([y, cx, cz, rx, rzF, rzB, weights]) => ({
				points: ellipseRingY(y, cx, cz, rx, rzF, rzB, segs, 0.1),
				weights,
			})),
		true,
		true,
	);

	// Sculpted anatomical foot (lofted along Z from heel to rounded toe box, sole flat at y = -0.945)
	const footSegs = 18;
	const footProfile: [number, number, number, number, number, WeightEntry[]][] =
		[
			// [z, cx, cy, rx, ryTop, weights] (bottom rests flat near -0.942)
			[-0.062, side * 0.11, -0.916, 0.024, 0.022, [[ankleB, 1]]],
			[-0.042, side * 0.11, -0.912, 0.036, 0.032, [[ankleB, 1]]],
			[
				-0.005,
				side * 0.11,
				-0.908,
				0.039,
				0.038,
				[
					[ankleB, 0.9],
					[footB, 0.1],
				],
			],
			[
				0.045,
				side * 0.112,
				-0.915,
				0.041,
				0.032,
				[
					[ankleB, 0.65],
					[footB, 0.35],
				],
			],
			[
				0.095,
				side * 0.115,
				-0.922,
				0.045,
				0.024,
				[
					[ankleB, 0.25],
					[footB, 0.75],
				],
			],
			[0.145, side * 0.116, -0.927, 0.043, 0.019, [[footB, 1]]],
			[0.175, side * 0.114, -0.931, 0.031, 0.013, [[footB, 1]]],
		];
	const footRings = footProfile.map(([z, cx, cy, rx, ryTop, weights]) => {
		const pts: [number, number, number][] = [];
		for (let i = 0; i < footSegs; i++) {
			const a = -(i / footSegs) * Math.PI * 2;
			const x = cx + Math.cos(a) * rx;
			const sa = Math.sin(a);
			// Flatten bottom of sole at y = -0.942
			const y = sa >= 0 ? cy + sa * ryTop : Math.max(-0.942, cy + sa * 0.022);
			pts.push([x, y, z]);
		}
		return { points: pts, weights };
	});
	addLoft(b, footRings, true, true);
}

function buildArm(b: MeshBuilder, side: 1 | -1) {
	const segs = 20;
	const collarB = side === 1 ? 13 : 14;
	const shB = side === 1 ? 16 : 17;
	const elbB = side === 1 ? 18 : 19;
	const wriB = side === 1 ? 20 : 21;
	const handB = side === 1 ? 22 : 23;

	// Loft along ±X from deltoid cap -> upper arm -> elbow -> forearm -> wrist -> sculpted hand
	// [xDist, cy, cz, ry, rz, weights]
	const armProfile: [number, number, number, number, number, WeightEntry[]][] =
		[
			[
				0.14,
				0.395,
				-0.01,
				0.062,
				0.064,
				[
					[9, 0.55],
					[collarB, 0.35],
					[shB, 0.1],
				],
			],
			[
				0.185,
				0.398,
				-0.012,
				0.058,
				0.06,
				[
					[collarB, 0.45],
					[shB, 0.55],
				],
			],
			[0.23, 0.398, -0.014, 0.052, 0.052, [[shB, 1]]],
			[0.31, 0.392, -0.016, 0.047, 0.048, [[shB, 1]]],
			[
				0.4,
				0.386,
				-0.018,
				0.041,
				0.043,
				[
					[shB, 0.85],
					[elbB, 0.15],
				],
			],
			[
				0.455,
				0.383,
				-0.02,
				0.039,
				0.04,
				[
					[shB, 0.45],
					[elbB, 0.55],
				],
			],
			[0.505, 0.383, -0.016, 0.042, 0.043, [[elbB, 1]]],
			[0.59, 0.383, -0.012, 0.036, 0.037, [[elbB, 1]]],
			[
				0.675,
				0.383,
				-0.01,
				0.028,
				0.032,
				[
					[elbB, 0.65],
					[wriB, 0.35],
				],
			],
			[
				0.71,
				0.383,
				-0.01,
				0.025,
				0.033,
				[
					[wriB, 0.8],
					[handB, 0.2],
				],
			],
			// Sculpted palm & fingers
			[
				0.755,
				0.382,
				-0.008,
				0.02,
				0.042,
				[
					[wriB, 0.4],
					[handB, 0.6],
				],
			],
			[0.805, 0.381, -0.008, 0.015, 0.041, [[handB, 1]]],
			[0.855, 0.381, -0.008, 0.011, 0.033, [[handB, 1]]],
			[0.885, 0.381, -0.008, 0.008, 0.019, [[handB, 1]]],
		];

	const rings = armProfile.map(([d, cy, cz, ry, rz, weights]) => {
		const x = side * d;
		const pts: [number, number, number][] = [];
		for (let i = 0; i < segs; i++) {
			const a = (i / segs) * Math.PI * 2;
			// Outward normal winding for +X (side=1) and -X (side=-1)
			const ang = side === 1 ? -a : a;
			pts.push([x, cy + Math.cos(ang) * ry, cz + Math.sin(ang) * rz]);
		}
		return { points: pts, weights };
	});
	addLoft(b, rings, true, true);

	// Sculpted thumb protruding slightly +Z from palm
	const thumbSegs = 12;
	const thumbRings = [
		[0.735, 0.378, 0.026, 0.012, 0.013],
		[0.765, 0.376, 0.048, 0.01, 0.011],
		[0.795, 0.375, 0.064, 0.008, 0.009],
	].map(([d, cy, cz, rx, ry]) => {
		const pts: [number, number, number][] = [];
		for (let i = 0; i < thumbSegs; i++) {
			const a = -(i / thumbSegs) * Math.PI * 2;
			pts.push([side * d + Math.cos(a) * rx, cy + Math.sin(a) * ry, cz]);
		}
		return { points: pts, weights: [[handB, 1]] as WeightEntry[] };
	});
	addLoft(b, thumbRings, true, true);
}

export function smplMaterial() {
	return new T.MeshStandardMaterial({
		color: 0xc5cdd6,
		roughness: 0.56,
		metalness: 0.06,
	});
}

export function createBuiltInHumanMesh(bones: T.Bone[]): T.SkinnedMesh {
	const b = createBuilder();
	buildTorsoAndHead(b);
	buildLeg(b, 1);
	buildLeg(b, -1);
	buildArm(b, 1);
	buildArm(b, -1);

	const geo = new T.BufferGeometry();
	geo.setAttribute("position", new T.Float32BufferAttribute(b.positions, 3));
	geo.setIndex(b.indices);
	geo.setAttribute("skinIndex", new T.Uint16BufferAttribute(b.skinIndices, 4));
	geo.setAttribute(
		"skinWeight",
		new T.Float32BufferAttribute(b.skinWeights, 4),
	);
	geo.computeVertexNormals();
	geo.computeBoundingBox();
	geo.computeBoundingSphere();

	const mesh = new T.SkinnedMesh(geo, smplMaterial());
	mesh.castShadow = true;
	mesh.receiveShadow = true;
	mesh.frustumCulled = false;
	const skeleton = new T.Skeleton(bones);
	mesh.bind(skeleton);
	return mesh;
}

export function isOfficialSmplModelFile(d: Fields): boolean {
	const verts = matrix(d.v_template);
	const faces = matrix(d.f ?? d.faces);
	const weights = matrix(d.weights ?? d.lbs_weights);
	return (
		verts.length >= 1000 &&
		verts[0].length >= 3 &&
		faces.length >= 1000 &&
		faces[0].length >= 3 &&
		weights.length === verts.length
	);
}

function extractOfficialJoints(
	d: Fields,
): [number, number, number][] | undefined {
	const verts = matrix(d.v_template);
	const rawJ = matrix(d.J);
	if (rawJ.length >= 22 && rawJ[0].length >= 3) {
		// SMPL-H (52) / SMPL-X (55) store jaw/eyes/fingers at indices >= 22, not hand centers.
		const count = rawJ.length > 24 ? 22 : Math.min(24, rawJ.length);
		return rawJ.slice(0, count).map((r) => [r[0], r[1], r[2]]);
	}
	const reg = d.J_regressor;
	// 1. Dense J_regressor (24 x V or 55 x V)
	const dense = matrix(reg);
	if (dense.length >= 22 && dense[0].length === verts.length) {
		const count = dense.length > 24 ? 22 : Math.min(24, dense.length);
		return Array.from({ length: count }, (_, j) => {
			let x = 0,
				y = 0,
				z = 0;
			const row = dense[j];
			for (let v = 0; v < verts.length; v++) {
				const w = row[v];
				if (w) {
					x += w * verts[v][0];
					y += w * verts[v][1];
					z += w * verts[v][2];
				}
			}
			return [x, y, z] as [number, number, number];
		});
	}
	// 2. Scipy sparse CSC/CSR J_regressor reconstructed from .pkl
	if (reg && typeof reg === "object" && !Array.isArray(reg)) {
		const sp = reg as Record<string, unknown>;
		const data = Array.isArray(sp.data) ? (sp.data as number[]) : undefined;
		const indices = Array.isArray(sp.indices)
			? (sp.indices as number[])
			: undefined;
		const indptr = Array.isArray(sp.indptr)
			? (sp.indptr as number[])
			: undefined;
		const shape = Array.isArray(sp._shape ?? sp.shape)
			? ((sp._shape ?? sp.shape) as number[])
			: undefined;
		if (data && indices && indptr && shape && shape.length === 2) {
			const [rows, cols] = shape;
			if (rows >= 22 && cols === verts.length) {
				const count = rows > 24 ? 22 : Math.min(24, rows);
				const out: [number, number, number][] = Array.from(
					{ length: count },
					() => [0, 0, 0],
				);
				if (indptr.length === cols + 1) {
					// CSC format (default in MPI SMPL_NEUTRAL.pkl)
					for (let c = 0; c < cols; c++) {
						const start = Math.max(0, indptr[c]);
						const end = Math.min(indptr[c + 1], indices.length, data.length);
						for (let p = start; p < end; p++) {
							const r = indices[p];
							if (r >= 0 && r < out.length) {
								const w = data[p];
								out[r][0] += w * verts[c][0];
								out[r][1] += w * verts[c][1];
								out[r][2] += w * verts[c][2];
							}
						}
					}
					return out;
				}
				if (indptr.length === rows + 1) {
					// CSR format
					for (let r = 0; r < out.length; r++) {
						const start = Math.max(0, indptr[r]);
						const end = Math.min(indptr[r + 1], indices.length, data.length);
						for (let p = start; p < end; p++) {
							const c = indices[p];
							if (c >= 0 && c < verts.length) {
								const w = data[p];
								out[r][0] += w * verts[c][0];
								out[r][1] += w * verts[c][1];
								out[r][2] += w * verts[c][2];
							}
						}
					}
					return out;
				}
			}
		}
	}
	return undefined;
}

export function officialSmplJointOffsets(
	d: Fields,
	parentIndices: number[],
): {
	offsets?: [number, number, number][];
	pelvisShift: [number, number, number];
} {
	const joints = extractOfficialJoints(d);
	if (!joints || joints.length < 22) return { pelvisShift: [0, 0, 0] };
	const pelvisShift: [number, number, number] = [
		joints[0][0],
		joints[0][1],
		joints[0][2],
	];
	const offsets: [number, number, number][] = parentIndices.map((p, idx) => {
		if (idx === 0 || p < 0) return [0, 0, 0];
		if (idx < joints.length && p < joints.length) {
			return [
				joints[idx][0] - joints[p][0],
				joints[idx][1] - joints[p][1],
				joints[idx][2] - joints[p][2],
			];
		}
		// Fallback for SMPL-H/SMPL-X models where indices 22/23 aren't hands
		return idx === 22 ? [0.085, 0, 0] : [-0.085, 0, 0];
	});
	return { offsets, pelvisShift };
}

export function createOfficialSmplMesh(
	d: Fields,
	bones: T.Bone[],
	pelvisShift: [number, number, number] = [0, 0, 0],
): T.SkinnedMesh {
	const verts = matrix(d.v_template);
	const faces = matrix(d.f ?? d.faces);
	const weights = matrix(d.weights ?? d.lbs_weights);
	const vCount = verts.length;
	const numSrcBones = weights[0]?.length ?? bones.length;

	// Build bone-remapping table so SMPL-H (52) / SMPL-X (55) finger & face joints
	// fold cleanly onto their ancestor body bone (head / left_wrist / right_wrist)
	// instead of collapsing vertices toward pelvis.
	const kintree = matrix(d.kintree_table);
	const parents = kintree.length >= 1 ? kintree[0] : [];
	const maxBodyBone = numSrcBones > 24 ? 21 : Math.min(23, bones.length - 1);
	const mapBone = (b: number) => {
		let cur = b;
		let guard = 0;
		while (cur > maxBodyBone && guard++ < 16) {
			const p = parents[cur];
			if (p === undefined || p < 0 || p >= numSrcBones || p === cur) {
				// Fallback heuristics for SMPL-X / SMPL-H when kintree_table is absent
				if (numSrcBones >= 55) {
					if (cur <= 24) return 15; // jaw / eyes -> head
					return cur < 40 ? 20 : 21; // hands -> wrists
				}
				if (numSrcBones >= 52) {
					return cur < 37 ? 20 : 21; // hands -> wrists
				}
				return 0;
			}
			cur = p;
		}
		return Math.max(0, Math.min(bones.length - 1, cur));
	};
	const boneRemap = Array.from({ length: numSrcBones }, (_, j) => mapBone(j));

	const pos = new Float32Array(vCount * 3);
	const skinIdx = new Uint16Array(vCount * 4);
	const skinW = new Float32Array(vCount * 4);
	const [sx, sy, sz] = pelvisShift;

	for (let i = 0; i < vCount; i++) {
		pos[i * 3] = (verts[i][0] || 0) - sx;
		pos[i * 3 + 1] = (verts[i][1] || 0) - sy;
		pos[i * 3 + 2] = (verts[i][2] || 0) - sz;
		const row = weights[i] || [];
		const accum = new Map<number, number>();
		for (let j = 0; j < row.length; j++) {
			const w = row[j];
			if (w > 1e-5) {
				const target = boneRemap[j] ?? 0;
				accum.set(target, (accum.get(target) ?? 0) + w);
			}
		}
		const pairs = [...accum.entries()].sort((a, c) => c[1] - a[1]).slice(0, 4);
		const sum = pairs.reduce((s, [, w]) => s + w, 0) || 1;
		for (let k = 0; k < 4; k++) {
			skinIdx[i * 4 + k] = pairs[k]?.[0] ?? 0;
			skinW[i * 4 + k] = (pairs[k]?.[1] ?? 0) / sum;
		}
	}

	const idx = new Uint32Array(faces.length * 3);
	for (let i = 0; i < faces.length; i++) {
		idx[i * 3] = faces[i][0] || 0;
		idx[i * 3 + 1] = faces[i][1] || 0;
		idx[i * 3 + 2] = faces[i][2] || 0;
	}

	const geo = new T.BufferGeometry();
	geo.setAttribute("position", new T.BufferAttribute(pos, 3));
	geo.setIndex(new T.BufferAttribute(idx, 1));
	geo.setAttribute("skinIndex", new T.BufferAttribute(skinIdx, 4));
	geo.setAttribute("skinWeight", new T.BufferAttribute(skinW, 4));
	geo.computeVertexNormals();
	geo.computeBoundingBox();
	geo.computeBoundingSphere();

	const mesh = new T.SkinnedMesh(geo, smplMaterial());
	mesh.castShadow = true;
	mesh.receiveShadow = true;
	mesh.frustumCulled = false;
	const skeleton = new T.Skeleton(bones);
	mesh.bind(skeleton);
	return mesh;
}
