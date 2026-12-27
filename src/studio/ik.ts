import { jointBounds, type RobotLimitConfig } from "../limits";
import { editedContacts } from "../motion/editor";
import { Vector3 } from "three";
import { pose, type Robot, type Link } from "../robot";
import type { Clip } from "../motion";
import { preservePose } from "./quality";

export function chainFor(robot: Robot, link: Link) {
	const chain: Link[] = [];
	let current: Link | undefined = link;
	while (current && chain.length < 7) {
		if (current.index >= 0) chain.push(current);
		const parent: string = current.parent;
		current = robot.links.find((l) => l.name === parent);
	}
	return chain;
}

// Cyclic coordinate descent. Move every constrained point analytically during
// the reverse sweep, then refresh the full hierarchy at the next iteration.
export function solve(
	robot: Robot,
	row: number[],
	link: Link,
	local: Vector3[],
	targets: Vector3[],
	iterations = 20,
	limits?: RobotLimitConfig,
) {
	const out = row.slice(),
		chain = chainFor(robot, link).map((j) => ({
			j,
			...jointBounds(robot, j, limits),
		}));
	// Project the initial pose before early convergence and residual checks.
	for (const { j, min, max } of chain) {
		if (min > max) throw Error(`Incompatible limits for ${j.joint}`);
		out[j.index] = Math.max(min, Math.min(max, out[j.index]));
	}
	const origin = new Vector3(),
		axis = new Vector3(),
		u = new Vector3(),
		v = new Vector3(),
		cross = new Vector3();
	const points = local.map(() => new Vector3());
	let error = Infinity;
	for (let pass = 0; pass <= iterations; pass++) {
		pose(robot, out);
		let cost = 0;
		points.forEach((p, i) => {
			p.copy(local[i]).applyMatrix4(link.node.matrixWorld);
			cost += p.distanceToSquared(targets[i]);
		});
		error = Math.sqrt(cost / points.length);
		if (error < 0.0005 || pass === iterations) break;
		for (const { j, min, max } of chain) {
			axis.copy(j.axis).transformDirection(j.node.matrixWorld);
			origin.setFromMatrixPosition(j.node.matrixWorld);
			const linear = j.type === "prismatic";
			let a = 0,
				b = 0;
			points.forEach((p, i) => {
				u.subVectors(p, origin);
				v.subVectors(targets[i], origin);
				if (linear) a += v.sub(u).dot(axis);
				else {
					a += cross.crossVectors(u, v).dot(axis);
					b += u.dot(v) - u.dot(axis) * v.dot(axis);
				}
			});
			const step = linear
				? a / points.length
				: Math.hypot(a, b) < 1e-12
					? 0
					: Math.atan2(a, b);
			const start = out[j.index];
			const amount =
				Math.min(
					max,
					Math.max(min, start + Math.max(-0.35, Math.min(0.35, step))),
				) - start;
			if (Math.abs(amount) < 1e-9) continue;
			out[j.index] += amount;
			for (const pt of points) {
				if (linear) pt.addScaledVector(axis, amount);
				else pt.sub(origin).applyAxisAngle(axis, amount).add(origin);
			}
		}
	}
	return { row: out, error };
}

export async function lockFoot(
	robot: Robot,
	clip: Clip,
	foot: Link,
	anchor: number,
	start: number,
	end: number,
	signal: AbortSignal,
	limits?: RobotLimitConfig,
) {
	const local = [
		new Vector3(),
		new Vector3(0.1, 0, 0),
		new Vector3(-0.1, 0, 0),
		new Vector3(0, 0.065, 0),
		new Vector3(0, -0.065, 0),
	];
	const saved = preservePose(robot);
	pose(robot, clip.rows[anchor]);
	const targets = local.map((p) =>
		p.clone().applyMatrix4(foot.node.matrixWorld),
	);
	saved();
	const rows = clip.rows.slice();
	let peak = 0;
	for (let i = start; i <= end; ) {
		signal.throwIfAborted();
		const restore = preservePose(robot),
			begin = performance.now();
		try {
			do {
				const result = solve(robot, rows[i], foot, local, targets, 30, limits);
				peak = Math.max(peak, result.error);
				rows[i++] = result.row;
			} while (i <= end && performance.now() - begin < 14);
		} finally {
			restore();
		}
		if (i <= end) await new Promise((r) => setTimeout(r, 0));
	}
	signal.throwIfAborted();
	return {
		clip: {
			...clip,
			rows,
			effort: undefined,
			velocity: undefined,
			contacts: editedContacts(clip, start, end),
		},
		peak,
	};
}
