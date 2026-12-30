import { Group, type Object3D, Quaternion, Vector3 } from "three";
import { pose, type Robot } from "../robot";
import type { Fields } from "./adapters";
import type { Options } from "./index";

export type JointOrder = {
	name:
		| "Python config"
		| "Model order"
		| "Breadth first"
		| "Left then right"
		| "Paired limbs"
		| "Joint limits"
		| "Trailing joints"
		| "Last joints per side";
	// Indexed by model joint, values are zero-based source columns.
	map: number[];
};

// A reduced rig can receive a full-body AMP clip. Only expose additional
// columns if the velocity block independently confirms where positions end.
export function ampColumns(rows: number[][], robot: Robot, d: Fields) {
	const n = robot.joints.length,
		width = rows[0].length;
	if (
		rows.length < 12 ||
		n < 2 ||
		n % 2 ||
		width > 256 ||
		width <= 14 + 2 * n ||
		(d.NumDofs ?? d.NumJoints ?? d.dof) !== undefined ||
		!robot.joints.every((j, i) =>
			i < n / 2
				? /^(left|l)[_.-]/i.test(j.joint)
				: /^(right|r)[_.-]/i.test(j.joint),
		)
	)
		return n;
	const samples = Array.from(
		{ length: 64 },
		(_, i) => 1 + Math.round((i * (rows.length - 3)) / 63),
	);
	const matches: number[] = [];
	for (let size = n; size * 2 + 14 < width; size += 2) {
		const keys = (width - 14 - size * 2) / 3;
		if (
			!Number.isInteger(keys) ||
			keys > 16 ||
			(Array.isArray(d.KeyPosNames) && keys !== d.KeyPosNames.length)
		)
			continue;
		if (size === n) return n;
		let dot = 0,
			dx2 = 0,
			v2 = 0;
		for (const i of samples)
			for (let k = 0; k < size; k++) {
				const dx = rows[i + 1][7 + k] - rows[i - 1][7 + k];
				const v = rows[i][width - 1 - size + k];
				dot += dx * v;
				dx2 += dx * dx;
				v2 += v * v;
			}
		// A static clip has no usable derivative. Require stationary angles and
		// velocities, followed by a distinct, varying key-position block.
		const stationary =
			samples.every(
				(i) =>
					rows[i]
						.slice(7, 7 + size)
						.every((v, k) => Math.abs(v - rows[0][7 + k]) < 0.001) &&
					rows[i].slice(width - 7 - size, -1).every((v) => Math.abs(v) < 0.1),
			) &&
			samples.some((i) =>
				rows[i]
					.slice(7 + size, 10 + size)
					.some((v, k) => Math.abs(v - rows[0][7 + size + k]) > 0.005),
			);
		if (dot > 0.92 * Math.sqrt(dx2 * v2) || stationary) matches.push(size);
	}
	return matches.length === 1 ? matches[0] : n;
}

function presets(robot: Robot, count: number) {
	const indices = robot.joints.map((_, i) => i);
	const result: JointOrder[] = [];
	function add(name: JointOrder["name"], order: number[]) {
		const map = new Array<number>(indices.length);
		order.forEach((joint, col) => {
			map[joint] = col;
		});
		if (!result.some((p) => p.map.every((v, i) => v === map[i])))
			result.push({ name, map });
	}
	add("Model order", indices);
	if (count > indices.length) {
		const extra = count - indices.length;
		result.push({
			name: "Trailing joints",
			map: indices.map((i) => i + extra),
		});
		result.push({
			name: "Last joints per side",
			map: indices.map((i) => i + (i < indices.length / 2 ? extra / 2 : extra)),
		});
		return result;
	}
	add(
		"Breadth first",
		[...indices].sort((a, b) => robot.joints[a].depth - robot.joints[b].depth),
	);
	const sides = robot.joints.map((j) =>
		/^(left|right|l|r)[_.-]/i.exec(j.joint)?.[1][0].toLowerCase(),
	);
	const left = indices.filter((i) => sides[i] === "l"),
		right = indices.filter((i) => sides[i] === "r");
	if (left.length && left.length === right.length) {
		const slots = indices.filter((i) => sides[i]);
		function inSlots(order: number[]) {
			const copy = indices.slice();
			slots.forEach((i, k) => {
				copy[i] = order[k];
			});
			return copy;
		}
		add("Left then right", inSlots([...left, ...right]));
		// Keep each kinematic branch together, including fixed intermediate links.
		const branches = (side: number[]) => {
			const groups: number[][] = [];
			for (const i of side) {
				const group = groups.at(-1);
				if (!group || robot.joints[i].depth <= robot.joints[group[0]].depth)
					groups.push([i]);
				else group.push(i);
			}
			return groups;
		};
		const l = branches(left),
			r = branches(right);
		if (l.length === r.length && l.every((g, i) => g.length === r[i].length))
			add("Paired limbs", inSlots(l.flatMap((g, i) => [...g, ...r[i]])));
	}
	return result;
}

