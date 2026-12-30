import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";
import * as T from "three";
import type { CurvePreset } from "../Analysis";
import { DEFAULT_CONTACT_MM } from "../contactThresholds";
import type { Files } from "../files";
import { type RobotLimitConfig, validateBounds } from "../limits";
import type { Proximity } from "../modelLayers";
import { type Clip, validateClip } from "../motion";
import type { Blend } from "../motion/editor";
import {
	type Library,
	libraryKey,
	sourceReference,
	type Take,
	take,
} from "../motion/library";
import type { Folders } from "../motion/settings";
import { axisDirs, type Probe } from "../probe";
import { dispose, loadRobot, mesh, type Robot } from "../robot";
import { type Item, object } from "../scene";
import { withoutOwners } from "./ghost";
import { type Thresholds, thresholds } from "./quality";

function parseProximity(raw: unknown): Proximity | undefined {
	if (raw === undefined) return undefined;
	if (!raw || typeof raw !== "object") throw Error("Invalid project");
	const {
		contactMm = DEFAULT_CONTACT_MM,
		nearMm,
		nearCm,
		ignoreAssembly,
	} = raw as {
		contactMm?: unknown;
		nearMm?: unknown;
		nearCm?: unknown;
		ignoreAssembly?: unknown;
	};
	const distance =
		nearMm !== undefined
			? nearMm
			: typeof nearCm === "number"
				? nearCm * 10
				: undefined;
	if (
		typeof contactMm !== "number" ||
		!Number.isFinite(contactMm) ||
		contactMm < 0 ||
		typeof distance !== "number" ||
		!Number.isFinite(distance) ||
		distance < 0 ||
		typeof ignoreAssembly !== "boolean"
	)
		throw Error("Invalid project");
	return { contactMm, nearMm: distance, ignoreAssembly };
}

type SavedProbe = Omit<Probe, "origin" | "id"> & {
	origin: { item: number; local: number[] };
};
export type Session = {
	quality?: Thresholds;
	proximity?: Proximity;
	selected: number;
	probes: SavedProbe[];
	groups: Map<string, Library>;
	current: string;
	extras: Item[];
	curves: Map<number, CurvePreset>;
	flags: string[];
	camera: number[];
	mode: string;
	blend: Blend;
	folders: Folders;
	start: number;
	end: number;
	speed: number;
	loop: boolean;
	limits?: RobotLimitConfig;
};
type Data = Record<string, Uint8Array>;
export function duplicate(o: Item, index: number) {
	const geo = withoutOwners(o.geometry, () => o.geometry.clone());
	geo.traverse((m) => {
		if (m instanceof T.Mesh) {
			m.geometry = m.geometry.clone();
			const copy = (v: T.Material) => {
				const mat = v.clone();
				for (const [key, t] of Object.entries(mat))
					if (t instanceof T.Texture) Object.assign(mat, { [key]: t.clone() });
				return mat;
			};
			m.material = Array.isArray(m.material)
				? m.material.map(copy)
				: copy(m.material);
		}
	});
	const copy = object(o.name, geo, index, o.source);
	copy.geometry.visible = o.geometry.visible;
	return copy;
}

function geometry(o: Item) {
	const pieces: {
		matrix: number[];
		pos: number[];
		index?: number[];
		color: number;
		terrain?: unknown;
	}[] = [];
	o.body.updateMatrixWorld(true);
	const inv = o.body.matrixWorld.clone().invert();
	o.geometry.traverse((m) => {
		if (!(m instanceof T.Mesh)) return;
		const attr = m.geometry.getAttribute("position");
		if (!attr) return;
		const pos: number[] = [];
		for (let i = 0; i < attr.count; i++)
			pos.push(attr.getX(i), attr.getY(i), attr.getZ(i));
		const firstMat = [m.material].flat()[0] as
			| (T.Material & { color?: T.Color })
			| undefined;
		pieces.push({
			matrix: new T.Matrix4().multiplyMatrices(inv, m.matrixWorld).toArray(),
			pos,
			index: m.geometry.index ? Array.from(m.geometry.index.array) : undefined,
			color:
				typeof firstMat?.userData?.contactBaseColor === "number"
					? firstMat.userData.contactBaseColor
					: (firstMat?.color?.getHex() ?? 0x888888),
			terrain: m.userData.heightfield,
		});
	});
	return pieces;
}

