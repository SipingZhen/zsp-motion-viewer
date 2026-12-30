import { Box3, Euler, Matrix4, Mesh, Quaternion, Vector3 } from "three";
import { ConvexHull } from "three/examples/jsm/math/ConvexHull.js";
import { DEFAULT_CONTACT_MM } from "../contactThresholds";
import { effectiveJointLimits, type RobotLimitConfig } from "../limits";
import type { Clip } from "../motion";
import { delta } from "../motion/resample";
import { type Link, pose, type Robot } from "../robot";
import type { Item } from "../view";
import { readRotation } from "./rotation";
import type { Patch } from "./surface";

export const thresholds = {
	contactSource: "auto" as "auto" | "geometry" | "recorded",
	angle: 40,
	distance: 0.15,
	ground: DEFAULT_CONTACT_MM / 1000,
	height: DEFAULT_CONTACT_MM / 1000,
	speed: 0.1,
	slipDistance: 0.02,
	slipTime: 0.1,
	rapidSlipDistance: 0.05,
};
export type Thresholds = typeof thresholds;
export type Kind = "limit" | "velocity" | "jump" | "ground" | "slide" | "self";
export type Finding = {
	kind: Kind;
	name: string;
	frame: number;
	end: number;
	peak: number;
	unit: string;
	slip?: { seconds: number; drift: number; rapidPeak?: number };
};
export type Foot = {
	name: string;
	contact: Uint8Array;
	z: Float32Array;
	speed: Float32Array;
	slipSpeed: Float32Array;
	distance: number;
	stance: number;
	slipSeconds: number;
	recorded: boolean;
	uncertain: number;
	onSurface: number;
	fromFile: Uint8Array;
};
export type Report = {
	events: Finding[];
	feet: Foot[];
	total: number;
	self: { frames: number; pairs: number; mode: "mesh" | "skin" | "none" };
};

export { delta };
export const duration = (clip: Clip) =>
	clip.times[clip.times.length - 1] + 1 / clip.fps;
// Combine each toe with its own ancestor only. Left/right alone is not
// sufficient to identify a foot on a quadruped or a multi-contact rig.
function footGroups(robot: Robot) {
	const links = new Map(robot.links.map((l) => [l.name, l]));
	const candidates = robot.links.filter((l) =>
		/(ankle_roll_link|foot(_link)?|sole(_link)?|toe_?base|toe(_link)?)$/i.test(
			l.name,
		),
	);
	const groups = new Map<Link, Link[]>();
	for (const l of candidates) {
		let target = l;
		if (/toe/i.test(l.name)) {
			let parent = links.get(l.parent);
			while (parent && parent.depth < l.depth) {
				if (candidates.includes(parent) && !/toe/i.test(parent.name)) {
					target = parent;
					break;
				}
				const next = links.get(parent.parent);
				if (next && next.depth >= parent.depth) break;
				parent = next;
			}
		}
		if (candidates.some((f) => f.parent === l.name && !/toe/i.test(f.name)))
			continue;
		const parts = groups.get(target) ?? [];
		parts.push(l);
		groups.set(target, parts);
	}
	return groups;
}
export function feetOf(robot: Robot) {
	return [...footGroups(robot).keys()];
}
function sideOf(name: string) {
	const key = name.toLowerCase().replace(/[\s_.-]/g, "");
	const match = key.match(
		/^(left|right|l|r)(?:foot|ankle(?:roll|pitch)?|sole|toe(?:base)?)(?:link)?$/,
	);
	return match ? match[1][0] : "";
}
export function preservePose(robot: Robot) {
	const saved = [robot.root, ...robot.joints.map((j) => j.node)].map(
		(node) => ({ node, p: node.position.clone(), q: node.quaternion.clone() }),
	);
	return () => {
		for (const { node, p, q } of saved) {
			node.position.copy(p);
			node.quaternion.copy(q);
		}
		robot.root.updateMatrixWorld(true);
	};
}