// Copy only the transform paths, never meshes or the live viewer pose.
function skeleton(robot: Robot) {
	const root = new Group();
	const nodes = new Map<Object3D, Object3D>([[robot.root, root]]);
	function copy(node: Object3D): Object3D {
		const known = nodes.get(node);
		if (known) return known;
		const clone = node.clone(false);
		nodes.set(node, clone);
		(node.parent ? copy(node.parent) : root).add(clone);
		return clone;
	}
	const links = robot.links.map((l) => copy(l.node));
	const joints = robot.joints.map((j) => ({
		...j,
		node: copy(j.node) as Group,
	}));
	return { root, links, joints };
}

// Compare whole trajectories so the nearest link cannot change between frames.
function keyErrors(
	robot: Robot,
	rows: number[][],
	opt: Options,
	d: Fields,
	candidates: JointOrder[],
	n: number,
) {
	const width = rows[0].length;
	const tail = width - 7 - n;
	const keys = Array.isArray(d.KeyPosNames)
		? d.KeyPosNames.length
		: Math.floor((tail - 6 - n) / 3);
	if (
		(d.KeyPositionFrame !== undefined &&
			!["body", "world_relative"].includes(String(d.KeyPositionFrame))) ||
		keys < 1 ||
		keys > 16 ||
		tail < keys * 3 ||
		!robot.links?.length ||
		!robot.root ||
		robot.links.length > 128 ||
		!["xyzw", "wxyz"].includes(opt.order) ||
		opt.packedOrder === "quat-pos" ||
		opt.left ||
		opt.up !== "Z"
	)
		return;
	const rig = skeleton(robot);
	if (n > robot.joints.length) rig.links = rig.joints.map((j) => j.node);
	const q = new Quaternion(),
		point = new Vector3(),
		pos = new Vector3();
	const body = d.KeyPositionFrame === "body";
	return candidates.map(({ map }) => {
		const errors = Array.from(
			{ length: keys },
			() => new Float64Array(rig.links.length),
		);
		for (const row of rows) {
			if (body) q.identity();
			else if (opt.order === "xyzw") q.fromArray(row, 3).normalize();
			else q.set(row[4], row[5], row[6], row[3]).normalize();
			const angles = map.map(
				(i) => row[7 + i] * (opt.unit === "deg" ? Math.PI / 180 : 1),
			);
			pose(rig, [0, 0, 0, ...q.toArray(), ...angles]);
			for (const [k, dist] of errors.entries()) {
				point.fromArray(row, 7 + n + 3 * k).multiplyScalar(opt.scale);
				rig.links.forEach((node, i) => {
					dist[i] += point.distanceToSquared(
						pos.setFromMatrixPosition(node.matrixWorld),
					);
				});
			}
		}
		// A two-branch reduced rig can only explain its own two endpoints.
		const distances = errors.map((e) => Math.min(...e)).sort((a, b) => a - b);
		const used = n > robot.joints.length ? Math.min(2, keys) : keys;
		return Math.sqrt(
			distances.slice(0, used).reduce((a, b) => a + b, 0) / used / rows.length,
		);
	});
}

