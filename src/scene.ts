import * as T from "three";
import type { CurvePreset } from "./Analysis";
import type { RobotLimitConfig } from "./limits";
import type { Clip } from "./motion";
import type { Probe } from "./probe";
import { type Link, pose, type Robot } from "./robot";
export type MeasureMode = "off" | "points" | "ray";
export type Item = {
	name: string;
	body: T.Object3D;
	geometry: T.Object3D;
	link?: Link;
	index: number;
	source?: {
		files: import("./files").Files;
		path: string;
		dependencies?: Set<string>;
	};
};
export type Mark = { item?: Item; local: T.Vector3 };
export function point(m: Mark) {
	return m.item ? m.item.body.localToWorld(m.local.clone()) : m.local.clone();
}
export function object(
	name: string,
	geometry: T.Object3D,
	index = -1,
	source?: Item["source"],
): Item {
	const body = new T.Group();
	body.add(geometry);
	return { body, geometry, name, index, source };
}
export function primitive(ball = false) {
	return new T.Mesh(
		ball
			? new T.SphereGeometry(0.11, 36, 20)
			: new T.BoxGeometry(0.24, 0.24, 0.24),
		new T.MeshStandardMaterial({ color: 0xf5a158 }),
	);
}
export function links(robot: Robot): Item[] {
	return robot.links.map((l) => ({
		name: l.name,
		link: l,
		body: l.node,
		geometry: l.visual,
		index: l.index,
	}));
}
export type ModelView = {
	robot?: Robot;
	items: Item[];
	selected?: Item;
	row: number[];
	flags: string[];
	trailOffset?: number[];
	clip: Clip;
};
export type Stage = ModelView & {
	limits?: RobotLimitConfig;
	marks: Mark[];
	measure: MeasureMode;
	poseLocked?: boolean;
	ik?: boolean;
	reference?: number[];
	referenceRobot?: Robot;
	// Only multi-robot comparison has a second live model. A reference
	// motion on the same robot uses the existing ghost renderer.
	peer?: ModelView;
	displayRight?: boolean;
	split?: boolean;
	splitTrack?: boolean;
	ghosts?: import("./Ghosts").GhostSettings;
	frame?: number;
	curves?: { preset?: CurvePreset; change: (preset: CurvePreset) => void };
	lang?: "zh" | "en";
	probe?: Probe;
	mode: string;
};
export function apply(s: ModelView) {
	if (s.robot) pose(s.robot, s.row);
	for (const o of s.items) {
		if (!o.link && o.index >= 0) {
			o.body.position.fromArray(s.row, o.index);
			o.body.quaternion.fromArray(s.row, o.index + 3);
			o.body.updateMatrixWorld();
		}
	}
}
