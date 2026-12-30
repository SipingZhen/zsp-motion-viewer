import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";
import * as T from "three";
import { expect, it } from "vitest";
import { detectContacts } from "../contact";
import { type Clip, still, validateClip } from "../motion";
import { edit } from "../motion/editor";
import { take } from "../motion/library";
import { prepare } from "../motion/settings";
import { type Link, pose, type Robot } from "../robot";
import { heightfieldFromGrid } from "../terrain";
import { links, object, primitive } from "../view";
import { errors, join, mirror, referenceRow, trim } from "./clips";
import { lockFoot, solve } from "./ik";
import { pack, unpack } from "./project";
import { scan, thresholds } from "./quality";

function rig(type = "revolute", pair = false): Robot {
	const root = new T.Group();
	const links = (pair ? ["left", "right"] : ["left"]).map((side, i): Link => {
		const node = new T.Group(),
			visual = new T.Group(),
			axis =
				type === "prismatic" ? new T.Vector3(1, 0, 0) : new T.Vector3(0, 0, 1);
		root.add(node);
		visual.add(new T.Mesh(new T.BoxGeometry(0.1, 0.1, 0.1)));
		const collision = visual.clone();
		collision.visible = false;
		node.add(visual, collision);
		return {
			name: `${side}_foot`,
			joint: `${side}_joint`,
			node,
			visual,
			axis,
			type,
			index: 7 + i,
			min: -2,
			max: 2,
			velocityLimit: 1,
			parent: "",
			depth: 0,
			collision,
			frame: new T.AxesHelper(),
			arrow: new T.ArrowHelper(),
		};
	});
	return {
		name: "test",
		root,
		links,
		joints: links,
		rest: [0, 0, 0.05, 0, 0, 0, 1, ...links.map(() => 0)],
		files: new Map(),
		path: "",
		warnings: [],
		inertials: [],
	};
}
function motion(r: Robot, times = [0, 0.1, 0.25]): Clip {
	return {
		...still(r),
		fps: 10,
		times,
		rows: times.map((t) => [t, ...r.rest.slice(1)]),
	};
}
const signal = () => new AbortController().signal;

it("applies the live contact threshold to both ground and objects independently of proximity", () => {
	const r = rig();
	const box = object("Box", new T.Mesh(new T.BoxGeometry(0.1, 0.1, 0.1)));
	const items = [...links(r), box];
	const check = (gap: number, margin?: number) => {
		const row = r.rest.slice();
		row[2] = 0.05 + gap;
		box.body.position.set(0.1 + gap, 0, row[2]);
		pose(r, row);
		return detectContacts(r, items, row, 0.02, true, margin);
	};
	expect(check(0.005)).toMatchObject({ ground: 1, object: 1 });
	expect(check(0.006)).toMatchObject({ ground: 0, object: 0 });
	expect(check(0.006, 0.007)).toMatchObject({ ground: 1, object: 1 });
	expect(check(0.001, 0)).toMatchObject({ ground: 0, object: 0 });
});

it("flags ground penetration beyond the default 5 mm allowance", async () => {
	const r = rig();
	const c = motion(r, [0, 1]);
	c.rows[0][2] = 0.046;
	c.rows[1][2] = 0.044;
	const { events } = await scan(c, r, undefined, thresholds, signal());
	expect(events.filter((e) => e.kind === "ground")).toMatchObject([
		{ frame: 1 },
	]);
});

it("estimates contact up to 5 mm and flags slip strictly above 0.10 m/s during stance", async () => {
	const r = rig();
	const c = motion(r, [0, 1, 2, 3]);
	// The test foot extends 5 cm below its origin.
	for (const row of c.rows) row[2] = 0.055;
	c.rows[1][0] = 0.1;
	c.rows[2][0] = 0.21;
	c.rows[3][2] = 0.056;
	const { feet, events } = await scan(c, r, undefined, thresholds, signal());
	expect([...feet[0].contact]).toEqual([1, 1, 1, 0]);
	expect(events.filter((e) => e.kind === "slide")).toMatchObject([
		{ frame: 2, end: 2 },
	]);
});

