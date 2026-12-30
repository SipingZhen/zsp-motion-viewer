import {
	Box,
	ChevronDown,
	Focus,
	RotateCcw,
	Search,
	SlidersHorizontal,
	X,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { Box3, Mesh, Vector3 } from "three";
import { meshPattern } from "./files";
import { type Key, useLang } from "./i18n";
import { diagnostic } from "./i18n/diagnostics";
import { centerOfMass } from "./inertia";
import { jointBounds } from "./limits";
import { loadView } from "./loadView";
import { still } from "./motion";
import type { Change } from "./motion/editor";
import { dispose, mesh, type Robot } from "./robot";
import { type Item, type ModelView, object, type Stage } from "./scene";
import type { viewer } from "./view";

export const defaults = ["Grid", "Axes", "Visual", "Meshes", "Shadows"];
const toggles: [string, Key][] = [
	["Visual", "Visual geometry"],
	["Meshes", "Mesh files"],
	["Collision", "Collision"],
	["Wire", "Wireframe"],
	["Inertia", "Inertia"],
	["Centers", "Center of mass"],
	["Joints", "Joint axes"],
	["Frames", "Link frames"],
	["Grid", "Grid"],
	["Axes", "World axes"],
	["Shadows", "Shadows"],
	["Trail", "Trajectory"],
];
export function Display({
	stage,
	toggle,
	side,
}: {
	stage: ModelView;
	toggle: (s: string) => void;
	side?: string;
}) {
	const { t } = useLang();
	const [open, set] = useState(false);
	const anchor = useRef<HTMLButtonElement>(null);
	const menu = useRef<HTMLDivElement>(null);
	useEffect(() => {
		if (!open) return;
		function outside(e: PointerEvent) {
			if (
				e.target instanceof Node &&
				!anchor.current?.contains(e.target) &&
				!menu.current?.contains(e.target)
			)
				set(false);
		}
		function key(e: KeyboardEvent) {
			if (e.key === "Escape") {
				e.stopPropagation();
				set(false);
			}
		}
		document.addEventListener("pointerdown", outside);
		document.addEventListener("keydown", key);
		return () => {
			document.removeEventListener("pointerdown", outside);
			document.removeEventListener("keydown", key);
		};
	}, [open]);
	const robot = stage.robot,
		parts = robot?.inertials || [];
	const com = open ? centerOfMass(parts) : undefined;
	const inertiaCount = parts.filter((i) => i.shape).length;
	return (
		<>
			<button
				ref={anchor}
				aria-expanded={open}
				title={t("Display layers")}
				onClick={() => set(!open)}
			>
				<SlidersHorizontal />
				{side && <b className="display-side">{side}</b>}
				{t("Display")}
				<ChevronDown />
			</button>
			{open && (
				<div ref={menu} className="layers">
					<div className="layer-grid">
						{toggles.map(([id, titleKey]) => {
							const disabled =
								(id === "Meshes" &&
									!stage.items.some(
										(o) =>
											o.source ||
											o.link?.visual.children.some(
												(part) => part.userData.meshPath,
											),
									)) ||
								(id === "Centers" && !com) ||
								(id === "Inertia" && !inertiaCount) ||
								(!robot &&
									["Visual", "Collision", "Joints", "Frames"].includes(id)) ||
								(id === "Trail" && stage.clip.rows.length < 2);
							return (
								<label key={id}>
									<input
										type="checkbox"
										checked={stage.flags.includes(id) && !disabled}
										disabled={disabled}
										onChange={() => toggle(id)}
									/>
									{t(titleKey)}
								</label>
							);
						})}
					</div>
					{robot && (
						<div className="physics-note">
							{!com ? (
								t("No mass data in this model.")
							) : (
								<>
									<p>
										{parts.length} {t("links with mass")} ·{" "}
										{parts.reduce((sum, x) => sum + x.mass, 0).toFixed(3)} kg
									</p>
									{stage.flags.includes("Centers") && (
										<>
											<p>
												<span>{t("● Link")}</span>　
												<b>{t("● Combined XYZ · m")}</b>
											</p>
											<code>
												{com
													.toArray()
													.map((n) => n.toFixed(3))
													.join("  ")}
											</code>
										</>
									)}
									<p>
										{inertiaCount} {t("valid inertia ellipsoids")}
									</p>
								</>
							)}
						</div>
					)}
				</div>
			)}
		</>
	);
}
export function MeshList({
	robot,
	preview,
}: {
	robot: Robot;
	preview: (asset: Source) => void;
}) {
	const { t } = useLang();
	const paths = [...robot.files.keys()]
		.filter((p) => meshPattern.test(p))
		.sort();
	return paths.length > 0 ? (
		<details open className="mesh-list">
			<summary>
				{t("Mesh files")} <small>{paths.length}</small>
			</summary>
			<div>
				{paths.map((path) => (
					<button
						key={path}
						title={path}
						onClick={() => preview({ path, files: robot.files })}
					>
						<Box />
						<span>{path.split("/").pop()}</span>
						<Focus />
					</button>
				))}
			</div>
		</details>
	) : null;
}
export type Source = NonNullable<Item["source"]>;
export function MeshPreview({
	source,
	close,
}: {
	source: Source;
	close: () => void;
}) {
	const { t, lang } = useLang();
	const el = useRef<HTMLDivElement>(null);
	const world = useRef<ReturnType<typeof viewer> | null>(null);
	const [stats, setStats] = useState<
		{ triangles: number; size: string } | { error: string }
	>();
	const [wire, setWire] = useState(false);
	const stage = useRef<Stage | undefined>(undefined);
	useEffect(() => {
		let alive = true;
		async function open() {
			const { viewer } = await loadView();
			const geo = await mesh(source.files, source.path);
			if (!el.current || !alive) {
				dispose(geo);
				return;
			}
			const box = new Box3().setFromObject(geo, true),
				size = box.getSize(new Vector3());
			const item = object(source.path, geo);
			item.body.position.copy(box.getCenter(new Vector3())).negate();
			item.body.updateMatrixWorld();
			let triangles = 0;
			geo.traverse((x) => {
				if (x instanceof Mesh) {
					const pos = x.geometry.getAttribute("position");
					if (pos) triangles += (x.geometry.index?.count ?? pos.count) / 3;
				}
			});
			if (!triangles) {
				dispose(geo);
				throw Error("No triangles in this mesh");
			}
			let w: ReturnType<typeof viewer>;
			try {
				w = viewer(el.current, {
					orbitOnly: true,
					select: () => {},
					mark: () => {},
					drag: () => {},
				});
				world.current = w;
				const clip = still();
				stage.current = {
					items: [item],
					marks: [],
					flags: [],
					mode: "Orbit",
					clip,
					row: clip.rows[0],
					measure: "off",
				};
				w.update(stage.current);
			} catch (e) {
				if (!world.current) dispose(geo);
				throw e;
			}
			setStats({
				triangles,
				size: size
					.toArray()
					.map((n) => +n.toPrecision(4))
					.join(" × "),
			});
		}
		open().catch((e) => {
			if (alive) setStats({ error: String(e) });
		});
		return () => {
			alive = false;
			world.current?.dispose();
			world.current = null;
		};
	}, [source]);
	return (
		<div className="shade">
			<div className="mesh-preview">
				<div className="between">
					<h3>
						<Box />
						{source.path}
					</h3>
					<button title={t("Close mesh preview")} onClick={close}>
						<X />
					</button>
				</div>
				<div ref={el} className="mesh-canvas" />
				<div className="between">
					<small>
						{!stats
							? t("Loading geometry…")
							: "error" in stats
								? diagnostic(stats.error, lang)
								: `${stats.triangles.toLocaleString()} ${t("triangles")}　·　${stats.size} m`}
					</small>
					<div className="row">
						<button
							disabled={!world.current}
							aria-pressed={wire}
							onClick={() => {
								if (stage.current) {
									world.current?.update({
										...stage.current,
										flags: wire ? [] : ["Wire"],
									});
									setWire(!wire);
								}
							}}
						>
							{t("Wireframe")}
						</button>
						<button
							title={t("Fit mesh")}
							onClick={() => world.current?.focus()}
						>
							<Focus />
						</button>
					</div>
				</div>
			</div>
		</div>
	);
}

type ControlProps = {
	stage: Stage;
	width?: number;
	select: (item: Item) => void;
	edit: (item: Item, ops: Change[], finish: boolean) => void;
	reset: () => void;
	details: () => void;
};
export function JointPanel({
	stage: s,
	width,
	select,
	edit,
	reset,
	details,
}: ControlProps) {
	const { t } = useLang();
	const [degrees, unit] = useState(true),
		[filter, search] = useState("");
	const selected = useRef<HTMLDivElement>(null);
	const dragging = useRef(false);
	const joints = s.items.filter(
		(o) =>
			o.link &&
			o.index >= 0 &&
			o.link.joint.toLowerCase().includes(filter.toLowerCase()),
	);
	useEffect(() => {
		if (s.selected && !dragging.current)
			selected.current?.scrollIntoView({ block: "nearest" });
	}, [s.selected]);
	return (
		<aside className="inspector sliders" style={width ? { width } : undefined}>
			<div className="slider-top">
				<div className="between">
					<h3>
						{t("Joints")} <small>{joints.length}</small>
					</h3>
					<button onClick={details}>{t("Inspector")}</button>
				</div>
				<div className="row">
					<label className="joint-search">
						<Search />
						<input
							aria-label={t("Filter joints")}
							placeholder={t("Find a joint")}
							value={filter}
							onChange={(e) => search(e.target.value)}
						/>
					</label>
					<button
						title={t("Toggle joint units")}
						onClick={() => unit(!degrees)}
					>
						{degrees ? "deg" : "rad"}
					</button>
					<button title={t("Reset joint positions")} onClick={reset}>
						<RotateCcw />
					</button>
				</div>
			</div>
			<div className="slider-list">
				{joints.map((o) => {
					const j = o.link;
					if (!j) return null;
					const linear = j.type === "prismatic",
						factor = linear || !degrees ? 1 : 180 / Math.PI;
					const suffix = linear ? "m" : degrees ? "°" : " rad";
					const value = s.row[j.index] * factor;
					const { min, max } = jointBounds(s.robot, j, s.limits);
					const lo = Number.isFinite(min)
						? min * factor
						: Math.min(value, linear ? -1 : -Math.PI * factor);
					const hi = Number.isFinite(max)
						? max * factor
						: Math.max(value, linear ? 1 : Math.PI * factor);
					const change = (v: number, end: boolean) =>
						edit(o, [{ index: j.index, value: v / factor, min, max }], end);
					function finish(e: React.PointerEvent<HTMLInputElement>) {
						if (!dragging.current) return;
						dragging.current = false;
						change(+e.currentTarget.value, true);
					}
					return (
						<div
							key={j.joint}
							className={`motor ${o === s.selected ? "chosen" : ""}`}
							ref={o === s.selected ? selected : undefined}
						>
							<div className="between">
								<button onClick={() => select(o)}>{j.joint}</button>
								<code>
									{value.toFixed(factor === 1 ? 3 : 1)}
									{suffix}
								</code>
							</div>
							<div className="row">
								<small>{+lo.toFixed(2)}</small>
								<input
									type="range"
									aria-label={j.joint}
									min={lo}
									max={hi}
									step="any"
									value={value}
									onPointerDown={(e) => {
										if (e.button !== 0) return;
										dragging.current = true;
										e.currentTarget.setPointerCapture(e.pointerId);
										select(o);
									}}
									onChange={(e) => change(+e.target.value, !dragging.current)}
									onPointerUp={finish}
									onPointerCancel={finish}
									onLostPointerCapture={finish}
								/>
								<small>{+hi.toFixed(2)}</small>
							</div>
						</div>
					);
				})}
			</div>
		</aside>
	);
}
