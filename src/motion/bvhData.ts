import * as T from "three";
import type { Clip } from "./index";
export type BvhNode = {
	name: string;
	offset: [number, number, number];
	channels: string[];
	children: BvhNode[];
	endOffset?: [number, number, number];
};

function parseOffset(line: string, name: string): BvhNode["offset"] {
	const nums = line.split(/\s+/).slice(1).map(Number);
	if (nums.length !== 3 || !nums.every(Number.isFinite))
		throw Error(`Invalid BVH offset · ${name}`);
	return [nums[0], nums[1], nums[2]];
}

export function parseHierarchy(lines: string[]) {
	let i = 0;
	function parseNode(): BvhNode {
		const header = lines[i++].trim();
		const name = header.replace(/^(ROOT|JOINT)\s+/i, "").trim();
		if (lines[i]?.trim() === "{") i++;
		const node: BvhNode = {
			name,
			offset: [0, 0, 0],
			channels: [],
			children: [],
		};
		while (i < lines.length) {
			const line = lines[i].trim();
			if (!line) {
				i++;
				continue;
			}
			if (line === "}") {
				i++;
				break;
			}
			if (/^OFFSET\b/i.test(line)) {
				node.offset = parseOffset(line, name);
				i++;
			} else if (/^CHANNELS\b/i.test(line)) {
				const parts = line.split(/\s+/);
				const count = Number(parts[1]) || 0;
				node.channels = parts
					.slice(2)
					.map((c) => c[0].toUpperCase() + c.slice(1).toLowerCase());
				if (
					count !== node.channels.length ||
					node.channels.some((c) => !/^[XYZ](rotation|position)$/.test(c))
				)
					throw Error(`Invalid BVH channels · ${name}`);
				i++;
			} else if (/^JOINT\b/i.test(line)) {
				node.children.push(parseNode());
			} else if (/^End\s+Site\b/i.test(line)) {
				i++;
				if (lines[i]?.trim() === "{") i++;
				while (i < lines.length && lines[i].trim() !== "}") {
					const sub = lines[i].trim();
					if (/^OFFSET\b/i.test(sub)) node.endOffset = parseOffset(sub, name);
					i++;
				}
				if (lines[i]?.trim() === "}") i++;
			} else {
				i++;
			}
		}
		return node;
	}
	while (i < lines.length && !/^ROOT\b/i.test(lines[i].trim())) i++;
	if (i >= lines.length) throw Error("Invalid BVH: missing ROOT");
	const root = parseNode();
	return { root, nextIndex: i };
}

const axes = {
	Xrotation: new T.Vector3(1, 0, 0),
	Yrotation: new T.Vector3(0, 1, 0),
	Zrotation: new T.Vector3(0, 0, 1),
};
function channelQuat(channels: string[], values: number[], offset: number) {
	const q = new T.Quaternion();
	const qStep = new T.Quaternion();
	const deg = Math.PI / 180;
	for (let k = 0; k < channels.length; k++) {
		const axis = axes[channels[k] as keyof typeof axes];
		if (axis)
			q.multiply(qStep.setFromAxisAngle(axis, values[offset + k] * deg));
	}
	return q.normalize();
}

function channelPos(
	channels: string[],
	values: number[],
	offset: number,
	scale: number,
	baseOffset: [number, number, number],
): [number, number, number] {
	let x = baseOffset[0] * scale,
		y = baseOffset[1] * scale,
		z = baseOffset[2] * scale;
	for (let k = 0; k < channels.length; k++) {
		const ch = channels[k];
		const v = (values[offset + k] || 0) * scale;
		if (ch === "Xposition") x += v;
		else if (ch === "Yposition") y += v;
		else if (ch === "Zposition") z += v;
	}
	return [x, y, z];
}