it("ignores short spikes, small drifts and rapid back-and-forth jitter", async () => {
	const r = rig();
	const cases = [
		[0, 0.02, 0.04],
		[0, 0.004, 0.008, 0.012, 0.016, 0.019],
		Array.from({ length: 31 }, (_, i) => (i % 2 ? 0.006 : 0)),
	];
	for (const x of cases) {
		const c = motion(
			r,
			x.map((_, i) => i * 0.02),
		);
		c.rows.forEach((row, i) => {
			row[0] = x[i];
		});
		const { feet, events } = await scan(c, r, undefined, thresholds, signal());
		expect(feet[0].distance).toBeGreaterThan(0.018);
		expect(feet[0].slipSeconds).toBe(0);
		expect(events.filter((e) => e.kind === "slide")).toHaveLength(0);
	}
});

it("uses elapsed time for sustained drift, the fraction of each stance, and the long-stance cap", async () => {
	const r = rig();
	for (const [moving, stance, expected] of [
		[0.1, 0.5, true],
		[0.1, 1, false],
		[0.2, 1, true],
		[0.25, 8, true],
	] as const) {
		const c = motion(r, [0, 0.01, 0.07, moving, stance]);
		for (const [i, row] of c.rows.entries())
			row[0] = 0.2 * Math.min(c.times[i], moving);
		const { feet, events } = await scan(c, r, undefined, thresholds, signal());
		const slips = events.filter((e) => e.kind === "slide");
		expect(slips.length).toBe(expected ? 1 : 0);
		expect(feet[0].slipSeconds).toBeCloseTo(expected ? moving : 0);
		if (expected) {
			expect(slips[0]).toMatchObject({ frame: 1, end: 3 });
			expect(slips[0].slip?.drift).toBeCloseTo(0.2 * moving);
		}
	}
});

it("reports large rapid slips even within long stances without counting ordinary slips twice", async () => {
	const r = rig();
	for (const [duration, distance, expected] of [
		[0.02, 0.049, false],
		[0.02, 0.05, true],
		[0.15, 0.06, true],
		[0.3, 0.06, true],
		[0.6, 0.06, false],
	] as const) {
		const c = motion(r, [0, duration, 2]);
		c.rows[1][0] = c.rows[2][0] = distance;
		const result = await scan(c, r, undefined, thresholds, signal());
		const events = result.events.filter((e) => e.kind === "slide");
		expect(events).toHaveLength(expected ? 1 : 0);
		expect(result.feet[0].slipSeconds).toBeCloseTo(expected ? duration : 0);
		if (expected && duration < 0.25)
			expect(events[0].slip?.rapidPeak).toBeCloseTo(distance);
		else expect(events[0]?.slip?.rapidPeak).toBeUndefined();
	}
});

it("detects a short multi-frame slide that reverses and honors the rapid threshold", async () => {
	const r = rig(),
		c = motion(r, [0, 0.015, 0.032, 0.05]);
	c.rows[1][0] = 0.03;
	c.rows[2][0] = 0.06;
	c.rows[3][0] = 0;
	const report = await scan(c, r, undefined, thresholds, signal());
	const slide = report.events.find((e) => e.kind === "slide");
	expect(slide?.slip?.rapidPeak).toBeCloseTo(0.06);
	expect(slide?.slip?.drift).toBeCloseTo(0);
	const raised = await scan(
		c,
		r,
		undefined,
		{ ...thresholds, rapidSlipDistance: 0.07 },
		signal(),
	);
	expect(raised.feet[0].slipSeconds).toBe(0);
});

it("separates partial movements across toe-off, respects labels, and flushes the last stance", async () => {
	const r = rig();
	const c = motion(r, [0, 0.06, 0.08, 0.1, 0.16, 0.2, 0.3, 0.42]);
	// Two short 3 cm slips separated by a swing cannot combine into a 6 cm slip.
	for (const row of c.rows) row[0] *= 0.5;
	c.contacts = {
		names: ["left_foot"],
		values: [[1], [1], [0], [1], [1], [0], [1], [1]],
	};
	const { feet, events } = await scan(c, r, undefined, thresholds, signal());
	expect(events.filter((e) => e.kind === "slide")).toMatchObject([
		{ frame: 7, end: 7 },
	]);
	expect(feet[0].slipSeconds).toBeCloseTo(0.12);
});