export async function pack(session: Session, signal: AbortSignal) {
	const { groups, current, curves, extras, limits, folders, ...state } =
		session;
	const zip: Data = {};
	const sources = new Map<File, string>();
	async function assets(files: Files, paths: string[]) {
		const assets: [string, string][] = [];
		const pathsSet = new Set(paths);
		for (const path of pathsSet) {
			signal.throwIfAborted();
			const file = files.get(path);
			if (!file) throw Error(`Missing asset ${path}`);
			let key = sources.get(file);
			if (!key) {
				key = `assets/${sources.size}`;
				sources.set(file, key);
				zip[key] = new Uint8Array(await file.arrayBuffer());
			}
			assets.push([path, key]);
		}
		return assets;
	}
	async function saveItem(o: Item) {
		return {
			name: o.name,
			index: o.index,
			p: o.body.position.toArray(),
			q: o.body.quaternion.toArray(),
			visible: o.geometry.visible,
			source: o.source
				? {
						path: o.source.path,
						files: await assets(o.source.files, [
							o.source.path,
							...(o.source.dependencies ?? []),
						]),
					}
				: undefined,
			pieces: o.source ? undefined : geometry(o),
		};
	}
	async function saveGroup(group: Library) {
		const { robot, skeleton } = group;
		const model = skeleton ?? robot;
		const kind = model.bvhHierarchy
			? "bvh"
			: (model.builtin ??
				(model.path === "builtin://smpl-human"
					? "human"
					: (model.format ?? "urdf")));
		const files =
			kind === "urdf" || kind === "mjcf"
				? await assets(model.files, [model.path, ...(model.usedMeshes ?? [])])
				: [];
		const saved = [];
		// Runtime IDs change on reload. Store references relative to this library.
		const indices = new Map(group.takes.map((t, i) => [t.id, i]));
		for (const t of group.takes) {
			signal.throwIfAborted();
			// Undo snapshots share most rows. Store every distinct row only once.
			const rows: number[][] = [],
				ids = new Map<number[], number>();
			const clips: Clip[] = [];
			function ref(c: Clip) {
				let id = clips.indexOf(c);
				if (id < 0) {
					id = clips.length;
					clips.push(c);
				}
				return id;
			}
			function history(h: NonNullable<Take["alternate"]>) {
				const { input } = h;
				return {
					clip: ref(h.clip),
					original: ref(h.original),
					past: h.past.map(ref),
					future: h.future.map(ref),
					input: input ? { ...input, columns: [...input.columns] } : undefined,
				};
			}
			const data = {
				...history(t),
				alternate: t.alternate && history(t.alternate),
				projected: t.projectedFrom && ref(t.projectedFrom),
			};
			saved.push({
				...data,
				sourceIndex: sourceReference(t, indices),
				curves: curves.get(t.id),
				tag: t.tag,
				favorite: t.favorite,
				objects: await Promise.all(t.objects.map(saveItem)),
				clips: clips.map((c) => ({
					...c,
					rows: c.rows.map((row) => {
						let id = ids.get(row);
						if (id === undefined) {
							id = rows.length;
							ids.set(row, id);
							rows.push(row);
						}
						return id;
					}),
				})),
				rows,
			});
		}
		return {
			kind,
			importOrder: model.importOrder,
			files,
			path: model.path,
			name: model.name,
			hierarchy: model.bvhHierarchy,
			skin: !!skeleton,
			limits: saveLimits(group.limits),
			alternateLimits: saveLimits(group.alternateLimits),
			index: group.index,
			frame: group.frame,
			takes: saved,
			active: libraryKey(group) === current,
		};
	}
	const saved = [];
	for (const group of groups.values()) saved.push(await saveGroup(group));
	const project = {
		version: 1,
		...state,
		folders: [...folders],
		limits: limits ? { ...limits, joints: [...limits.joints] } : undefined,
		groups: saved,
		extras: await Promise.all(extras.map(saveItem)),
	};
	signal.throwIfAborted();
	zip["project.json"] = strToU8(JSON.stringify(project));
	if (Object.values(zip).reduce((n, d) => n + d.length, 0) > 512 * 1024 * 1024)
		throw Error("Project exceeds 512 MiB");
	return new Blob([new Uint8Array(zipSync(zip, { level: 3 }))], {
		type: "application/zip",
	});
}
type SavedLimits = ReturnType<typeof saveLimits>;
function saveLimits(config?: RobotLimitConfig) {
	return config && { ...config, joints: [...config.joints] };
}
function loadLimits(config: SavedLimits) {
	if (!config) return;
	if (
		typeof config.source !== "string" ||
		!Array.isArray(config.joints) ||
		(config.jointOrder !== undefined &&
			(!Array.isArray(config.jointOrder) ||
				!config.jointOrder.every((v) => typeof v === "string") ||
				new Set(config.jointOrder).size !== config.jointOrder.length)) ||
		(config.softJointPosLimitFactor !== undefined &&
			!Number.isFinite(config.softJointPosLimitFactor)) ||
		config.joints.some(
			(entry) =>
				!Array.isArray(entry) ||
				typeof entry[0] !== "string" ||
				!entry[1] ||
				typeof entry[1] !== "object" ||
				Array.isArray(entry[1]) ||
				!Object.values(entry[1]).every(Number.isFinite),
		)
	)
		throw Error("Invalid project joint limits");
	return { ...config, joints: new Map(config.joints) };
}
type PackedGroup = {
	importOrder?: number;
	limits?: SavedLimits;
	alternateLimits?: SavedLimits;
	kind: string;
	files: [string, string][];
	path: string;
	name: string;
	hierarchy?: string;
	skin: boolean;
	index: number;
	frame: number;
	active: boolean;
	takes: PackedTake[];
};
type PackedItem = {
	name: string;
	index: number;
	p: number[];
	q: number[];
	visible: boolean;
	source?: { path: string; files: [string, string][] };
	pieces?: ReturnType<typeof geometry>;
};
type PackedHistory = {
	clip: number;
	original: number;
	past: number[];
	future: number[];
	input?: Omit<NonNullable<Take["input"]>, "columns"> & {
		columns: [string, number][];
	};
};
type PackedTake = PackedHistory & {
	sourceIndex?: number | null;
	alternate?: PackedHistory;
	projected?: number;
	curves?: CurvePreset;
	tag?: Take["tag"];
	favorite?: boolean;
	objects: PackedItem[];
	clips: (Omit<Clip, "rows"> & { rows: number[] })[];
	rows: number[][];
};