export function jointOrder(
	robot: Robot,
	rows: number[][],
	offset: number,
	opt: Options,
	d: Fields,
	columns: number,
	configuredOrder?: string[],
) {
	const joints = robot.joints;
	const choices = presets(robot, columns);
	const fallback = { choices, selected: choices[0] };
	if (
		!rows.length ||
		(opt.joint === "qpos" && robot.format === "mjcf") ||
		(Array.isArray(d.__derived) &&
			d.__derived.includes(opt.joint) &&
			d.pose_aa !== undefined)
	)
		return fallback;
	let python: JointOrder | undefined;
	if (configuredOrder?.length === columns && columns === joints.length) {
		const selected: JointOrder = {
			name: "Python config",
			map: joints.map((j) => configuredOrder.indexOf(j.joint)),
		};
		if (!selected.map.includes(-1)) {
			if (
				!choices.some((choice) =>
					choice.map.every((v, i) => v === selected.map[i]),
				)
			)
				choices.unshift(selected);
			python = selected;
		}
	}
	const canSearch =
		joints.length >= 2 &&
		joints.length <= 96 &&
		!joints.some((j) => j.mimic || j.eulerAxis);
	if (!canSearch && !python) return fallback;
	const count = Math.min(48, rows.length);
	const samples = Array.from(
		{ length: count },
		(_, k) =>
			rows[Math.round((k * (rows.length - 1)) / Math.max(1, count - 1))],
	);
	const ranges = Array.from({ length: columns }, (_, i) => {
		const values = samples.map((r) => r[offset + i]);
		return [Math.min(...values), Math.max(...values)];
	});
	function excess(i: number, col: number) {
		const j = joints[i];
		const scale =
			j.type === "prismatic"
				? opt.scale
				: opt.unit === "deg"
					? Math.PI / 180
					: 1;
		const eps = j.type === "prismatic" ? 0.001 : 0.01;
		const [lo, hi] = ranges[col];
		// Express excess in tolerance units so metres and radians can be compared.
		return (
			Math.max(
				0,
				(j.min ?? -Infinity) - eps - lo * scale,
				hi * scale - ((j.max ?? Infinity) + eps),
			) / eps
		);
	}
	const fits = (order: JointOrder) =>
		order.map.every((col, i) => excess(i, col) === 0);
	// Check the two declared orders before searching. Python wins ties.
	if (python) {
		if (fits(python)) return { choices, selected: python };
		if (fits(fallback.selected)) return fallback;
	}
	if (!canSearch) return fallback;
	const allowed = joints.map((_, i) =>
		ranges.map((_, col) => excess(i, col) === 0),
	);
	// A unique assignment can also be found without a known robot convention.
	const available = allowed.map(
		(row) => new Set(row.flatMap((ok, i) => (ok ? [i] : []))),
	);
	const unique = joints.map(() => -1);
	for (;;) {
		const i = available.findIndex((s) => s.size === 1);
		if (i < 0) break;
		const [col] = available[i];
		unique[i] = col;
		for (const s of available) s.delete(col);
	}
	if (
		columns === joints.length &&
		!unique.includes(-1) &&
		!choices.some((c) => c.map.every((v, i) => v === unique[i]))
	)
		choices.push({ name: "Joint limits", map: unique });
	const valid = choices.filter(fits);
	if (!valid.length && python) {
		// Even the right layout can contain outliers. Require a clear gap
		// before choosing a layout that still exceeds mechanical limits.
		const ranked = choices
			.map((choice) => ({
				choice,
				error: choice.map.reduce((sum, col, i) => sum + excess(i, col), 0),
			}))
			.sort((a, b) => a.error - b.error);
		if (ranked.length > 1 && ranked[0].error * 2 < ranked[1].error)
			return { choices, selected: ranked[0].choice };
	}
	if (valid.length === 1) return { choices, selected: valid[0] };
	if (
		valid.length > 1 &&
		d.__ampFrames &&
		offset === 7 &&
		joints.every((j) => j.type !== "prismatic")
	) {
		const errors = keyErrors(
			robot,
			samples.filter((_, i) => i % 4 === 0),
			opt,
			d,
			valid,
			columns,
		);
		if (errors) {
			const best = Math.min(...errors);
			// No tie-breaking by tiny offsets, tracking noise or unrelated metadata.
			if (
				best < 0.05 &&
				errors.filter((e) => e <= Math.max(0.05, best + 0.02)).length === 1
			)
				return { choices, selected: valid[errors.indexOf(best)] };
		}
	}
	return fallback;
}