it("keeps a planted toe stationary when the ankle rotates, yet detects translation during roll", async () => {
	const r = rig();
	const c = motion(
		r,
		Array.from({ length: 13 }, (_, i) => i / 60),
	);
	const toe = new T.Vector3(0.05, 0, -0.05);
	for (const [i, row] of c.rows.entries()) {
		const rot = new T.Quaternion().setFromAxisAngle(
			new T.Vector3(0, 1, 0),
			i * 0.05,
		);
		const root = new T.Vector3(0.05, 0, 0).sub(
			toe.clone().applyQuaternion(rot),
		);
		root.toArray(row);
		rot.toArray(row, 3);
	}
	const planted = await scan(c, r, undefined, thresholds, signal());
	expect(planted.feet[0].distance).toBeGreaterThan(0.02);
	expect(planted.feet[0].slipSeconds).toBe(0);
	for (const [i, row] of c.rows.entries()) row[0] += 0.003 * i;
	const sliding = await scan(c, r, undefined, thresholds, signal());
	expect(sliding.feet[0].slipSeconds).toBeCloseTo(0.2);
	expect(
		sliding.events.find((e) => e.kind === "slide")?.slip?.drift,
	).toBeCloseTo(0.036, 5);
});

it("checks geometry, velocity and limits, groups events and restores the displayed pose", async () => {
	const r = rig(),
		c = motion(r);
	c.rows[1][7] = c.rows[2][7] = 2.3;
	c.rows[1][2] = 0;
	pose(r, [7, ...r.rest.slice(1)]);
	const { events, feet } = await scan(c, r, undefined, thresholds, signal());
	expect(r.root.position.x).toBe(7);
	expect(r.links[0].node.quaternion.w).toBe(1);
	expect(new Set(events.map((e) => e.kind))).toEqual(
		new Set(["limit", "jump", "ground", "slide", "velocity"]),
	);
	expect(events.find((e) => e.kind === "limit")).toMatchObject({
		frame: 1,
		end: 2,
	});
	expect(feet[0].distance).toBeCloseTo(0.25);
	expect(feet[0].stance).toBeCloseTo(0.35);
	c.contacts = { names: ["left_foot"], values: [[1], [0], [1]] };
	const result = await scan(c, r, undefined, thresholds, signal());
	expect(result.feet[0].recorded).toBe(true);
	expect(result.feet[0].distance).toBe(0);
	expect(result.feet[0].stance).toBeCloseTo(0.2);
	const stop = new AbortController();
	stop.abort();
	await expect(
		scan(c, r, undefined, thresholds, stop.signal),
	).rejects.toThrow();
});
it("compares in seconds with offsets, ignores missing samples and wraps continuous angles", () => {
	const r = rig("continuous"),
		a = motion(r),
		b = motion(r, [0, 0.2]);
	for (const row of a.rows) row[7] = (-179 * Math.PI) / 180;
	for (const row of b.rows) {
		row[7] = (179 * Math.PI) / 180;
		row[0] += 2;
	}
	expect(errors(a, b, r, "left_joint", 0, false).rmse).toBeCloseTo(2);
	expect(errors(a, b, r, "", 0.1, false).count).toBe(2);
	expect(referenceRow(a, b, r, 1, 0, true)?.[0]).toBeCloseTo(0.1);
	expect(referenceRow(a, b, r, 0, -0.1, true)).toBeUndefined();
});
it("trims inclusive frames, retains sampled data and interpolates the bridge on the short arc", () => {
	const r = rig("continuous"),
		a = motion(r),
		b = motion(r);
	a.velocity = [[1], [2], [3]];
	a.rows[2][7] = Math.PI - 0.1;
	b.rows[0][7] = -Math.PI + 0.1;
	b.rows[0].splice(3, 4, 0, 0, 1, 0);
	const cut = trim(a, 1, 2);
	expect(cut.times).toEqual([0, 0.15]);
	expect(cut.velocity).toEqual([[2], [3]]);
	const joined = join(cut, b, r, 1, true);
	validateClip(joined, r);
	expect(joined.rows).toHaveLength(6);
	expect(joined.velocity).toBeUndefined();
	expect(joined.rows[2][7]).toBeCloseTo(Math.PI);
	expect(joined.rows[2][5]).toBeCloseTo(Math.SQRT1_2);
	expect(joined.rows[3][0]).toBe(0.25);
	expect(b.rows[0][0]).toBe(0);
	expect(a.rows).toHaveLength(3);
});
it("mirrors the root, paired joint axes and contact labels reversibly", () => {
	const r = rig("revolute", true),
		c = motion(r, [0]);
	c.rows[0][1] = 1;
	c.rows[0][7] = 0.2;
	c.rows[0][8] = 0.7;
	c.contacts = { names: ["left_foot", "right_foot"], values: [[1, 0]] };
	const m = mirror(c, r);
	expect(m.rows[0][1]).toBe(-1);
	expect(m.rows[0].slice(7)).toEqual([-0.7, -0.2]);
	expect(m.contacts?.values).toEqual([[0, 1]]);
	expect(mirror(m, r).rows).toEqual(c.rows);
});
it("solves a picked point within limits and locks a sliding foot only in the chosen range", async () => {
	const r = rig(),
		point = [new T.Vector3(1, 0, 0)],
		goal = [new T.Vector3(0, 1, 0)];
	expect(solve(r, r.rest, r.links[0], point, goal).row[7]).toBeCloseTo(
		Math.PI / 2,
	);
	r.links[0].max = 0.5;
	expect(solve(r, r.rest, r.links[0], point, goal).row[7]).toBe(0.5);
	const s = rig("prismatic"),
		c = motion(s);
	const locked = await lockFoot(s, c, s.links[0], 1, 1, 2, signal());
	expect(locked.peak).toBeLessThan(0.0005);
	expect(locked.clip.rows[0]).toBe(c.rows[0]);
	expect(locked.clip.rows[2][7]).toBeCloseTo(-0.15);
	expect(c.rows[2][7]).toBe(0);
});

