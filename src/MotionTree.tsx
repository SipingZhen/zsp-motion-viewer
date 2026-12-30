import { ChevronDown, ChevronRight, Folder } from "lucide-react";
import { type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import { useLang } from "./i18n";
import type { Take } from "./motion/library";
import type { BatchSettings } from "./motion/useBatch";

type Directory = {
	path: string;
	folders: Map<string, Directory>;
	files: { take: Take; index: number; name: string }[];
	ids: number[];
};
const directory = (path: string): Directory => ({
	path,
	folders: new Map(),
	files: [],
	ids: [],
});

function buildTree(takes: Take[], query: string) {
	const root = directory("");
	takes.forEach((take, index) => {
		if (!index) return;
		const path = (take.input?.name ?? take.clip.name).replaceAll("\\", "/");
		if (!path.toLowerCase().includes(query)) return;
		const parts = path.split("/").filter(Boolean);
		const name = parts.pop() ?? path;
		let node = root;
		node.ids.push(take.id);
		for (const part of parts) {
			let child = node.folders.get(part);
			if (!child) {
				child = directory(node.path ? `${node.path}/${part}` : part);
				node.folders.set(part, child);
			}
			node = child;
			node.ids.push(take.id);
		}
		node.files.push({ take, index, name });
	});
	return root;
}

type Props = {
	takes: Take[];
	settings: BatchSettings;
	renderFile: (take: Take, index: number, name: string) => ReactNode;
	children?: ReactNode;
};
export function MotionTree({ takes, settings, renderFile, children }: Props) {
	const zh = useLang().lang === "zh";
	const [search, setSearch] = useState("");
	const [closed, collapse] = useState(new Set<string>());
	const [height, setHeight] = useState<number>();
	const [overflow, setOverflow] = useState(false);
	const [resizing, setResizing] = useState(false);
	const listRef = useRef<HTMLDivElement>(null);
	const drag = useRef<{ y: number; height: number } | null>(null);
	const query = search.trim().toLowerCase();
	const root = useMemo(() => buildTree(takes, query), [takes, query]);
	const { excluded, select } = settings;
	const total = takes.length - 1;
	const selected = takes.slice(1).filter((t) => !excluded.has(t.id)).length;
	useEffect(() => {
		const el = listRef.current;
		if (!el) return;
		const measure = () => setOverflow(el.scrollHeight > el.clientHeight + 1);
		measure();
		const resizeObserver =
			typeof ResizeObserver !== "undefined"
				? new ResizeObserver(measure)
				: null;
		resizeObserver?.observe(el);
		const mutationObserver =
			typeof MutationObserver !== "undefined"
				? new MutationObserver(measure)
				: null;
		mutationObserver?.observe(el, { childList: true, subtree: true });
		return () => {
			resizeObserver?.disconnect();
			mutationObserver?.disconnect();
		};
	}, []);
	function resizeList(next: number) {
		const el = listRef.current;
		const maxViewport = Math.max(240, Math.round(innerHeight * 0.78));
		const maxContent = el
			? Math.max(120, Math.ceil(el.scrollHeight))
			: maxViewport;
		setHeight(
			Math.round(Math.max(120, Math.min(maxViewport, maxContent, next))),
		);
	}
	function branch(node: Directory): ReactNode {
		return (
			<>
				{Array.from(node.folders, ([name, child]) => {
					const open = !closed.has(child.path);
					const count = child.ids.filter((id) => !excluded.has(id)).length;
					const all = count === child.ids.length;
					const Icon = open ? ChevronDown : ChevronRight;
					return (
						<div key={child.path}>
							<div className="tree-folder">
								<input
									type="checkbox"
									aria-label={
										(zh ? "选择目录 " : "Select folder ") + child.path
									}
									ref={(el) => {
										if (el) el.indeterminate = count > 0 && !all;
									}}
									checked={all}
									onChange={() => select(child.ids, !all)}
								/>
								<button
									aria-expanded={open}
									title={child.path}
									onClick={() => {
										const next = new Set(closed);
										if (open) next.add(child.path);
										else next.delete(child.path);
										collapse(next);
									}}
								>
									<Icon size={14} />
									<Folder size={14} />
									<span>{name}</span>
									<small>
										{count}/{child.ids.length}
									</small>
								</button>
							</div>
							{open && <div className="tree-children">{branch(child)}</div>}
						</div>
					);
				})}
				{node.files.map(({ take, index, name }) => (
					<div key={take.id} className="tree-file">
						<input
							type="checkbox"
							aria-label={
								(zh ? "选择动作 " : "Select clip ") +
								(take.input?.name ?? take.clip.name)
							}
							checked={!excluded.has(take.id)}
							onChange={(e) => select([take.id], e.target.checked)}
						/>
						{renderFile(take, index, name)}
					</div>
				))}
			</>
		);
	}
	const placeholder = zh ? "搜索目录或动作" : "Search folders or clips";
	return (
		<div className="motion-tree">
			{total > 0 && (
				<div className="tree-tools">
					<input
						type="search"
						aria-label={placeholder}
						placeholder={placeholder}
						value={search}
						onChange={(e) => {
							setSearch(e.target.value);
							collapse(new Set());
						}}
					/>
					<div className="row">
						<button
							disabled={!root.ids.length}
							onClick={() => select(root.ids, true)}
						>
							{query
								? zh
									? "全选匹配"
									: "Select matches"
								: zh
									? "全选"
									: "Select all"}
						</button>
						<button
							disabled={!root.ids.length}
							onClick={() => select(root.ids, false)}
						>
							{query
								? zh
									? "取消匹配"
									: "Clear matches"
								: zh
									? "清空选择"
									: "Deselect all"}
						</button>
						<small title={zh ? "已选 / 全部" : "Selected / total"}>
							{selected}/{total}
						</small>
					</div>
				</div>
			)}
			<div
				ref={listRef}
				className="list clip-list"
				style={height !== undefined ? { maxHeight: height } : undefined}
			>
				{!query && children}
				{branch(root)}
				{query && !root.ids.length && (
					<small>{zh ? "无匹配动作" : "No matching clips"}</small>
				)}
			</div>
			{(overflow || height !== undefined) && (
				<button
					type="button"
					className={`clip-resize${resizing ? " resizing" : ""}`}
					aria-label={zh ? "调整动作列表高度" : "Resize clip list height"}
					title={
						zh
							? "上下拖动或按上下键调整动作列表高度，双击重置"
							: "Drag or use up/down keys to resize clip list · Double-click to reset"
					}
					onDoubleClick={() => setHeight(undefined)}
					onKeyDown={(e) => {
						if (e.key !== "ArrowUp" && e.key !== "ArrowDown") return;
						e.preventDefault();
						e.stopPropagation();
						const current =
							listRef.current?.getBoundingClientRect().height ?? 240;
						resizeList(current + (e.key === "ArrowDown" ? 32 : -32));
					}}
					onPointerDown={(e) => {
						if (e.button !== 0 || !listRef.current) return;
						drag.current = {
							y: e.clientY,
							height: listRef.current.getBoundingClientRect().height,
						};
						setResizing(true);
						e.currentTarget.setPointerCapture(e.pointerId);
					}}
					onPointerMove={(e) => {
						if (drag.current && e.currentTarget.hasPointerCapture(e.pointerId))
							resizeList(drag.current.height + (e.clientY - drag.current.y));
					}}
					onLostPointerCapture={() => {
						drag.current = null;
						setResizing(false);
					}}
				/>
			)}
		</div>
	);
}