// The lowest point of a rigid mesh always lies on its convex hull.
const supports = new WeakMap<Link, { points: Vector3[]; box: Box3 }>();
function support(link: Link) {
	const cached = supports.get(link);
	if (cached) return cached;
	const inverse = link.node.matrixWorld.clone().invert();
	let points: Vector3[] = [];
	const collect = (group: Link["visual"]) => {
		group.traverse((o) => {
			if (!(o instanceof Mesh) || o.type === "SkinnedMesh") return;
			const attr = o.geometry.attributes.position;
			if (!attr) return;
			const transform = new Matrix4().multiplyMatrices(inverse, o.matrixWorld);
			for (let i = 0; i < attr.count; i++)
				points.push(
					new Vector3().fromBufferAttribute(attr, i).applyMatrix4(transform),
				);
		});
	};
	collect(link.visual);
	if (!points.length) collect(link.collision);
	const box = new Box3().setFromPoints(points);
	if (
		points.length > 256 &&
		box
			.getSize(new Vector3())
			.toArray()
			.every((n) => n > 1e-6)
	) {
		try {
			const hull = new ConvexHull().setFromPoints(points);
			const vertices = new Set<Vector3>();
			for (const face of hull.faces)
				for (let i = 0; i < 3; i++) vertices.add(face.getEdge(i).head().point);
			if (vertices.size >= 4) points = [...vertices];
		} catch {
			/* Keep the original vertices for degenerate surfaces. */
		}
	}
	const result = { points, box };
	supports.set(link, result);
	return result;
}
function bottom(link: Link, foot: boolean) {
	const m = link.node.matrixWorld.elements;
	const { box, points } = support(link);
	if (!points.length) return foot ? m[14] : Infinity;
	const { min, max } = box;
	if (
		!foot &&
		m[14] +
			m[2] * (m[2] < 0 ? max.x : min.x) +
			m[6] * (m[6] < 0 ? max.y : min.y) +
			m[10] * (m[10] < 0 ? max.z : min.z) >=
			0
	)
		return Infinity;
	let z = Infinity;
	for (const v of points)
		z = Math.min(z, m[2] * v.x + m[6] * v.y + m[10] * v.z + m[14]);
	return z;
}

// Estimate a common contact patch in link-local coordinates. Projecting the
// same point twice avoids counting a change from heel to toe as translation.
function soleMotion(
	link: Link,
	previous: Matrix4,
	previousZ: number,
	z: number,
	out: Vector3,
) {
	const a = previous.elements,
		b = link.node.matrixWorld.elements;
	const { points } = support(link);
	out.set(0, 0, 0);
	let count = 0,
		best = Infinity;
	let nearest: Vector3 | undefined;
	for (const v of points) {
		const gap = Math.max(
			a[2] * v.x + a[6] * v.y + a[10] * v.z + a[14] - previousZ,
			b[2] * v.x + b[6] * v.y + b[10] * v.z + b[14] - z,
		);
		if (gap <= 0.002) {
			out.add(v);
			count++;
		}
		if (gap < best) {
			best = gap;
			nearest = v;
		}
	}
	if (count) out.divideScalar(count);
	else if (nearest) out.copy(nearest);
	// With no rigid visual geometry, the local origin is the only estimate.
	const { x, y, z: h } = out;
	out.set(
		(b[0] - a[0]) * x + (b[4] - a[4]) * y + (b[8] - a[8]) * h + b[12] - a[12],
		(b[1] - a[1]) * x + (b[5] - a[5]) * y + (b[9] - a[9]) * h + b[13] - a[13],
		0,
	);
}

type Slip = {
	frame: number;
	end: number;
	seconds: number;
	drift: number;
	excursion: number;
	peak: number;
};