it("reflects X-lateral skeletons without swapping the rotation signs twice", () => {
	const r = rig("revolute", true);
	for (const [i, j] of r.joints.entries()) {
		j.node.position.x = i ? 1 : -1;
		j.axis.set(1, 0, 0);
	}
	const clip = motion(r, [0]);
	clip.rows[0][7] = 0.35;
	const flipped = mirror(clip, r);
	expect(flipped.rows[0][8]).toBe(0.35);
	pose(r, flipped.rows[0]);
	expect(r.joints[1].node.getWorldPosition(new T.Vector3()).x).toBeCloseTo(-1);
	for (const [i, v] of mirror(flipped, r).rows[0].entries())
		expect(v).toBeCloseTo(clip.rows[0][i]);
});
it("ignores visual-only links in contact, proximity and self-collision checks", async () => {
	const r = rig("prismatic", true);
	const items = links(r);
	r.links[0].collision.clear();
	pose(r, r.rest);
	const contacts = detectContacts(r, items, r.rest);
	expect(contacts.self).toBe(0);
	expect(contacts.byItem.has(items[0])).toBe(false);
	expect(contacts.byItem.get(items[1])).toBe("ground");
	const row = r.rest.slice();
	row[8] = 0.11;
	pose(r, row);
	expect(detectContacts(r, items, row).near).toBe(0);
	const report = await scan(motion(r), r, undefined, thresholds, signal());
	expect(report.self).toEqual({ mode: "none", frames: 0, pairs: 0 });
});