function validInput(input: NonNullable<PackedHistory["input"]>) {
	return (
		typeof input.name === "string" &&
		typeof input.rateSource === "string" &&
		input.data &&
		typeof input.data === "object" &&
		input.overrides &&
		typeof input.overrides === "object" &&
		Array.isArray(input.unused) &&
		input.unused.every((name) => typeof name === "string") &&
		Array.isArray(input.columns) &&
		input.columns.every(
			(entry) =>
				Array.isArray(entry) &&
				typeof entry[0] === "string" &&
				Number.isInteger(entry[1]) &&
				entry[1] >= -1,
		) &&
		[input.base, input.applied].every(
			(options) =>
				Array.isArray(options?.keys) &&
				options.keys.every(
					(key) => typeof key === "string" && Array.isArray(input.data[key]),
				) &&
				Number.isFinite(options.fps) &&
				options.fps > 0,
		)
	);
}

// Unmapped joints are NaN in memory and null in the project JSON.
function validSamples(
	samples: number[][] | undefined,
	frames: number,
	joints: number,
) {
	return (
		samples === undefined ||
		(samples.length === frames &&
			samples.every(
				(row) =>
					row.length === joints &&
					row.every((v) => Number.isFinite(v) || Number.isNaN(v)),
			))
	);
}