function slipDetector(
	parts: Link[],
	track: Foot,
	times: number[],
	opt: Thresholds,
	report: (slip: Slip, rapid: boolean) => void,
) {
	const previous = parts.map(() => new Matrix4()),
		step = new Vector3(),
		drift = new Vector3();
	let previousZ = 0,
		start = -1,
		first = -1,
		excursion = 0,
		peak = 0;
	const rapidThreshold = Math.max(opt.slipDistance, opt.rapidSlipDistance);
	const runs: Slip[] = [];
	function finishRun(end: number) {
		if (first < 0) return;
		const seconds = times[end] - times[first - 1],
			distance = drift.length();
		if (excursion + 1e-9 >= opt.slipDistance) {
			runs.push({
				frame: first,
				end,
				seconds,
				drift: distance,
				excursion,
				peak,
			});
		}
		first = -1;
	}
	function finishStance(end: number) {
		finishRun(end);
		// Reject brief movement relative to the stance. Cap the relative gate
		// so that a sustained slide isn't hidden by a long stationary interval.
		const required = Math.max(
			opt.slipTime,
			Math.min(0.25, 0.2 * (times[end] - times[start])),
		);
		for (const run of runs) {
			const sustained =
				run.seconds + 1e-9 >= required && run.drift + 1e-9 >= opt.slipDistance;
			if (!sustained && run.excursion + 1e-9 < rapidThreshold) continue;
			track.slipSeconds += run.seconds;
			report(run, !sustained);
		}
		runs.length = 0;
		start = -1;
	}
	let lastPatch: Patch | undefined;
	return (
		i: number,
		z: number,
		contact: boolean,
		supportIndex: number,
		patch?: Patch,
	) => {
		const prior = lastPatch;
		lastPatch = patch;
		if (
			start >= 0 &&
			(patch?.body !== prior?.body ||
				(patch &&
					prior &&
					Math.abs(patch.point.z - prior.point.z) > 0.06 &&
					patch.body.index < 0))
		)
			finishStance(i - 1);

		if (!contact) {
			if (start >= 0) finishStance(i - 1);
			return;
		}
		if (start < 0) start = i;
		else {
			if (patch && prior) {
				// Compare the same sole point with its previous location carried by the platform.
				const carried = patch.point
					.clone()
					.applyMatrix4(parts[supportIndex].node.matrixWorld.clone().invert())
					.applyMatrix4(previous[supportIndex])
					.applyMatrix4(prior.world.clone().invert())
					.applyMatrix4(patch.world);
				step.subVectors(patch.point, carried).projectOnPlane(patch.normal);
			} else
				soleMotion(
					parts[supportIndex],
					previous[supportIndex],
					previousZ,
					z,
					step,
				);
			const speed = step.length() / (times[i] - times[i - 1]);
			track.slipSpeed[i] = speed;
			if (speed > opt.speed + 1e-9) {
				if (first < 0) {
					first = i;
					peak = 0;
					excursion = 0;
					drift.set(0, 0, 0);
				}
				peak = Math.max(peak, speed);
				drift.add(step);
				// Count a large displacement even if the foot immediately slides back.
				// Summing step lengths would also accumulate small oscillations.
				excursion = Math.max(excursion, drift.length());
			} else finishRun(i - 1);
		}
		for (let k = 0; k < parts.length; k++)
			previous[k].copy(parts[k].node.matrixWorld);
		previousZ = z;
		if (i === times.length - 1) finishStance(i);
	};
}