it("merges consecutive mesh collisions, separates re-entry and preserves the displayed pose and index", async () => {
	const r = rig("prismatic", true),
		c = motion(r, [0, 0.1, 0.2, 0.3, 0.4]);
	const mesh = r.links[0].collision.children[0] as T.Mesh;
	const before = mesh.geometry.index?.array.slice();
	[0.102, 0.09, 0.07, 0.12, 0.08].forEach((v, i) => {
		c.rows[i][8] = v;
	});
	pose(r, [3, ...r.rest.slice(1)]);
	const report = await scan(c, r, undefined, thresholds, signal());
	expect(report.self).toEqual({ mode: "mesh", frames: 3, pairs: 1 });
	expect(report.events.filter((e) => e.kind === "self")).toMatchObject([
		{ name: "left_foot ↔ right_foot", frame: 1, end: 2 },
		{ frame: 4, end: 4 },
	]);
	expect(r.root.position.x).toBe(3);
	expect(mesh.geometry.index?.array).toEqual(before);
});
it("counts frames once even when several independent parts collide", async () => {
	const r = rig("prismatic", true);
	const third = rig().links[0];
	third.index = -1;
	third.name = "third";
	r.root.add(third.node);
	r.links = [...r.links, third];
	const result = await scan(
		motion(r, [0, 0.1]),
		r,
		undefined,
		thresholds,
		signal(),
	);
	expect(result.self).toEqual({ mode: "mesh", frames: 2, pairs: 3 });
	expect(result.events.filter((e) => e.kind === "self")).toHaveLength(3);
});
it("uses collision geometry even when hidden and rejects overlapping bounds for separated spheres", async () => {
	const r = rig("prismatic", true),
		c = motion(r, [0, 0.1]);
	for (const l of r.links) {
		l.collision.clear();
		l.collision.add(new T.Mesh(new T.SphereGeometry(0.02)));
	}
	r.links[1].collision.position.y = 0.035;
	c.rows[0][8] = 0.035;
	const result = await scan(c, r, undefined, thresholds, signal());
	expect(result.events.filter((e) => e.kind === "self")).toMatchObject([
		{ frame: 1, end: 1 },
	]);
});
it("detects full containment and skips directly connected links", async () => {
	const r = rig("prismatic", true);
	r.links[1].collision.scale.setScalar(0.3);
	const report = await scan(motion(r, [0]), r, undefined, thresholds, signal());
	expect(report.self.frames).toBe(1);
	const parent = rig("prismatic", true);
	parent.links[1].parent = parent.links[0].name;
	const adjacent = await scan(
		motion(parent),
		parent,
		undefined,
		thresholds,
		signal(),
	);
	expect(adjacent.self).toEqual({ mode: "none", frames: 0, pairs: 0 });
});

it("checks BVH proxies and reports skinned human checks as approximate", async () => {
	const { parseBvh, buildBvhDemoText } = await import("../motion/bvh");
	const { buildSmplHuman } = await import("../human");
	const { robot } = parseBvh("skeleton.bvh", buildBvhDemoText());
	const c = still(robot);
	const crossed = robot.rest.slice();
	for (const j of robot.joints) {
		if (j.joint === "LeftArm_z") crossed[j.index] = -1.65;
		if (j.joint === "LeftForeArm_z") crossed[j.index] = -0.8;
	}
	c.rows.push(crossed);
	c.times.push(1);
	const report = await scan(c, robot, undefined, thresholds, signal());
	expect(report.self.frames).toBe(1);
	expect(report.events.find((e) => e.kind === "self")?.frame).toBe(1);
	const skin = buildSmplHuman();
	const result = await scan(still(skin), skin, undefined, thresholds, signal());
	expect(result.self).toMatchObject({ mode: "skin", frames: 0 });
});

it("separates proximity from collisions and preserves object contact over proximity", () => {
	const r = rig("prismatic", true);
	const items = links(r);
	const row = r.rest.slice();
	const at = (x: number) => {
		row[8] = x;
		pose(r, row);
		return detectContacts(r, items, row);
	};
	expect(at(0.121)).toMatchObject({ near: 0, self: 0 });
	const close = at(0.12);
	expect(close).toMatchObject({ near: 1, self: 0 });
	expect(close.byItem.get(items[0])).toBe("near");
	expect(detectContacts(r, items, row, 0.019).near).toBe(0);
	expect(detectContacts(r, items, row, 0.021).near).toBe(1);
	const box = object("Box", primitive());
	box.body.position.set(-0.17, 0, 0.05);
	items.push(box);
	const both = at(0.105);
	expect(both.byItem.get(items[0])).toBe("object");
	expect(both.byItem.get(items[1])).toBe("near");
	const hit = at(0.09);
	expect(hit).toMatchObject({ near: 0, self: 1 });
	expect(hit.byItem.get(items[0])).toBe("self");
	expect(detectContacts(r, items, row, 0)).toMatchObject({ near: 0, self: 1 });
});