export function axesOf(bvhRoot: BvhNode) {
	// Measure rest skeleton bounds to infer cm/mm -> m scaling and Y-up vs Z-up.
	const box = new T.Box3();
	function measureRest(node: BvhNode, acc: T.Vector3) {
		const p = acc.clone().add(new T.Vector3(...node.offset));
		box.expandByPoint(p);
		if (node.endOffset)
			box.expandByPoint(p.clone().add(new T.Vector3(...node.endOffset)));
		for (const c of node.children) measureRest(c, p);
	}
	measureRest(bvhRoot, new T.Vector3());
	const size = box.getSize(new T.Vector3());
	const maxSpan = Math.max(size.x, size.y, size.z);
	const scale = maxSpan > 400 ? 0.001 : maxSpan > 4 ? 0.01 : 1;
	// LAFAN1 and SOMA store offsets in rotating local frames. Their
	// spines run along local X and the two hips are separated along Z.
	// The unrotated bounds therefore give no indication of world up.
	const spine = bvhRoot.children.find((c) => /^spine1?$/i.test(c.name));
	const thigh = bvhRoot.children.find((c) => /^left(up)?leg$/i.test(c.name));
	const localX =
		spine &&
		thigh &&
		Math.abs(spine.offset[0]) > Math.hypot(spine.offset[1], spine.offset[2]) &&
		Math.abs(thigh.offset[2]) > Math.abs(thigh.offset[1]);
	const isYUp = !!localX || size.y >= size.z;

	const yToZ = new T.Quaternion().setFromAxisAngle(
		new T.Vector3(1, 0, 0),
		Math.PI / 2,
	);
	return { scale, isYUp, yToZ };
}
export function decodeBvh(name: string, text: string) {
	// Accept inline braces and case-insensitive BVH channel names.
	const lines = text
		.replace(/[{}]/g, "\n$&\n")
		.split(/\r?\n/)
		.map((l) => l.trim())
		.filter(Boolean);
	const { root: bvhRoot, nextIndex } = parseHierarchy(lines);

	// Locate MOTION header
	let i = nextIndex;
	while (i < lines.length && !/^MOTION\b/i.test(lines[i].trim())) i++;
	if (i >= lines.length) throw Error("Invalid BVH: missing MOTION section");
	i++;
	let frameCount: number | undefined;
	let frameTime = 1 / 30;
	while (i < lines.length) {
		const line = lines[i].trim();
		if (!line) {
			i++;
			continue;
		}
		const fm = line.match(/^Frames:\s*(\d+)/i);
		if (fm) {
			frameCount = Number(fm[1]);
			i++;
			continue;
		}
		const tm = line.match(/^Frame\s+Time:\s*([0-9eE.+-]+)/i);
		if (tm) {
			const dt = Number(tm[1]);
			if (!Number.isFinite(dt) || dt <= 0)
				throw Error("Invalid BVH frame time");
			frameTime = dt;
			i++;
			continue;
		}
		break;
	}

	const count = lines.length - i;
	if (!count) throw Error("BVH contains no motion frames");
	if (frameCount !== undefined && count !== frameCount)
		throw Error(`BVH expected ${frameCount} frames, got ${count}`);
	// SOMA has a scene Root above a translated Hips joint. The viewer
	// has one floating base, so compose these transforms and retain the
	// resulting Hips hierarchy for skeleton/skin switching and export.
	const child = bvhRoot.children[0];
	const wrapped =
		bvhRoot.children.length === 1 &&
		/^root$/i.test(bvhRoot.name) &&
		/^(hips|pelvis)$/i.test(child.name) &&
		child.channels.filter((c) => c.endsWith("position")).length === 3;
	let hierarchy = lines,
		end = nextIndex;
	if (wrapped) {
		const start = lines.findIndex((l) => /^JOINT\s/i.test(l.trim()));
		hierarchy = ["HIERARCHY", ...lines.slice(start, nextIndex - 1)];
		hierarchy[1] = hierarchy[1].trim().replace(/^JOINT/i, "ROOT");
		end = hierarchy.length;
	}
	const base = wrapped ? child : bvhRoot;
	const { scale, isYUp, yToZ } = axesOf(base);
	const channelBindings: {
		node: BvhNode;
		channelOffset: number;
		jointIndex: number;
	}[] = [];
	let width = wrapped ? bvhRoot.channels.length : 0;
	function bind(node: BvhNode) {
		channelBindings.push({
			node,
			channelOffset: width,
			jointIndex: node === base ? -1 : 7 + 3 * (channelBindings.length - 1),
		});
		width += node.channels.length;
		for (const child of node.children) bind(child);
	}
	bind(base);
	function frame(index: number) {
		const data = lines[i + index].split(/\s+/).map(Number);
		if (data.length !== width || !data.every(Number.isFinite))
			throw Error(
				`Invalid BVH channels · frame ${index} · expected ${width} numbers`,
			);
		return data;
	}
	// LAFAN1 repeats the absolute first-frame translation in OFFSET.
	const initial = channelPos(
		base.channels,
		frame(0),
		channelBindings[0].channelOffset,
		1,
		[0, 0, 0],
	);
	const absolute =
		wrapped ||
		(base.channels.filter((c) => c.endsWith("position")).length === 3 &&
			base.offset.every((v, i) => Math.abs(v - initial[i]) < 1e-4));

	const fps = 1 / frameTime;
	const euler = new T.Euler(0, 0, 0, "ZYX");
	const times = Array.from({ length: count }, (_, idx) => idx * frameTime);
	const rows = times.map((_, idx) => {
		const vals = frame(idx);
		const row: number[] = [];
		for (const b of channelBindings) {
			if (b.jointIndex < 0) {
				const p = new T.Vector3(
					...channelPos(
						b.node.channels,
						vals,
						b.channelOffset,
						scale,
						absolute ? [0, 0, 0] : b.node.offset,
					),
				);
				const q = channelQuat(b.node.channels, vals, b.channelOffset);
				if (wrapped) {
					const parentQ = channelQuat(bvhRoot.channels, vals, 0);
					p.applyQuaternion(parentQ).add(
						new T.Vector3(
							...channelPos(bvhRoot.channels, vals, 0, scale, bvhRoot.offset),
						),
					);
					q.premultiply(parentQ);
				}
				if (isYUp) {
					p.applyQuaternion(yToZ);
					q.premultiply(yToZ);
				}
				p.toArray(row);
				q.normalize().toArray(row, 3);
			} else {
				const q = channelQuat(b.node.channels, vals, b.channelOffset);
				euler.setFromQuaternion(q, "ZYX");
				row[b.jointIndex] = euler.z;
				row[b.jointIndex + 1] = euler.y;
				row[b.jointIndex + 2] = euler.x;
			}
		}
		return row;
	});

	const clip: Clip = {
		name: name.split("/").pop() || name,
		rows,
		fps,
		times,
		tracks: [],
		source: `BVH · ${Math.round(fps)} FPS · ${isYUp ? "Y-up → Z-up" : "Z-up"}${scale === 0.01 ? " · cm → m" : ""}`,
	};
	return { hierarchy: hierarchy.slice(0, end).join("\n"), clip };
}