export async function unpack(
	file: File,
	createHuman: (signal: AbortSignal) => Promise<Robot>,
	signal: AbortSignal,
	loadBuiltin: (key: "g1" | "bumi") => Promise<Robot>,
): Promise<Session> {
	let total = 0;
	const data = unzipSync(new Uint8Array(await file.arrayBuffer()), {
		filter(entry) {
			total += entry.originalSize;
			if (total > 512 * 1024 * 1024) throw Error("Project exceeds 512 MiB");
			return entry.name === "project.json" || /^assets\/\d+$/.test(entry.name);
		},
	});
	if (!data["project.json"]) throw Error("Missing project.json");
	const project = JSON.parse(strFromU8(data["project.json"]));
	const proximity = parseProximity(project.proximity);
	if (
		project.version !== 1 ||
		(project.quality !== undefined &&
			Object.keys(thresholds).some((key) =>
				key === "contactSource"
					? !["auto", "geometry", "recorded"].includes(project.quality?.[key])
					: !Number.isFinite(project.quality?.[key]) ||
						project.quality[key] < 0,
			)) ||
		!Array.isArray(project.groups) ||
		!Array.isArray(project.flags) ||
		project.camera?.length !== 6 ||
		!project.camera.every(Number.isFinite) ||
		!project.flags.every((flag: unknown) => typeof flag === "string") ||
		!["Follow", "Orbit", "Locked"].includes(project.mode) ||
		typeof project.loop !== "boolean" ||
		![
			project.blend?.before,
			project.blend?.after,
			project.blend?.hold ?? 0,
		].every((n) => Number.isInteger(n) && n >= 0) ||
		!["Linear", "Cubic"].includes(project.blend?.mode) ||
		!Number.isFinite(project.speed) ||
		!project.speed
	)
		throw Error("Invalid project");
	const owned: T.Object3D[] = [];
	let validation: Robot | undefined;
	const curves = new Map<number, CurvePreset>();
	function files(list: [string, string][]): Files {
		return new Map(
			list.map(([path, key]) => {
				if (!data[key] || !/^assets\/\d+$/.test(key))
					throw Error(`Missing ${path}`);
				return [
					path,
					new File([new Uint8Array(data[key])], path.split("/").pop() || path),
				];
			}),
		);
	}
	async function restoreItem(o: PackedItem) {
		if (
			typeof o.name !== "string" ||
			!Number.isInteger(o.index) ||
			o.p.length !== 3 ||
			o.q.length !== 4 ||
			![...o.p, ...o.q].every(Number.isFinite) ||
			typeof o.visible !== "boolean"
		)
			throw Error("Invalid project object");
		const source = o.source && {
			files: files(o.source.files),
			dependencies: new Set<string>(),
			path: o.source.path,
		};
		const geo = source
			? await mesh(source.files, source.path, source.dependencies)
			: new T.Group();
		owned.push(geo);
		if (o.pieces !== undefined && !Array.isArray(o.pieces))
			throw Error("Invalid project object");
		for (const piece of o.pieces ?? []) {
			if (
				!piece ||
				typeof piece !== "object" ||
				!Array.isArray(piece.pos) ||
				piece.pos.length % 3 !== 0 ||
				!piece.pos.every(Number.isFinite) ||
				!Array.isArray(piece.matrix) ||
				piece.matrix.length !== 16 ||
				!piece.matrix.every(Number.isFinite) ||
				!Number.isFinite(piece.color) ||
				(piece.index !== undefined &&
					(!Array.isArray(piece.index) ||
						!piece.index.every(
							(idx) =>
								Number.isInteger(idx) && idx >= 0 && idx < piece.pos.length / 3,
						)))
			)
				throw Error("Invalid project object");
			if (piece.terrain !== undefined) {
				const hf = piece.terrain as {
					grid?: unknown;
					rows?: unknown;
					cols?: unknown;
					spacing?: unknown;
				};
				if (
					!hf ||
					typeof hf !== "object" ||
					!Number.isInteger(hf.rows) ||
					!Number.isInteger(hf.cols) ||
					(hf.rows as number) < 2 ||
					(hf.cols as number) < 2 ||
					typeof hf.spacing !== "number" ||
					!Number.isFinite(hf.spacing) ||
					hf.spacing <= 0 ||
					!Array.isArray(hf.grid) ||
					hf.grid.length !== hf.rows ||
					!hf.grid.every(
						(r) =>
							Array.isArray(r) &&
							r.length === hf.cols &&
							r.every(Number.isFinite),
					)
				)
					throw Error("Invalid project object");
			}
			const g = new T.BufferGeometry();
			g.setAttribute("position", new T.Float32BufferAttribute(piece.pos, 3));
			if (piece.index) g.setIndex(piece.index);
			g.computeVertexNormals();
			const m = new T.Mesh(
				g,
				new T.MeshStandardMaterial({ color: piece.color, side: T.DoubleSide }),
			);
			m.applyMatrix4(new T.Matrix4().fromArray(piece.matrix));
			m.castShadow = true;
			if (piece.terrain) m.userData.heightfield = piece.terrain;
			geo.add(m);
		}
		const result = object(o.name, geo, o.index, source);
		result.body.position.fromArray(o.p);
		result.body.quaternion.fromArray(o.q);
		geo.visible = o.visible;
		return result;
	}
	const groups = new Map<string, Library>();
	let current = "";
	try {
		for (const g of project.groups as PackedGroup[]) {
			signal.throwIfAborted();
			if (
				!["urdf", "mjcf", "human", "g1", "bumi", "bvh"].includes(g.kind) ||
				(g.skin && g.kind !== "bvh") ||
				!Number.isInteger(g.index) ||
				typeof g.name !== "string"
			)
				throw Error("Invalid project model");
			const model =
				g.kind === "bvh" && g.hierarchy
					? (await import("../motion/bvh")).readBvhSkeleton(
							g.path.replace(/^bvh:\/\//, ""),
							g.hierarchy,
						)
					: g.kind === "human"
						? await createHuman(signal)
						: g.kind === "g1" || g.kind === "bumi"
							? await loadBuiltin(g.kind)
							: await loadRobot(files(g.files), g.path);
			owned.push(model.root);
			if (g.kind === "urdf" || g.kind === "mjcf") {
				const order = g.importOrder ?? groups.size + 1;
				if (!Number.isSafeInteger(order) || order < 1 || order > 1000000000)
					throw Error("Invalid robot order");
				model.importOrder = order;
			}
			const robot = g.skin ? await createHuman(signal) : model;
			if (g.skin) owned.push(robot.root);
			const group: Library = {
				limits: loadLimits(g.limits ?? (g.active ? project.limits : undefined)),
				alternateLimits: loadLimits(g.alternateLimits),
				robot,
				skeleton: g.skin ? model : undefined,
				index: g.index,
				frame: g.frame,
				takes: [],
			};
			validateBounds(robot, group.limits);
			for (const t of g.takes) {
				signal.throwIfAborted();
				const clips = t.clips.map((c) => ({
					...c,
					rows: c.rows.map((id) => t.rows[id]),
					velocity: c.velocity?.map((row) => row.map((v) => v ?? NaN)),
					effort: c.effort?.map((row) => row.map((v) => v ?? NaN)),
				}));
				function history(h: PackedHistory, model: Robot) {
					if (h.input && !validInput(h.input))
						throw Error("Invalid motion settings");
					for (const id of [h.clip, h.original, ...h.past, ...h.future]) {
						const c = clips[id];
						validateClip(c, model);
						if (
							typeof c.name !== "string" ||
							typeof c.source !== "string" ||
							!validSamples(c.velocity, c.rows.length, model.joints.length) ||
							!validSamples(c.effort, c.rows.length, model.joints.length) ||
							c.tracks.length !== t.objects.length ||
							c.tracks.some((track) => typeof track.name !== "string") ||
							(c.contacts &&
								(c.contacts.names.some((n) => typeof n !== "string") ||
									c.contacts.values.length !== c.rows.length ||
									c.contacts.values.some((r) => !Array.isArray(r)))) ||
							c.rows.length !== clips[h.clip].rows.length
						)
							throw Error("Invalid clip history");
					}
					return {
						clip: clips[h.clip],
						original: clips[h.original],
						past: h.past.map((i) => clips[i]),
						future: h.future.map((i) => clips[i]),
						input: h.input && { ...h.input, columns: new Map(h.input.columns) },
					};
				}
				const h = history(t, robot);
				const result = take(h.clip);
				for (const o of result.objects) dispose(o.body);
				result.objects = [];
				for (const o of t.objects) result.objects.push(await restoreItem(o));
				if (
					result.objects.length !== h.clip.tracks.length ||
					result.objects.some((o, i) => o.index !== h.clip.tracks[i].index)
				)
					throw Error("Invalid object binding");
				Object.assign(result, h, {
					tag: t.tag,
					favorite: t.favorite,
					alternate:
						t.alternate &&
						history(
							t.alternate,
							g.skin ? model : await createHumanForValidation(),
						),
					projectedFrom:
						t.projected !== undefined ? clips[t.projected] : undefined,
				});
				if (t.curves) {
					if (
						!["grid", "stack"].includes(t.curves.layout) ||
						typeof t.curves.limits !== "boolean" ||
						(t.curves.specs !== undefined &&
							(!Array.isArray(t.curves.specs) ||
								t.curves.specs.length === 0 ||
								t.curves.specs.some(
									(s) =>
										!s ||
										typeof s !== "object" ||
										![
											"Joint",
											"Link",
											"Root",
											"Object",
											"Probe",
											"Contact",
										].includes(s.source) ||
										typeof s.name !== "string" ||
										typeof s.metric !== "string" ||
										typeof s.color !== "string" ||
										!Number.isInteger(s.axis),
								)))
					)
						throw Error("Invalid curve preset");
					curves.set(result.id, t.curves);
				}
				group.takes.push(result);
			}
			for (const [i, { sourceIndex }] of g.takes.entries()) {
				if (sourceIndex === undefined) continue;
				if (sourceIndex === null) {
					group.takes[i].sourceId = null;
					continue;
				}
				if (
					!Number.isSafeInteger(sourceIndex) ||
					sourceIndex < 1 ||
					sourceIndex >= group.takes.length ||
					sourceIndex === i
				)
					throw Error("Invalid motion source");
				group.takes[i].sourceId = group.takes[sourceIndex].id;
			}
			if (
				!group.takes[group.index] ||
				!Number.isInteger(group.frame) ||
				group.frame < 0 ||
				group.frame >= group.takes[group.index].clip.rows.length
			)
				throw Error("Invalid current frame");
			const key = libraryKey(group);
			if (groups.has(key) || (g.active && current))
				throw Error("Duplicate project group");
			if (g.active) current = key;
			groups.set(key, group);
		}
		if (!Array.isArray(project.extras)) throw Error("Invalid project object");
		const extras: Item[] = [];
		for (const o of project.extras) {
			if (o.index !== -1) throw Error("Invalid object binding");
			extras.push(await restoreItem(o));
		}
		signal.throwIfAborted();
		const group = groups.get(current);
		if (!group) throw Error("Missing active group");
		const { flags, mode, camera, start, end, speed, loop, blend } = project;
		const last = group.takes[group.index].clip.rows.length - 1;
		const itemCount =
			group.robot.links.length +
			group.takes[group.index].objects.length +
			extras.length;
		const selected = project.selected ?? -1;
		const probes: SavedProbe[] = project.probes ?? [];
		const validItem = (i: number) =>
			Number.isInteger(i) && i >= -1 && i < itemCount;
		if (
			!validItem(selected) ||
			!Array.isArray(probes) ||
			probes.some(
				(p) =>
					!validItem(p.origin.item) ||
					p.origin.local.length !== 3 ||
					p.rotation.length !== 3 ||
					![...p.origin.local, ...p.rotation].every(Number.isFinite) ||
					!axisDirs.includes(p.dir) ||
					typeof p.name !== "string",
			)
		)
			throw Error("Invalid scene references");
		if (
			!Number.isInteger(start) ||
			!Number.isInteger(end) ||
			start < 0 ||
			end > last ||
			start > end
		)
			throw Error("Invalid loop");
		if (
			!Array.isArray(project.folders) ||
			project.folders.some(
				(entry: unknown) =>
					!Array.isArray(entry) ||
					typeof entry[0] !== "string" ||
					!entry[1] ||
					typeof entry[1] !== "object" ||
					Array.isArray(entry[1]),
			)
		)
			throw Error("Invalid motion settings");
		return {
			quality: project.quality ?? thresholds,
			proximity,
			selected,
			probes,
			flags,
			mode,
			camera,
			start,
			end,
			speed,
			loop,
			blend,
			limits: group.limits,
			groups,
			current,
			curves,
			extras,
			folders: new Map(project.folders),
		};
	} catch (e) {
		for (const root of owned) dispose(root);
		throw e;
	} finally {
		if (validation) dispose(validation.root);
	}
	async function createHumanForValidation() {
		validation ??= await createHuman(signal);
		return validation;
	}
}