it("filters fixed covers and caps hip proximity without suppressing collisions", () => {
	const r = rig("prismatic", true);
	const [cover, hip] = r.links;
	// Two siblings on a common base. The cover is fixed, the hip moves.
	const base = {
		...cover,
		name: "pelvis",
		type: "root",
		node: r.root,
		visual: new T.Group(),
		collision: new T.Group(),
	};
	cover.name = "pelvis_contour_link";
	cover.type = "fixed";
	cover.parent = base.name;
	hip.name = "left_hip_pitch_link";
	hip.parent = base.name;
	r.links.push(base);
	r.joints = [hip];
	const row = r.rest.slice();
	const at = (x: number, filter = true) => {
		row[8] = x;
		pose(r, row);
		return detectContacts(r, [], row, 0.1, filter);
	};
	expect(at(0.105).near).toBe(0);
	expect(at(0.105, false).near).toBe(1);
	expect(at(0.09)).toMatchObject({ self: 1, near: 0 });
	expect(at(0.09, false)).toMatchObject({ self: 1, near: 0 });
});

it("uses the smaller of the assembly cap and selected distance", () => {
	const r = rig("prismatic", true);
	const [cover, hip] = r.links;
	const base = {
		...cover,
		name: "pelvis",
		type: "root",
		node: r.root,
		visual: new T.Group(),
		collision: new T.Group(),
	};
	const pitch = {
		...base,
		name: "hip_pitch",
		type: "revolute",
		parent: base.name,
	};
	cover.name = "pelvis_contour_link";
	cover.type = "fixed";
	cover.parent = base.name;
	hip.name = "left_hip_roll_link";
	hip.parent = pitch.name;
	r.links.push(base, pitch);
	r.joints = [hip];
	const row = r.rest.slice();
	row[8] = 0.115;
	pose(r, row);
	expect(detectContacts(r, [], row).near).toBe(0);
	expect(detectContacts(r, [], row, 0.1, false).near).toBe(1);
	row[8] = 0.108;
	pose(r, row);
	expect(detectContacts(r, [], row).near).toBe(1);
	expect(detectContacts(r, [], row, 0.005).near).toBe(0);
});

it("recomputes edited contact frames, allows explicit overrides and never uses elbow labels", async () => {
	const r = rig("revolute", true);
	const c = motion(r);
	c.contacts = {
		names: ["Left foot", "Right foot"],
		values: c.rows.map(() => [1, 1]),
	};
	const lifted = edit(c, 0, [{ index: 2, value: 0.55 }], {
		before: 0,
		after: 0,
		hold: 2,
		mode: "Linear",
	});
	for (const contactSource of ["auto", "geometry", "recorded"] as const) {
		const report = await scan(
			lifted,
			r,
			undefined,
			{ ...thresholds, contactSource },
			signal(),
		);
		expect(report.feet[0].stance).toBeCloseTo(
			contactSource === "recorded" ? 0.35 : 0,
		);
	}
	const wrong = {
		...lifted,
		contacts: { ...c.contacts, names: ["left_elbow_link", "right_elbow_link"] },
	};
	const report = await scan(wrong, r, undefined, thresholds, signal());
	expect(report.feet.every((f) => !f.recorded && !f.stance)).toBe(true);
});

it("counts the union of toe and foot labels once for each foot", async () => {
	const robot = rig("revolute", true);
	const base = robot.links[0];
	const toe = { ...base, name: "LeftToeBase", parent: base.name, depth: 1 };
	robot.links = [...robot.links, toe];
	const clip = motion(robot);
	clip.contacts = {
		names: ["left_foot", "LeftToeBase", "right_foot"],
		values: [
			[1, 1, 0],
			[0, 1, 1],
			[0, 0, 1],
		],
	};
	const report = await scan(clip, robot, undefined, thresholds, signal());
	expect(report.feet).toHaveLength(2);
	expect(report.feet[0].stance).toBeCloseTo(0.25);
	expect(report.feet[1].stance).toBeCloseTo(0.25);
});

