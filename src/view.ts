import { jointBounds } from "./limits";
import { ghost } from "./studio/ghost";
import { chainFor, solve } from "./studio/ik";
import { preservePose } from "./studio/quality";
import { startVideo } from "./studio/video";

import { centerOfMass, marker } from "./inertia";
import * as T from "three";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import { dispose, pose } from "./robot";
import type { Change } from "./motion/editor";

import {
	axisDirs,
	axisVector,
	castProbe,
	type AxisDir,
	type Probe,
} from "./probe";
import {
	applyContactVisuals,
	DEFAULT_NEAR_CM,
	detectContacts,
} from "./contact";
export * from "./scene";
import { point, apply, type Stage, type Item, type Mark } from "./scene";
export function viewer(
	el: HTMLElement,
	actions: {
		orbitOnly?: boolean;
		select: (x?: Item) => void;
		mark: (m: Mark) => void;
		drag: (x: Item, ops: Change[], finish: boolean) => void;
		placeProbe?: (m: Mark) => void;
		updateProbe?: (patch: Partial<Probe>) => void;
	},
) {
	const renderer = new T.WebGLRenderer({ alpha: true, antialias: true });
	renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
	renderer.shadowMap.enabled = true;
	renderer.shadowMap.type = T.PCFSoftShadowMap;
	const canvas = renderer.domElement;
	el.append(canvas);
	const scene = new T.Scene(),
		camera = new T.PerspectiveCamera(34, 1, 0.005, 1000);
	camera.up.set(0, 0, 1);
	const controls = new OrbitControls(camera, canvas);
	controls.minDistance = 0.035;
	controls.maxDistance = 250;
	const points: number[] = [];
	for (let i = -40; i <= 40; i++)
		for (let j = -40; j < 40; j++)
			points.push(i, j, 0, i, j + 1, 0, j, i, 0, j + 1, i, 0);
	const geometry = new T.BufferGeometry();
	geometry.setAttribute("position", new T.Float32BufferAttribute(points, 3));
	const grid = new T.LineSegments(
		geometry,
		new T.LineBasicMaterial({
			color: 0x9a9b9d,
			transparent: true,
			opacity: 0.5,
		}),
	);
	grid.scale.setScalar(0.25);
	const fog = new T.FogExp2(
		getComputedStyle(el).getPropertyValue("--viewport").trim(),
		0.143,
	);
	scene.fog = fog;
	const sun = new T.DirectionalLight(0xfff4e5, 3.15);
	sun.position.set(3, -4, 6);
	sun.castShadow = true;
	sun.shadow.mapSize.set(1024, 1024);
	sun.shadow.normalBias = 0.004;
	const rim = new T.DirectionalLight(0xf3f6ff, 2.25);
	rim.position.set(-3, 4, 4);
	const floor = new T.Mesh(
		new T.PlaneGeometry(80, 80),
		new T.ShadowMaterial({ opacity: 0.29, depthWrite: false }),
	);
	floor.receiveShadow = true;
	floor.position.z = -0.002;
	const axes = new T.AxesHelper(0.32);
	const sky = new T.HemisphereLight(0xfffdf9, 0xc4c3c1, 2.1);
	sky.position.set(0, 0, 1);
	const group = new T.Group();
	const balance = marker(0.027, 0xffd04e);
	balance.renderOrder = 99;
	scene.add(balance);
	const line = new T.Line(
		new T.BufferGeometry().setFromPoints([new T.Vector3(), new T.Vector3()]),
		new T.LineBasicMaterial({ color: 0xffb452, depthTest: false }),
	);
	const dots = [0, 1].map(
		() =>
			new T.Mesh(
				new T.SphereGeometry(0.014),
				new T.MeshBasicMaterial({ color: 0xffc351, depthTest: false }),
			),
	);
	for (const o of [line, ...dots]) {
		o.visible = false;
		o.renderOrder = 100;
	}
	const tag = document.createElement("span");
	tag.className = "distance";
	tag.hidden = true;
	el.append(tag);
	const probeTag = document.createElement("span");
	probeTag.className = "distance probe-distance";
	probeTag.hidden = true;
	el.append(probeTag);
	const contactLegend = document.createElement("div");
	contactLegend.className = "contact-legend";
	contactLegend.hidden = true;
	const counts = document.createElement("span");
	counts.className = "contact-counts";
	const threshold = document.createElement("input");
	threshold.type = "number";
	threshold.min = "0";
	threshold.step = "any";
	let nearCm = DEFAULT_NEAR_CM;
	threshold.value = String(nearCm);
	threshold.oninput = () => {
		const value = threshold.valueAsNumber;
		if (!Number.isFinite(value) || value < 0) return;
		nearCm = value;
		if (state) update(state);
	};
	threshold.onblur = () => {
		threshold.value = String(nearCm);
	};
	const unit = document.createElement("label");
	unit.className = "near-distance";
	unit.append("≤", threshold, "cm");
	const assembly = document.createElement("label");
	assembly.className = "contact-assembly";
	const ignoreAssembly = document.createElement("input");
	ignoreAssembly.type = "checkbox";
	ignoreAssembly.checked = true;
	ignoreAssembly.onchange = () => {
		if (state) update(state);
	};
	const caption = document.createTextNode("");
	assembly.append(ignoreAssembly, caption);
	contactLegend.append(counts, unit, assembly);
	el.append(contactLegend);
	const contactMarkers = new T.Group();

	// Spatial dashed coordinate frame + interactive 3D rotation rings + active ray
	const probeRoot = new T.Group();
	probeRoot.visible = false;
	const probePickables: T.Object3D[] = [];
	const probeOriginDot = new T.Mesh(
		new T.SphereGeometry(0.015),
		new T.MeshBasicMaterial({ color: 0xffffff, depthTest: false }),
	);
	probeOriginDot.renderOrder = 104;
	probeRoot.add(probeOriginDot);

	const axisColors: Record<"X" | "Y" | "Z", number> = {
		X: 0xff6e6e,
		Y: 0x6ee787,
		Z: 0x74b9ff,
	};
	const axisLines = new Map<AxisDir, T.Line>();
	const axisLen = 0.34;
	const pickMat = new T.MeshBasicMaterial({
		transparent: true,
		opacity: 0,
		depthWrite: false,
		depthTest: false,
	});
	for (const dir of axisDirs) {
		const v = axisVector(dir);
		const color = axisColors[dir[1] as "X" | "Y" | "Z"];
		const positive = dir[0] === "+";
		const end = v.clone().multiplyScalar(axisLen);
		const geo = new T.BufferGeometry().setFromPoints([new T.Vector3(), end]);
		const mat = new T.LineDashedMaterial({
			color,
			dashSize: 0.032,
			gapSize: 0.02,
			depthTest: false,
			transparent: true,
			opacity: positive ? 0.95 : 0.55,
		});
		const axLine = new T.Line(geo, mat);
		axLine.computeLineDistances();
		axLine.renderOrder = 102;
		probeRoot.add(axLine);
		axisLines.set(dir, axLine);

		const tip = new T.Mesh(
			positive
				? new T.ConeGeometry(0.014, 0.04, 10)
				: new T.SphereGeometry(0.009, 8, 8),
			new T.MeshBasicMaterial({
				color,
				depthTest: false,
				transparent: true,
				opacity: positive ? 0.95 : 0.65,
			}),
		);
		tip.position.copy(end);
		if (positive) tip.quaternion.setFromUnitVectors(new T.Vector3(0, 1, 0), v);
		tip.renderOrder = 103;
		tip.userData.probeDir = dir;
		probeRoot.add(tip);
		probePickables.push(tip);

		const hitCyl = new T.Mesh(
			new T.CylinderGeometry(0.016, 0.016, axisLen - 0.04, 8),
			pickMat,
		);
		hitCyl.position.copy(v).multiplyScalar(axisLen * 0.52);
		hitCyl.quaternion.setFromUnitVectors(new T.Vector3(0, 1, 0), v);
		hitCyl.userData.probeDir = dir;
		probeRoot.add(hitCyl);
		probePickables.push(hitCyl);
	}
	const ringSpecs: {
		axis: "x" | "y" | "z";
		color: number;
		rot: [number, number, number];
	}[] = [
		{ axis: "x", color: axisColors.X, rot: [0, Math.PI / 2, 0] },
		{ axis: "y", color: axisColors.Y, rot: [Math.PI / 2, 0, 0] },
		{ axis: "z", color: axisColors.Z, rot: [0, 0, 0] },
	];
	for (const r of ringSpecs) {
		const ring = new T.Mesh(
			new T.TorusGeometry(0.16, 0.0038, 8, 48),
			new T.MeshBasicMaterial({
				color: r.color,
				depthTest: false,
				transparent: true,
				opacity: 0.7,
			}),
		);
		ring.rotation.set(...r.rot);
		ring.renderOrder = 101;
		probeRoot.add(ring);

		const ringHit = new T.Mesh(
			new T.TorusGeometry(0.16, 0.018, 8, 32),
			pickMat,
		);
		ringHit.rotation.set(...r.rot);
		ringHit.userData.probeRing = r.axis;
		probeRoot.add(ringHit);
		probePickables.push(ringHit);
	}
	const probeRayLine = new T.Line(
		new T.BufferGeometry().setFromPoints([new T.Vector3(), new T.Vector3()]),
		new T.LineDashedMaterial({
			color: 0xffca57,
			dashSize: 0.042,
			gapSize: 0.022,
			depthTest: false,
		}),
	);
	probeRayLine.visible = false;
	probeRayLine.renderOrder = 103;
	const probeHitDot = new T.Mesh(
		new T.SphereGeometry(0.016),
		new T.MeshBasicMaterial({ color: 0xff6b6b, depthTest: false }),
	);
	probeHitDot.visible = false;
	probeHitDot.renderOrder = 105;
	const probeLabelAnchor = new T.Vector3();

	const path = new T.Line(
		new T.BufferGeometry(),
		new T.LineBasicMaterial({ color: 0x92c5ef, fog: false }),
	);
	scene.add(
		group,
		grid,
		axes,
		sky,
		sun,
		rim,
		floor,
		line,
		...dots,
		path,
		probeRoot,
		probeRayLine,
		probeHitDot,
		contactMarkers,
	);
	let state: Stage | undefined;
	const echoes = new Map<number, ReturnType<typeof ghost>>();
	let overlay: ReturnType<typeof ghost> | undefined;
	let video: ReturnType<typeof startVideo> | undefined;
	const splitCamera = new T.PerspectiveCamera();
	const rightCamera = new T.PerspectiveCamera();
	const splitOrigin = new T.Vector3();
	const viewportSize = new T.Vector2();
	function drawSplit() {
		const { x: w, y: h } = renderer.getSize(viewportSize);
		const half = Math.floor(w / 2);
		splitCamera.copy(camera);
		splitCamera.aspect = half / h;
		splitCamera.zoom *= Math.min(0.88, splitCamera.aspect / 0.78);
		splitCamera.updateProjectionMatrix();
		// Keep both walks in frame without changing the user's orbit or the error metrics.
		if (state?.splitTrack && state.mode !== "Follow") {
			splitCamera.position.x += state.row[0] - splitOrigin.x;
			splitCamera.position.y += state.row[1] - splitOrigin.y;
		}
		rightCamera.copy(splitCamera);
		if (state?.splitTrack && state.reference) {
			rightCamera.position.x += state.reference[0] - state.row[0];
			rightCamera.position.y += state.reference[1] - state.row[1];
		}
		// Both passes share lights, floor and orbit. Only the left pass owns interactive helpers.
		const currentOnly = [
			group,
			balance,
			line,
			...dots,
			path,
			probeRoot,
			probeRayLine,
			probeHitDot,
			contactMarkers,
			...Array.from(echoes.values(), (e) => e.root),
		].filter((o) => o.visible);
		renderer.setScissorTest(true);
		try {
			if (overlay) overlay.root.visible = false;
			renderer.setScissor(0, 0, half, h);
			renderer.setViewport(0, 0, half, h);
			renderer.render(scene, splitCamera);
			for (const obj of currentOnly) obj.visible = false;
			if (overlay) overlay.root.visible = true;
			renderer.setScissor(half, 0, w - half, h);
			renderer.setViewport(half, 0, w - half, h);
			renderer.render(scene, rightCamera);
		} finally {
			if (overlay) overlay.root.visible = true;
			for (const obj of currentOnly) obj.visible = true;
			renderer.setScissorTest(false);
			renderer.setViewport(0, 0, w, h);
		}
	}
	const draw = () => {
		if (state?.split) drawSplit();
		else renderer.render(scene, camera);
		const projection = state?.split ? splitCamera : camera;
		const xScale = state?.split ? 25 : 50;
		video?.frame();
		if (line.visible) {
			const ndc = dots[0].position
				.clone()
				.lerp(dots[1].position, 0.5)
				.project(projection);
			tag.style.left = `${(1 + ndc.x) * xScale}%`;
			tag.style.top = `${(1 - ndc.y) * 50}%`;
		}
		if (!probeTag.hidden) {
			const ndc = probeLabelAnchor.clone().project(projection);
			probeTag.style.left = `${(1 + ndc.x) * xScale}%`;
			probeTag.style.top = `${(1 - ndc.y) * 50}%`;
		}
	};
	function focus(item?: Item) {
		if (el.clientHeight && el.clientWidth)
			camera.aspect = el.clientWidth / el.clientHeight;
		const box = new T.Box3();
		for (const o of item ? [item] : state?.items || [])
			box.expandByObject(o.geometry);
		const pair = !item && state?.split && state.referenceRobot !== state.robot;
		if (pair && state?.reference && overlay) {
			// Express the right model in left viewport coordinates before fitting both at one scale.
			const bounds = new T.Box3();
			overlay.root.traverseVisible((part) => {
				if (part instanceof T.Mesh) bounds.expandByObject(part);
			});
			if (state.splitTrack)
				bounds.translate(
					new T.Vector3(
						state.row[0] - state.reference[0],
						state.row[1] - state.reference[1],
						0,
					),
				);
			box.union(bounds);
		}
		const center = box.isEmpty()
			? new T.Vector3(0, 0, 0.55)
			: box.getCenter(new T.Vector3());
		const size = box.getSize(new T.Vector3());
		const radius = box.isEmpty()
			? 1.5
			: Math.max(0.12, size.z, Math.hypot(size.x, size.y));
		// Frame a short walk from the side so its travel stays visible without camera tracking.
		let distance = (radius * (pair ? 2.48 : 2.22)) / Math.min(1, camera.aspect);
		const direction = new T.Vector3(1, -0.64, 0.36);
		if (
			!item &&
			state?.robot &&
			state.mode !== "Follow" &&
			state.clip.rows.length > 1
		) {
			const pathBox = new T.Box3();
			const pos = new T.Vector3();
			for (const r of state.clip.rows) pathBox.expandByPoint(pos.fromArray(r));
			const travel = pathBox.getSize(pos);
			const span = Math.hypot(travel.x, travel.y);
			if (span > radius * 0.4 && span < radius * 2.8) {
				if (travel.x >= travel.y) direction.set(0.23, -1, 0.23);
				if (!state.splitTrack) {
					const mid = pathBox.getCenter(pos);
					center.x = mid.x;
					center.y = mid.y;
					distance = Math.max(
						distance,
						((span + 0.55 * radius) * 1.91) / camera.aspect,
					);
				}
			}
		}
		controls.target.copy(center);
		if (state?.splitTrack) splitOrigin.fromArray(state.row);
		fog.density = Math.min(0.143, 0.25 / radius);
		controls.maxDistance = Math.max(250, radius * 8);
		camera.far = Math.max(1000, radius * 10);
		camera.updateProjectionMatrix();
		camera.position
			.copy(direction)
			.normalize()
			.multiplyScalar(distance)
			.add(center);
		controls.update();
		draw();
	}
	function resize() {
		if (!el.clientHeight || !el.clientWidth) return;
		camera.aspect = el.clientWidth / el.clientHeight;
		camera.updateProjectionMatrix();
		renderer.setSize(el.clientWidth, el.clientHeight);
		draw();
	}
	const observer = new ResizeObserver(resize);
	resize();
	focus();
	observer.observe(el);
	controls.addEventListener("change", draw);
	const ray = new T.Raycaster();
	function cast(e: PointerEvent) {
		const r = canvas.getBoundingClientRect();
		const width = state?.split ? Math.floor(r.width / 2) : r.width;
		ray.setFromCamera(
			new T.Vector2(
				(2 * (e.clientX - r.left)) / width - 1,
				1 - (2 * (e.clientY - r.top)) / r.height,
			),
			state?.split ? splitCamera : camera,
		);
	}
	let active: ((e: PointerEvent, finish: boolean) => void) | undefined;
	let pendingSelect: { x: number; y: number; item: Item } | undefined;
	canvas.addEventListener(
		"pointerdown",
		(e) => {
			pendingSelect = undefined;
			const s = state;
			if (
				!s ||
				(s.split && e.offsetX >= Math.floor(canvas.clientWidth / 2)) ||
				e.button !== 0 ||
				actions.orbitOnly ||
				(s.measure === "off" &&
					!s.probe &&
					!s.poseLocked &&
					s.mode !== "Locked" &&
					!s.ik &&
					s.flags.includes("Orbit drag"))
			)
				return;
			cast(e);
			const projection = s.split ? splitCamera : camera;
			const width = s.split
				? Math.floor(canvas.clientWidth / 2)
				: canvas.clientWidth;
			// First check interactive 3D spatial coordinate gizmo (rings & axis directions).
			if (probeRoot.visible && s.probe && s.measure !== "points") {
				const probeHit = ray.intersectObjects(probePickables, false)[0];
				if (probeHit) {
					e.stopImmediatePropagation();
					const ringAxis = probeHit.object.userData.probeRing as
						| "x"
						| "y"
						| "z"
						| undefined;
					if (ringAxis) {
						const startRot = [...s.probe.rotation] as [number, number, number];
						const startLocalQuat = new T.Quaternion().setFromEuler(
							new T.Euler(startRot[0], startRot[1], startRot[2], "ZYX"),
						);
						const localAxis =
							ringAxis === "x"
								? new T.Vector3(1, 0, 0)
								: ringAxis === "y"
									? new T.Vector3(0, 1, 0)
									: new T.Vector3(0, 0, 1);
						const worldAxis = localAxis
							.clone()
							.applyQuaternion(probeRoot.quaternion)
							.normalize();
						const camDir = camera.getWorldDirection(new T.Vector3());
						const sign = worldAxis.dot(camDir) >= 0 ? 1 : -1;
						const rect = canvas.getBoundingClientRect();
						const ndc = probeRoot.position.clone().project(projection);
						const cx = rect.left + (1 + ndc.x) * 0.5 * width;
						const cy = rect.top + (1 - ndc.y) * 0.5 * rect.height;
						const a0 = Math.atan2(e.clientY - cy, e.clientX - cx);
						canvas.setPointerCapture(e.pointerId);
						active = (p) => {
							const a1 = Math.atan2(p.clientY - cy, p.clientX - cx);
							const delta = new T.Quaternion().setFromAxisAngle(
								localAxis,
								(a1 - a0) * sign,
							);
							const nextQ = startLocalQuat.clone().multiply(delta).normalize();
							const nextE = new T.Euler().setFromQuaternion(nextQ, "ZYX");
							actions.updateProbe?.({
								rotation: [nextE.x, nextE.y, nextE.z],
							});
						};
						return;
					}
					const dir = probeHit.object.userData.probeDir as AxisDir | undefined;
					if (dir) {
						actions.updateProbe?.({ dir });
						return;
					}
				}
			}
			if (
				s.measure === "off" &&
				s.mode !== "Locked" &&
				!s.ik &&
				s.flags.includes("Orbit drag")
			)
				return;
			const hit = ray.intersectObjects(group.children, true).find((h) => {
				if (!(h.object instanceof T.Mesh) || !h.object.userData.owner)
					return false;
				let o: T.Object3D | null = h.object;
				while (o) {
					if (!o.visible) return false;
					o = o.parent;
				}
				return true;
			});
			if (!hit) {
				if (s.measure !== "off") {
					const p = ray.ray.intersectPlane(
						new T.Plane(new T.Vector3(0, 0, 1)),
						new T.Vector3(),
					);
					if (p) {
						if (s.measure === "points") actions.mark({ local: p });
						else actions.placeProbe?.({ local: p });
						e.stopImmediatePropagation();
					}
				}
				return;
			}
			const item = hit.object.userData.owner as Item;
			// When pose drag is locked during motion inspection, allow click-to-select
			// while letting drags pass through to OrbitControls without moving the robot.
			if (
				s.measure === "off" &&
				s.poseLocked &&
				(item.link || item.index >= 0)
			) {
				pendingSelect = { x: e.clientX, y: e.clientY, item };
				return;
			}
			e.stopImmediatePropagation();
			if (s.measure === "points") {
				actions.mark({
					item,
					local: item.body.worldToLocal(hit.point.clone()),
				});
				return;
			}
			if (s.measure === "ray") {
				actions.placeProbe?.({
					item,
					local: item.body.worldToLocal(hit.point.clone()),
				});
				return;
			}
			actions.select(item);
			if (s.ik && item.link && s.robot && !e.altKey) {
				const robot = s.robot;
				const effector =
					hit.object instanceof T.SkinnedMesh
						? robot.links.reduce(
								(best, l) =>
									l.node
										.getWorldPosition(new T.Vector3())
										.distanceToSquared(hit.point) <
									best.node
										.getWorldPosition(new T.Vector3())
										.distanceToSquared(hit.point)
										? l
										: best,
								item.link,
							)
						: item.link;
				const chain = chainFor(robot, effector);
				if (chain.length) {
					const local = effector.node.worldToLocal(hit.point.clone());
					const plane = new T.Plane().setFromNormalAndCoplanarPoint(
						e.shiftKey
							? new T.Vector3(0, 0, 1)
							: camera.getWorldDirection(new T.Vector3()),
						hit.point,
					);
					const initial = s.row;
					canvas.setPointerCapture(e.pointerId);
					active = (pointer, finish) => {
						cast(pointer);
						const point =
							ray.ray.intersectPlane(plane, new T.Vector3()) ?? hit.point;
						const restore = preservePose(robot);
						try {
							const { row } = solve(
								robot,
								initial,
								effector,
								[local],
								[point],
								20,
								s.limits,
							);
							actions.drag(
								item,
								chain.map((j) => ({
									index: j.index,
									value: row[j.index],
									...jointBounds(robot, j, s.limits),
									continuous: j.type === "continuous",
								})),
								finish,
							);
						} finally {
							restore();
						}
					};
					return;
				}
			}
			let owner = item;
			while (owner.link?.parent && (owner.index < 0 || e.altKey)) {
				const parent = owner.link.parent;
				const ancestor = s.items.find((o) => o.link?.name === parent);
				if (!ancestor) break;
				owner = ancestor;
			}
			const joint = owner.link && owner.index >= 0 ? owner.link : undefined;
			const start = joint ? s.row[joint.index] : 0;
			const offset = owner.link ? 0 : owner.index;
			const pos =
				owner.link && s.robot
					? s.robot.root.position.clone()
					: owner.body.position.clone();
			const x = e.clientX,
				y = e.clientY;
			const plane = new T.Plane().setFromNormalAndCoplanarPoint(
				e.shiftKey
					? camera.getWorldDirection(new T.Vector3())
					: new T.Vector3(0, 0, 1),
				hit.point,
			);
			let moved = false;
			// Project a small physical motion into the viewport to derive a screen-space drag axis.
			const gain = new T.Vector2(0.009, -0.009);
			if (joint) {
				const axis = joint.axis
					.clone()
					.transformDirection(joint.node.matrixWorld);
				const lever = hit.point
					.clone()
					.sub(joint.node.getWorldPosition(new T.Vector3()));
				const tangent = joint.type === "prismatic" ? axis : axis.cross(lever);
				const origin = hit.point.clone().project(projection);
				const delta = hit.point
					.clone()
					.addScaledVector(tangent, 0.01)
					.project(projection)
					.sub(origin);
				const direction = new T.Vector2(
					delta.x * width,
					-delta.y * el.clientHeight,
				).multiplyScalar(50);
				if (direction.length() > 5)
					gain
						.copy(direction)
						.normalize()
						.multiplyScalar(1 / Math.max(75, direction.length()));
				else if (joint.type === "prismatic") gain.multiplyScalar(0.2);
			}
			canvas.setPointerCapture(e.pointerId);
			active = (p, finish) => {
				const dx = p.clientX - x,
					dy = p.clientY - y;
				if (!moved && Math.hypot(dx, dy) < 2) return;
				if (!moved && owner !== item) actions.select(owner);
				moved = true;
				if (joint) {
					actions.drag(
						owner,
						[
							{
								index: joint.index,
								value: start + dx * gain.x + dy * gain.y,
								...jointBounds(s.robot, joint, s.limits),
							},
						],
						finish,
					);
				} else {
					cast(p);
					const delta =
						ray.ray.intersectPlane(plane, new T.Vector3())?.sub(hit.point) ||
						new T.Vector3();
					const v = pos.clone().add(delta);
					if (e.shiftKey) v.set(pos.x, pos.y, v.z);
					actions.drag(
						owner,
						v.toArray().map((value, i) => ({ index: offset + i, value })),
						finish,
					);
				}
			};
		},
		true,
	);
	canvas.addEventListener("pointermove", (e) => active?.(e, false));
	function end(e: PointerEvent) {
		if (pendingSelect) {
			if (
				Math.hypot(e.clientX - pendingSelect.x, e.clientY - pendingSelect.y) < 4
			)
				actions.select(pendingSelect.item);
			pendingSelect = undefined;
		}
		active?.(e, true);
		active = undefined;
	}
	canvas.addEventListener("pointerup", end);
	canvas.addEventListener("pointercancel", end);

	// Isaac Lab / Omniverse style smooth keyboard camera navigation:
	// WASD/QE move (Shift for boost), IJKL or Shift+Arrows orbit, +/- zoom.
	const held = new Set<string>();
	let navRaf = 0;
	let navLast = 0;
	const worldUp = new T.Vector3(0, 0, 1);
	const navFwd = new T.Vector3();
	const navRight = new T.Vector3();
	const navMove = new T.Vector3();
	const navOffset = new T.Vector3();
	const navQuat = new T.Quaternion();
	const navKeys = new Set([
		"KeyW",
		"KeyA",
		"KeyS",
		"KeyD",
		"KeyQ",
		"KeyE",
		"KeyI",
		"KeyJ",
		"KeyK",
		"KeyL",
		"Equal",
		"Minus",
		"NumpadAdd",
		"NumpadSubtract",
		"ArrowUp",
		"ArrowDown",
		"ArrowLeft",
		"ArrowRight",
	]);
	let shiftDown = false;
	const canNav = () =>
		!actions.orbitOnly &&
		!!state &&
		state.mode !== "Locked" &&
		!document.querySelector(".shade");
	function stopNav() {
		held.clear();
		shiftDown = false;
		if (navRaf) {
			cancelAnimationFrame(navRaf);
			navRaf = 0;
		}
	}
	function navStep(now: number) {
		navRaf = 0;
		if (!held.size || !canNav()) {
			held.clear();
			return;
		}
		const dt = Math.min(0.05, Math.max(0.001, (now - navLast) / 1000));
		navLast = now;
		const dist = camera.position.distanceTo(controls.target);
		const speed = Math.max(0.45, dist * 0.9) * (shiftDown ? 2.5 : 1);

		// 1. Translation (W/S forward/back, A/D left/right, E/Q up/down)
		camera.getWorldDirection(navFwd);
		navRight.crossVectors(navFwd, worldUp);
		if (navRight.lengthSq() < 1e-6) navRight.set(1, 0, 0);
		else navRight.normalize();
		navMove.set(0, 0, 0);
		if (held.has("KeyW")) navMove.add(navFwd);
		if (held.has("KeyS")) navMove.sub(navFwd);
		if (held.has("KeyD")) navMove.add(navRight);
		if (held.has("KeyA")) navMove.sub(navRight);
		if (held.has("KeyE")) navMove.add(worldUp);
		if (held.has("KeyQ")) navMove.sub(worldUp);
		let moved = false;
		if (navMove.lengthSq() > 0) {
			navMove.normalize().multiplyScalar(speed * dt);
			camera.position.add(navMove);
			controls.target.add(navMove);
			moved = true;
		}

		// 2. Orbit rotation (IJKL or Shift + Arrow keys)
		const yaw =
			(held.has("KeyJ") || (shiftDown && held.has("ArrowLeft")) ? 1 : 0) -
			(held.has("KeyL") || (shiftDown && held.has("ArrowRight")) ? 1 : 0);
		const pitch =
			(held.has("KeyI") || (shiftDown && held.has("ArrowUp")) ? 1 : 0) -
			(held.has("KeyK") || (shiftDown && held.has("ArrowDown")) ? 1 : 0);
		const zoom =
			(held.has("Equal") || held.has("NumpadAdd") ? 1 : 0) -
			(held.has("Minus") || held.has("NumpadSubtract") ? 1 : 0);

		if (yaw || pitch || zoom) {
			navOffset.copy(camera.position).sub(controls.target);
			const rotSpeed = 1.65 * dt;
			if (yaw) {
				navQuat.setFromAxisAngle(worldUp, yaw * rotSpeed);
				navOffset.applyQuaternion(navQuat);
			}
			if (pitch) {
				const r = navOffset.length();
				const curPolar = Math.acos(
					Math.max(-1, Math.min(1, navOffset.z / (r || 1))),
				);
				const nextPolar = Math.max(
					0.06,
					Math.min(Math.PI - 0.06, curPolar - pitch * rotSpeed),
				);
				const dPitch = curPolar - nextPolar;
				if (Math.abs(dPitch) > 1e-6) {
					const horizRight = new T.Vector3(-navOffset.y, navOffset.x, 0);
					if (horizRight.lengthSq() > 1e-6) {
						horizRight.normalize();
						navQuat.setFromAxisAngle(horizRight, -dPitch);
						navOffset.applyQuaternion(navQuat);
					}
				}
			}
			if (zoom) {
				const curLen = navOffset.length();
				const nextLen = Math.max(
					controls.minDistance,
					Math.min(controls.maxDistance, curLen * Math.exp(-zoom * 1.6 * dt)),
				);
				navOffset.setLength(nextLen);
			}
			camera.position.copy(controls.target).add(navOffset);
			moved = true;
		}
		if (moved) {
			controls.update();
			draw();
		}
		navRaf = requestAnimationFrame(navStep);
	}
	function onKeyDown(e: KeyboardEvent) {
		shiftDown = e.shiftKey;
		if (
			e.ctrlKey ||
			e.metaKey ||
			e.altKey ||
			!canNav() ||
			e.target instanceof HTMLInputElement ||
			e.target instanceof HTMLSelectElement ||
			e.target instanceof HTMLTextAreaElement ||
			(e.target instanceof HTMLElement && e.target.isContentEditable)
		)
			return;
		if (!navKeys.has(e.code)) return;
		if (
			(e.code === "ArrowLeft" ||
				e.code === "ArrowRight" ||
				e.code === "ArrowUp" ||
				e.code === "ArrowDown") &&
			!e.shiftKey
		)
			return;
		e.preventDefault();
		held.add(e.code);
		if (!navRaf) {
			navLast = performance.now();
			navRaf = requestAnimationFrame(navStep);
		}
	}
	function onKeyUp(e: KeyboardEvent) {
		shiftDown = e.shiftKey;
		held.delete(e.code);
		if (!held.size && navRaf) {
			cancelAnimationFrame(navRaf);
			navRaf = 0;
		}
	}
	if (!actions.orbitOnly) {
		window.addEventListener("keydown", onKeyDown);
		window.addEventListener("keyup", onKeyUp);
		window.addEventListener("blur", stopNav);
	}
	const previous = new T.Vector3();
	function update(s: Stage) {
		const prev = state;
		state = s;
		if (s.splitTrack && (!prev?.splitTrack || prev.mode !== s.mode))
			splitOrigin.copy(controls.target);
		const settings = s.ghosts;
		if (prev?.robot !== s.robot || prev?.ghosts !== settings) {
			for (const echo of echoes.values()) echo.dispose();
			echoes.clear();
		}
		if (
			settings &&
			s.robot &&
			(prev?.frame !== s.frame || prev?.clip !== s.clip || !echoes.size)
		) {
			for (let i = -settings.count; i <= settings.count; i++) {
				if (
					!i ||
					(i < 0 && settings.direction === "future") ||
					(i > 0 && settings.direction === "past")
				)
					continue;
				const row = s.clip.rows[(s.frame ?? 0) + i * settings.step];
				let echo = echoes.get(i);
				if (!row) {
					if (echo) echo.root.visible = false;
					continue;
				}
				if (!echo) {
					echo = ghost(s.robot, settings, i);
					echoes.set(i, echo);
					scene.add(echo.root);
				}
				echo.root.visible = true;
				echo.update(row);
			}
		}
		if (
			overlay &&
			(prev?.referenceRobot !== s.referenceRobot ||
				prev?.split !== s.split ||
				!s.reference)
		) {
			overlay.dispose();
			overlay = undefined;
		}
		if (s.reference && s.referenceRobot) {
			if (!overlay) {
				overlay = ghost(s.referenceRobot, undefined, 0, s.split);
				scene.add(overlay.root);
			}
			overlay.update(s.reference);
		}
		const has = (n: string) => s.flags.includes(n);
		const changed = prev?.items !== s.items;
		if (changed) {
			group.clear();
			if (s.robot) group.add(s.robot.root);
			for (const item of s.items) if (!item.link) group.add(item.body);
		}
		if (changed || s.flags !== prev?.flags || prev?.selected !== s.selected) {
			grid.visible = has("Grid");
			axes.visible = has("Axes");
			sun.castShadow = has("Shadows");
			floor.visible = has("Shadows");
			renderer.shadowMap.enabled = has("Shadows");
			for (const item of s.items) {
				const l = item.link;
				if (item.source) item.body.visible = has("Meshes");
				if (l) {
					l.frame.visible = has("Frames");
					l.arrow.visible = has("Joints") && l.index >= 0;
					l.collision.visible = has("Collision");
					for (const part of l.visual.children)
						part.visible =
							has("Visual") && (!part.userData.meshPath || has("Meshes"));
					if (l.inertial) {
						l.inertial.center.visible = has("Centers");
						if (l.inertial.shape) l.inertial.shape.visible = has("Inertia");
					}
				}
				for (const obj of [item.geometry, l?.collision])
					obj?.traverse((o) => {
						if (o instanceof T.Mesh) {
							o.userData.owner = item;
							for (const m of [o.material].flat()) {
								// Keep model colors stable as the grid fades into the distance.
								m.fog = false;
								if (obj !== item.geometry) continue;
								m.wireframe = has("Wire");
								if (m.emissive)
									m.emissive.setHex(item === s.selected ? 0x163962 : 0);
							}
						}
					});
			}
		}
		const com =
			s.robot && has("Centers") ? centerOfMass(s.robot.inertials) : undefined;
		balance.visible = !!com;
		if (com) balance.position.copy(com);
		if (s.robot) {
			const now = s.robot.root.position;
			if (s.mode === "Follow" && !changed) {
				const shift = now.clone().sub(previous);
				camera.position.add(shift);
				controls.target.add(shift);
			}
			previous.copy(now);
		}
		controls.enabled = s.mode !== "Locked";
		path.visible = has("Trail") && s.clip.rows.length > 1;
		if (
			path.visible &&
			(prev?.clip !== s.clip ||
				prev.selected !== s.selected ||
				prev.flags !== s.flags)
		) {
			const k =
				s.selected && !s.selected.link && s.selected.index >= 0
					? s.selected.index
					: 0;
			path.geometry.dispose();
			const count = Math.min(1500, s.clip.rows.length);
			const samples = Array.from({ length: count }, (_, i) => {
				const r =
					s.clip.rows[Math.round((i * (s.clip.rows.length - 1)) / (count - 1))];
				if (s.selected?.link && s.robot) {
					pose(s.robot, r);
					return s.selected.body.getWorldPosition(new T.Vector3());
				}
				return new T.Vector3().fromArray(r, k);
			});
			apply(s);
			path.geometry = new T.BufferGeometry().setFromPoints(samples);
		}
		dots.forEach((o, i) => {
			o.visible = !!s.marks[i];
			if (o.visible) o.position.copy(point(s.marks[i]));
		});
		line.visible = s.marks.length === 2;
		tag.hidden = !line.visible;
		if (line.visible) {
			line.geometry.setFromPoints(dots.map((d) => d.position));
			line.frustumCulled = false;
			tag.textContent = `${dots[0].position.distanceTo(dots[1].position).toFixed(4)} m`;
		}
		if (s.probe) {
			const res = castProbe(s.probe, s.items);
			probeRoot.visible = true;
			probeRoot.position.copy(res.origin);
			probeRoot.quaternion.copy(res.basis);
			probeRoot.updateMatrixWorld(true);
			for (const [dir, ax] of axisLines) {
				const mat = ax.material as T.LineDashedMaterial;
				mat.opacity = dir === s.probe.dir ? 1 : dir[0] === "+" ? 0.72 : 0.35;
			}
			const endPt = res.hit
				? res.hit.point
				: res.origin.clone().addScaledVector(res.direction, 2.0);
			probeRayLine.visible = true;
			probeRayLine.geometry.setFromPoints([res.origin, endPt]);
			probeRayLine.computeLineDistances();
			probeRayLine.frustumCulled = false;
			probeHitDot.visible = !!res.hit;
			if (res.hit) probeHitDot.position.copy(res.hit.point);
			probeTag.hidden = false;
			probeLabelAnchor.copy(res.origin).lerp(endPt, res.hit ? 0.5 : 0.28);
			probeTag.textContent = res.hit
				? `${res.hit.distance.toFixed(4)} m · ${res.hit.target === "Ground" && s.lang === "zh" ? "地面" : res.hit.target}`
				: `${s.probe.dir} · ${s.lang === "zh" ? "无交点" : "No hit"}`;
		} else {
			probeRoot.visible = false;
			probeRayLine.visible = false;
			probeHitDot.visible = false;
			probeTag.hidden = true;
		}
		const showContacts = has("Contacts");
		const prevContacts = prev?.flags.includes("Contacts") ?? false;
		if (showContacts) {
			const summary = detectContacts(
				s.robot,
				s.items,
				s.row,
				nearCm / 100,
				ignoreAssembly.checked,
			);
			applyContactVisuals(
				s.robot,
				s.items,
				s.selected,
				summary,
				contactMarkers,
			);
			contactLegend.hidden = false;
			const zh = s.lang === "zh";
			if (prev?.robot !== s.robot || !prevContacts)
				assembly.hidden =
					!s.robot || !!s.robot.root.getObjectByProperty("isSkinnedMesh", true);
			caption.data = zh ? "忽略正常装配间隙" : "Ignore assembly gaps";
			assembly.title = zh
				? "仅影响紫色预警。同一刚体和直接连接的组件不提示，附近组件上限 1–2 cm。"
				: "Purple warnings only. Skip rigid attachments and adjacent joints, cap nearby assemblies at 1–2 cm.";
			threshold.setAttribute(
				"aria-label",
				zh ? "过近阈值（厘米）" : "Proximity threshold (cm)",
			);
			unit.title = zh
				? "紫色预警距离（厘米），设为 0 关闭"
				: "Purple warning distance in cm. Set to 0 to disable.";
			counts.innerHTML =
				`<span class="c-dot c-ground"></span>${zh ? "地面" : "Ground"} <b>${summary.ground}</b>` +
				`<span class="c-dot c-object"></span>${zh ? "物体" : "Object"} <b>${summary.object}</b>` +
				`<span class="c-dot c-self"></span>${zh ? "自碰撞" : "Self"} <b>${summary.self}</b>` +
				`<span class="c-dot c-near"></span>${zh ? "过近" : "Near"} <b>${summary.near}</b>`;
		} else if (prevContacts || changed) {
			applyContactVisuals(
				s.robot,
				s.items,
				s.selected,
				undefined,
				contactMarkers,
			);
			contactLegend.hidden = true;
		}
		const pairChanged =
			s.split &&
			s.referenceRobot !== s.robot &&
			s.mode !== "Locked" &&
			(!prev?.split ||
				prev.referenceRobot !== s.referenceRobot ||
				prev.splitTrack !== s.splitTrack);
		if (
			changed ||
			pairChanged ||
			(prev?.mode !== s.mode && s.mode === "Follow")
		)
			focus();
		else draw();
	}
	return {
		getProximity() {
			return { nearCm, ignoreAssembly: ignoreAssembly.checked };
		},
		setProximity(options?: { nearCm: number; ignoreAssembly: boolean }) {
			nearCm = options?.nearCm ?? DEFAULT_NEAR_CM;
			threshold.value = String(nearCm);
			ignoreAssembly.checked = options?.ignoreAssembly ?? true;
		},
		getCamera() {
			return [...camera.position.toArray(), ...controls.target.toArray()];
		},
		setCamera(data: number[]) {
			if (data.length !== 6 || !data.every(Number.isFinite)) return;
			camera.position.fromArray(data);
			controls.target.fromArray(data, 3);
			controls.update();
			draw();
		},
		record(name: string, done: (err?: string) => void) {
			if (video) return;
			video = startVideo(canvas, name, (error) => {
				video = undefined;
				done(error);
			});
			draw();
		},
		stopRecording() {
			draw();
			video?.stop();
		},
		orient(side: string) {
			const dirs: Record<string, number[]> = {
				Front: [1, 0, 0],
				Back: [-1, 0, 0],
				Left: [0, 1, 0],
				Right: [0, -1, 0],
				Top: [0.00001, 0, 1],
				Bottom: [-0.00001, 0, -1],
			};
			const dist = camera.position.distanceTo(controls.target);
			camera.position
				.fromArray(dirs[side])
				.normalize()
				.multiplyScalar(dist)
				.add(controls.target);
			controls.update();
			draw();
		},
		focus,
		update,
		redraw: draw,
		dispose() {
			stopNav();
			if (!actions.orbitOnly) {
				window.removeEventListener("keydown", onKeyDown);
				window.removeEventListener("keyup", onKeyUp);
				window.removeEventListener("blur", stopNav);
			}
			video?.stop();
			overlay?.dispose();
			for (const echo of echoes.values()) echo.dispose();
			observer.disconnect();
			controls.dispose();
			dispose(scene);
			sun.shadow.dispose();
			renderer.dispose();
			el.replaceChildren();
		},
	};
}
