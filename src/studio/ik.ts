import { jointBounds, type RobotLimitConfig } from "../limits";
import { editedContacts } from "../motion/editor";
import { Vector3 } from "three";
import {
	applyMimicRow,
	jointOrigin,
	pose,
	type Robot,
	type Link,
} from "../robot";
import type { Clip } from "../motion";
import { preservePose } from "./quality";

function mimicChain(robot: Robot, joint: Link) {
	const byJoint = new Map(robot.joints.map((j) => [j.joint, j]));
	let current: Link | undefined = joint;
	let gain = 1;
	const seen = new Set<string>();
	while (current?.mimic && !seen.has(current.joint)) {
		seen.add(current.joint);
		gain *= current.mimic.multiplier;
		current = byJoint.get(current.mimic.joint);
	}
	return current && !current.mimic ? { driver: current, gain } : undefined;
}

type DriverEntry = {
	j: Link;
	min: number;
	max: number;
	coupled: { joint: Link; gain: number }[];
};

export function chainFor(robot: Robot, link: Link) {
	const chain: Link[] = [];
	const seen = new Set<number>();
	let current: Link | undefined = link;
	while (current && chain.length < 7) {
		if (current.index >= 0) {
			const resolved = current.mimic
				? mimicChain(robot, current)
				: { driver: current, gain: 1 };
			if (resolved && !seen.has(resolved.driver.index)) {
				seen.add(resolved.driver.index);
				chain.push(resolved.driver);
			}
		}
		const parent: string = current.parent;
		current = robot.links.find((l) => l.name === parent);
	}
	return chain;
}

function driverEntries(
	robot: Robot,
	link: Link,
	limits?: RobotLimitConfig,
): DriverEntry[] {
	const entries: DriverEntry[] = [];
	const byDriver = new Map<number, DriverEntry>();
	let current: Link | undefined = link;
	while (current && entries.length < 7) {
		if (current.index >= 0) {
			const resolved = current.mimic
				? mimicChain(robot, current)
				: { driver: current, gain: 1 };
			if (resolved) {
				let entry = byDriver.get(resolved.driver.index);
				if (!entry) {
					entry = {
						j: resolved.driver,
						...jointBounds(robot, resolved.driver, limits),
						coupled: [],
					};
					byDriver.set(resolved.driver.index, entry);
					entries.push(entry);
				}
				entry.coupled.push({ joint: current, gain: resolved.gain });
			}
		}
		const parent: string = current.parent;
		current = robot.links.find((l) => l.name === parent);
	}
	return entries;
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
		hasMimic = robot.joints.some((j) => j.mimic),
		mimicBounds = (j: Link) => jointBounds(robot, j, limits),
		chain = driverEntries(robot, link, limits);
	// Project the initial pose before early convergence and residual checks.
	for (const { j, min, max } of chain) {
		if (min > max) throw Error(`Incompatible limits for ${j.joint}`);
		out[j.index] = Math.max(min, Math.min(max, out[j.index]));
	}
	const origin = new Vector3(),
		axis = new Vector3(),
		u = new Vector3(),
		v = new Vector3(),
		cross = new Vector3(),
		jac = new Vector3();
	const points = local.map(() => new Vector3());
	let error = Infinity;
	for (let pass = 0; pass <= iterations; pass++) {
		if (hasMimic) applyMimicRow(robot, out, undefined, mimicBounds);
		pose(robot, out);
		let cost = 0;
		points.forEach((p, i) => {
			p.copy(local[i]).applyMatrix4(link.node.matrixWorld);
			cost += p.distanceToSquared(targets[i]);
		});
		error = Math.sqrt(cost / points.length);
		if (error < 0.0005 || pass === iterations) break;
		for (const { j, min, max, coupled } of chain) {
			const direct =
				coupled.length === 1 && coupled[0].joint === j && coupled[0].gain === 1;
			if (!direct) {
				let num = 0,
					den = 0;
				points.forEach((p, i) => {
					jac.set(0, 0, 0);
					for (const { joint: m, gain } of coupled) {
						axis.copy(m.axis).transformDirection(m.node.matrixWorld);
						if (m.type === "prismatic") jac.addScaledVector(axis, gain);
						else {
							jointOrigin(m, origin);
							u.subVectors(p, origin);
							cross.crossVectors(axis, u);
							jac.addScaledVector(cross, gain);
						}
					}
					v.subVectors(targets[i], p);
					num += jac.dot(v);
					den += jac.lengthSq();
				});
				const step = den > 1e-10 ? num / (den + 1e-6) : 0;
				const start = out[j.index];
				const amount =
					Math.min(
						max,
						Math.max(min, start + Math.max(-0.35, Math.min(0.35, step))),
					) - start;
				if (Math.abs(amount) < 1e-9) continue;
				out[j.index] += amount;
				applyMimicRow(robot, out, undefined, mimicBounds);
				pose(robot, out);
				points.forEach((p, i) => {
					p.copy(local[i]).applyMatrix4(link.node.matrixWorld);
				});
				continue;
			}
			axis.copy(j.axis).transformDirection(j.node.matrixWorld);
			jointOrigin(j, origin);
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