it("moves a single contact channel to the other foot when mirroring", async () => {
	const r = rig("revolute", true),
		c = motion(r);
	c.contacts = { names: ["left_foot"], values: [[1], [0], [1]] };
	const m = mirror(c, r);
	expect(m.contacts).toEqual({ ...c.contacts, names: ["right_foot"] });
	const { feet } = await scan(m, r, undefined, thresholds, signal());
	expect(feet.filter((f) => f.recorded).map((f) => f.name)).toEqual([
		"right_foot",
	]);
	expect(mirror(m, r).contacts).toEqual(c.contacts);
});

it("enforces loaded joint limits for IK and foot locking, even on early exit", async () => {
	const limits = {
		source: "check.py",
		joints: new Map([["left_joint", { min: -0.1, max: 0.1 }]]),
	};
	const r = rig(),
		point = [new T.Vector3(1, 0, 0)],
		goal = [new T.Vector3(0, 1, 0)];
	expect(
		solve(r, r.rest, r.links[0], point, goal, 20, limits).row[7],
	).toBeCloseTo(0.1);
	const out = [...r.rest];
	out[7] = 1;
	expect(solve(r, out, r.links[0], point, goal, 0, limits).row[7]).toBeCloseTo(
		0.1,
	);
	const s = rig("prismatic"),
		c = motion(s);
	const locked = await lockFoot(s, c, s.links[0], 1, 1, 2, signal(), limits);
	expect(locked.clip.rows[2][7]).toBeCloseTo(-0.1);
	expect(locked.peak).toBeCloseTo(0.05);
	expect(c.rows[2][7]).toBe(0);
});

it("uses relative sole motion on translating platforms, stairs and slopes", async () => {
	const robot = rig(),
		c = motion(robot);
	const platform = object(
		"platform",
		new T.Mesh(new T.BoxGeometry(2, 2, 0.2)),
		8,
	);
	for (const row of c.rows) {
		row[2] = 0.35;
		row.push(row[0], 0, 0.2, 0, 0, 0, 1);
	}
	const check = () =>
		scan(c, robot, undefined, thresholds, signal(), undefined, [platform]);
	const planted = await check();
	expect(planted.feet[0].onSurface).toBe(3);
	expect(planted.feet[0].slipSpeed[1]).toBeCloseTo(0);
	expect(planted.feet[0].slipSeconds).toBe(0);
	for (const row of c.rows) row[8] = 0;
	expect((await check()).feet[0].slipSeconds).toBeCloseTo(0.25);
	const rotation = new T.Quaternion().setFromAxisAngle(
		new T.Vector3(0, 1, 0),
		0.2,
	);
	for (const row of c.rows) {
		new T.Vector3(row[0], 0, 0.15)
			.applyQuaternion(rotation)
			.add(new T.Vector3(0, 0, 0.2))
			.toArray(row);
		rotation.toArray(row, 3);
		rotation.toArray(row, 11);
	}
	const slope = await check();
	expect(slope.feet[0].onSurface).toBe(3);
	expect(slope.feet[0].slipSpeed[1]).toBeCloseTo(1);
	expect(slope.events.find((e) => e.kind === "slide")?.slip?.drift).toBeCloseTo(
		0.25,
	);
	const steps = [0, 1].map((i) => {
		const step = object(String(i), new T.Mesh(new T.BoxGeometry(0.2, 1, 0.1)));
		step.body.position.set(i * 0.25, 0, 0.1 + i * 0.1);
		return step;
	});
	const climb = motion(robot, [0, 0.25]);
	climb.rows[0][2] = 0.2;
	climb.rows[1][2] = 0.3;
	const stairs = await scan(
		climb,
		robot,
		undefined,
		thresholds,
		signal(),
		undefined,
		steps,
	);
	expect(stairs.feet[0].onSurface).toBe(2);
	expect(stairs.feet[0].slipSeconds).toBe(0);
});

it("keeps recorded stance with an unrelated object and flags an unverified surface", async () => {
	const robot = rig(),
		c = motion(robot);
	for (const row of c.rows) row[2] = 1;
	c.contacts = { names: ["left_foot"], values: [[1], [1], [1]] };
	const box = object("box", primitive());
	box.body.position.x = 5;
	const result = await scan(
		c,
		robot,
		undefined,
		thresholds,
		signal(),
		undefined,
		[box],
	);
	expect(result.feet[0].uncertain).toBe(3);
	expect(result.feet[0].slipSeconds).toBeCloseTo(0.25);
});