export const displayLimit = 10000;
export async function scan(
	clip: Clip,
	robot: Robot,
	config: RobotLimitConfig | undefined,
	opt: Thresholds,
	signal: AbortSignal,
	progress?: (fraction: number) => void,
	objects: Item[] = [],
	eventLimit = displayLimit,
): Promise<Report> {
	signal.throwIfAborted();
	const self: Report["self"] = { frames: 0, pairs: 0, mode: "none" };
	const n = clip.rows.length;
	const limits = robot.joints.map((j) =>
		effectiveJointLimits(robot, j.joint, config),
	);
	const [{ surfaces }, { selfChecker }] = await Promise.all([
		import("./surface"),
		import("../contact"),
	]);
	signal.throwIfAborted();
	const ground = surfaces(objects);
	const groups = footGroups(robot);
	const feet = [...groups.keys()];
	const segments = new Set([...groups.values()].flat());
	const other = robot.links.filter(
		(l) => !segments.has(l) && l.visual.children.length,
	);
	const contacts = clip.contacts;
	const events: Finding[] = [];
	let total = 0;
	function record(event: Finding) {
		total++;
		if (events.length < eventLimit) events.push(event);
	}
	const footInfo = feet.map((link) => {
		const parts = groups.get(link) ?? [link];
		const side = sideOf(link.name);
		const columns =
			contacts?.names.flatMap((name, k) =>
				parts.some((part) => part.name === name) ||
				(feet.length === 2 && side && side === sideOf(name))
					? [k]
					: [],
			) ?? [];
		const track: Foot = {
			name: link.name,
			contact: new Uint8Array(n),
			speed: new Float32Array(n),
			slipSpeed: new Float32Array(n),
			z: new Float32Array(n),
			distance: 0,
			stance: 0,
			slipSeconds: 0,
			recorded: false,
			uncertain: 0,
			onSurface: 0,
			fromFile: new Uint8Array(n),
		};
		const checkSlip = slipDetector(
			parts,
			track,
			clip.times,
			opt,
			({ frame, end, seconds, drift, excursion, peak }, rapid) => {
				record({
					kind: "slide",
					name: link.name,
					frame,
					end,
					peak,
					unit: "m/s",
					slip: { seconds, drift, rapidPeak: rapid ? excursion : undefined },
				});
			},
		);
		return { link, track, columns, parts, last: new Vector3(), checkSlip };
	});
	const recent = new Map<string, Finding>();
	function flag(
		kind: Kind,
		name: string,
		frame: number,
		value: number,
		unit: string,
	) {
		const key = `${kind}:${name}`;
		const last = recent.get(key);
		if (last && last.end >= frame - 1) {
			last.end = frame;
			last.peak = Math.max(last.peak, value);
			return;
		}
		if (kind === "self" && !last) self.pairs++;
		const ev = { kind, name, frame, end: frame, peak: value, unit };
		recent.set(key, ev);
		record(ev);
	}
	const pt = new Vector3();
	const fromQ = new Quaternion(),
		toQ = new Quaternion(),
		euler = new Euler();
	let i = 0;
	let lastCollision = -1;
	function onCollision(pair: string) {
		if (lastCollision !== i) {
			self.frames++;
			lastCollision = i;
		}
		flag("self", pair, i, 0, "");
	}
	while (i < n) {
		signal.throwIfAborted();
		const restore = preservePose(robot),
			start = performance.now();
		try {
			do {
				const row = clip.rows[i],
					prev = clip.rows[i - 1];
				const dt = i ? clip.times[i] - clip.times[i - 1] : 0;
				if (prev) {
					const shift = Math.hypot(
						row[0] - prev[0],
						row[1] - prev[1],
						row[2] - prev[2],
					);
					if (shift > opt.distance) flag("jump", "Root XYZ", i, shift, "m");
					const angle =
						(2 *
							Math.acos(
								Math.min(
									1,
									Math.abs(
										row[3] * prev[3] +
											row[4] * prev[4] +
											row[5] * prev[5] +
											row[6] * prev[6],
									),
								),
							) *
							180) /
						Math.PI;
					if (angle > opt.angle) flag("jump", "Root", i, angle, "°");
				}
				robot.joints.forEach((j, k) => {
					const lim = limits[k],
						v = row[j.index],
						linear = j.type === "prismatic",
						s = linear ? 1 : 180 / Math.PI,
						unit = linear ? "m" : "°";
					const over = Math.max(
						v - (lim.max ?? Infinity),
						(lim.min ?? -Infinity) - v,
					);
					if (over > 1e-6) flag("limit", j.joint, i, over * s, unit);
					if (!prev) return;
					const d = delta(
						prev[j.index],
						v,
						!!j.eulerAxis || j.type === "continuous",
					);
					// One physical rotation per generated ZYX triplet. Near gimbal
					// lock large changes of X and Z can almost completely cancel.
					if (j.eulerAxis === "z") {
						const angle =
							(readRotation(prev, j.index, fromQ, euler).angleTo(
								readRotation(row, j.index, toQ, euler),
							) *
								180) /
							Math.PI;
						if (angle > opt.angle)
							flag("jump", robot.joints[k + 2].name, i, angle, "°");
					} else if (
						!j.eulerAxis &&
						Math.abs(d) * s > (linear ? opt.distance : opt.angle)
					)
						flag("jump", j.joint, i, Math.abs(d) * s, unit);
					const speed = d / dt;
					if (
						speed > (lim.velMax ?? Infinity) + 1e-6 ||
						speed < (lim.velMin ?? -Infinity) - 1e-6
					)
						flag("velocity", j.joint, i, Math.abs(speed) * s, `${unit}/s`);
				});
				pose(robot, row);
				ground.update(row);
				const checker = selfChecker(robot, row);
				self.mode = checker.mode;
				checker.check(row, onCollision);
				for (const l of other) {
					const z = bottom(l, false);
					if (z < -opt.ground) flag("ground", l.name, i, -z, "m");
				}
				for (const {
					link,
					track,
					columns,
					parts,
					last,
					checkSlip,
				} of footInfo) {
					let patch: Patch | undefined;
					let z = Infinity,
						supportIndex = 0;
					for (let k = 0; k < parts.length; k++) {
						const h = bottom(parts[k], true);
						const candidate = ground.probe(
							support(parts[k]).points,
							parts[k].node.matrixWorld,
							h,
							opt.height,
						);
						if (
							candidate &&
							(!patch || Math.abs(candidate.gap) < Math.abs(patch.gap))
						) {
							patch = candidate;
							supportIndex = k;
						}
						if (h < z) {
							z = h;
							if (!patch) supportIndex = k;
						}
					}
					const gap = patch?.gap ?? z;
					if (gap < -opt.ground) flag("ground", link.name, i, -gap, "m");
					pt.setFromMatrixPosition(link.node.matrixWorld);
					const distance = Math.hypot(pt.x - last.x, pt.y - last.y);
					last.copy(pt);
					track.z[i] = z;
					track.speed[i] = dt ? distance / dt : 0;
					const useFile =
						!!contacts &&
						columns.length > 0 &&
						opt.contactSource !== "geometry" &&
						(opt.contactSource === "recorded" || !contacts.edited?.[i]);
					const contact = useFile
						? columns.some((k) => contacts.values[i][k] >= 0.5)
						: gap <= opt.height;
					if (useFile) {
						track.recorded = true;
						track.fromFile[i] = 1;
					}
					if (contact && patch) track.onSurface++;
					const unknown =
						contact &&
						(gap > opt.height ||
							gap < -Math.max(0.04, opt.ground) ||
							!support(parts[supportIndex]).points.length);
					if (unknown) track.uncertain++;
					checkSlip(i, z, contact, supportIndex, patch);
					if (contact) {
						track.contact[i] = 1;
						track.stance +=
							(clip.times[i + 1] ?? duration(clip)) - clip.times[i];
						if (i && track.contact[i - 1]) track.distance += distance;
					}
				}
				i++;
			} while (i < n && performance.now() - start < 14);
		} finally {
			restore();
		}
		progress?.(i / n);
		if (i < n) await new Promise((r) => setTimeout(r, 0));
	}
	events.sort((a, b) => a.frame - b.frame);
	return { events, feet: footInfo.map((f) => f.track), total, self };
}