it("measures motion across mesh seams in the common support frame", async () => {
	const robot = rig(),
		c = motion(robot, [0, 0.25]);
	const surface = new T.Group();
	for (const x of [0, 0.25]) {
		const tile = new T.Mesh(new T.BoxGeometry(0.25, 1, 0.1));
		tile.position.set(x, 0, 0.15);
		surface.add(tile);
	}
	for (const row of c.rows) row[2] = 0.25;
	const result = await scan(
		c,
		robot,
		undefined,
		thresholds,
		signal(),
		undefined,
		[object("tiles", surface)],
	);
	expect(result.feet[0].onSurface).toBe(2);
	expect(result.feet[0].slipSpeed[1]).toBeCloseTo(1);
});

async function projectFixture(extras: ReturnType<typeof object>[] = []) {
	const robot = { ...rig(), builtin: "g1" as const };
	const group = {
		robot,
		takes: [take(still(robot))],
		index: 0,
		frame: 0,
	};
	const motion = prepare(
		"test.json",
		{ joint_pos: [[0], [1]] },
		robot,
		new Map(),
	);
	group.takes.push(take(motion.clip, motion.input));
	const blob = await pack(
		{
			proximity: { contactMm: 7, nearMm: 35, ignoreAssembly: false },
			selected: -1,
			probes: [],
			groups: new Map([["g1", group]]),
			current: "g1",
			extras,
			curves: new Map(),
			flags: ["Visual"],
			camera: [1, 2, 3, 0, 0, 0],
			mode: "Orbit",
			blend: { before: 0, after: 0, mode: "Linear" },
			folders: new Map(),
			start: 0,
			end: 0,
			speed: 1,
			loop: false,
		},
		signal(),
	);
	const restore = (file: File) =>
		unpack(
			file,
			async () => ({ ...rig(), builtin: "g1" as const }),
			signal(),
			async () => ({ ...rig(), builtin: "g1" as const }),
		);
	const raw = unzipSync(new Uint8Array(await blob.arrayBuffer()));
	const project = JSON.parse(strFromU8(raw["project.json"]));
	const reload = () => {
		raw["project.json"] = strToU8(JSON.stringify(project));
		return restore(new File([new Uint8Array(zipSync(raw))], "test.zspmotion"));
	};
	return {
		project,
		reload,
		restore: () => restore(new File([blob], "modern.zspmotion")),
	};
}

it("saves proximity in mm and upgrades legacy nearCm project files", async () => {
	const { project, restore, reload } = await projectFixture();
	const modern = await restore();
	expect(modern.proximity).toEqual({
		contactMm: 7,
		nearMm: 35,
		ignoreAssembly: false,
	});

	project.proximity = { nearCm: 3.5, ignoreAssembly: true };
	const legacy = await reload();
	expect(legacy.proximity).toEqual({
		contactMm: 5,
		nearMm: 35,
		ignoreAssembly: true,
	});
});

it("rejects broken project settings and auxiliary channels before replacing the session", async () => {
	const { project, reload } = await projectFixture();
	const saved = project.groups[0].takes[1];
	delete saved.input.applied.keys;
	await expect(reload()).rejects.toThrow(/motion settings/);
	saved.input.applied.keys = ["joint_pos"];
	saved.clips[0].velocity = [];
	await expect(reload()).rejects.toThrow(/clip history/);
	saved.clips[0].velocity = [[null], [null]];
	const restored = await reload();
	expect(restored.groups.get("g1")?.takes[1].clip.velocity?.[0][0]).toBeNaN();
	project.blend.hold = -1;
	await expect(reload()).rejects.toThrow(/Invalid project/);
});

it("uses the displayed height for missing terrain samples in contacts and saved projects", async () => {
	const grid = [
		[1, NaN],
		[Infinity, 2],
	];
	const ground = heightfieldFromGrid(grid);
	const { restore } = await projectFixture([object("ground", ground)]);
	const saved = await restore();
	const mesh = saved.extras[0].geometry.children[0];
	expect(mesh.userData.heightfield.grid).toEqual([
		[1, 0],
		[0, 2],
	]);
	expect(grid[0][1]).toBeNaN();
});
