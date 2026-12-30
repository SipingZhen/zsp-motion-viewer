export type Files = Map<string, File>;
function insert(files: Files, path: string, file: File) {
	let key = path;
	const ext = path.match(/\.[^./]+$/)?.[0] ?? "";
	for (let n = 2; files.has(key); n++)
		key = `${path.slice(0, path.length - ext.length)} (${n})${ext}`;
	files.set(key, file);
}
export function indexFiles(files: File[]) {
	const entries: Files = new Map();
	for (const file of files)
		insert(entries, file.webkitRelativePath || file.name, file);
	return entries;
}
export async function dropped(
	data: DataTransfer,
	signal?: AbortSignal,
): Promise<Files> {
	signal?.throwIfAborted();
	const files: Files = new Map();
	async function read(e: FileSystemEntry) {
		signal?.throwIfAborted();
		if (e.isFile) {
			const file = await new Promise<File>((resolve, reject) =>
				(e as FileSystemFileEntry).file(resolve, reject),
			);
			insert(files, e.fullPath.slice(1), file);
		} else {
			const reader = (e as FileSystemDirectoryEntry).createReader();
			while (true) {
				signal?.throwIfAborted();
				const batch = await new Promise<FileSystemEntry[]>((resolve, reject) =>
					reader.readEntries(resolve, reject),
				);
				if (!batch.length) break;
				await Promise.all(batch.map(read));
			}
		}
	}
	const entries = Array.from(data.items, (i) => i.webkitGetAsEntry?.());
	if (!entries.length || entries.some((e) => !e))
		return indexFiles(Array.from(data.files));
	await Promise.all(entries.map((e) => e && read(e)));
	signal?.throwIfAborted();
	return new Map([...files].sort(([a], [b]) => a.localeCompare(b)));
}
function safeDecode(uri: string) {
	try {
		return decodeURIComponent(uri);
	} catch {
		return uri;
	}
}
function findExactOrCaseInsensitive(files: Files, candidate: string) {
	if (files.has(candidate)) return candidate;
	const lower = candidate.toLowerCase();
	const hits = [...files.keys()].filter((k) => k.toLowerCase() === lower);
	return hits.length === 1 ? hits[0] : undefined;
}
export function resolve(files: Files, base: string, uri: string) {
	const ref = safeDecode(uri)
		.replaceAll("\\", "/")
		.replace(/^(?:package|model|file):\/\/+/i, "");
	const stack = base.split("/").slice(0, -1);
	for (const part of ref.split("/")) {
		if (part === "..") stack.pop();
		else if (part && part !== ".") stack.push(part);
	}
	const direct = findExactOrCaseInsensitive(files, stack.join("/"));
	if (direct) return direct;
	const keys = [...files.keys()];
	let suffix = ref.replace(/^(\.\.?\/)+/, "");
	while (suffix) {
		const exact = keys.filter((k) => k === suffix || k.endsWith(`/${suffix}`));
		const lowerSuffix = suffix.toLowerCase();
		const hits = exact.length
			? exact
			: keys.filter((k) => {
					const lk = k.toLowerCase();
					return lk === lowerSuffix || lk.endsWith(`/${lowerSuffix}`);
				});
		if (hits.length === 1) return hits[0];
		if (hits.length > 1) {
			// Multiple copies of the same package or robot can be dropped together.
			const parent = base.split("/").slice(0, -1);
			while (parent.length) {
				const local = findExactOrCaseInsensitive(
					files,
					`${parent.join("/")}/${suffix}`,
				);
				if (local) return local;
				parent.pop();
			}
			throw Error(`Ambiguous mesh path: ${uri}`);
		}
		if (!suffix.includes("/")) break;
		suffix = suffix.slice(suffix.indexOf("/") + 1);
	}
	throw Error(`Missing mesh: ${uri} — include the entire model folder.`);
}
export const mjcfPattern = /\.(xml|mjcf)$/i;
export const meshPattern = /\.(stl|dae|glb|gltf|obj)$/i;

// Robot packages often ship a second copy of the same parts (MuJoCo assets,
// collision dumps). Those files are not a separate object, and placing them
// at the world origin piles them on the robot's feet.
const robotAssetDir = /(^|\/)(meshes|mesh|assets|mujoco)(\/|$)/i;

export function looseMeshes(
	paths: string[],
	used: Iterable<string>,
	urdfCount: number,
) {
	const usedSet = new Set(used);
	const usedNames = new Set(
		[...usedSet].map((path) => path.split("/").pop()?.toLowerCase() ?? path),
	);
	return paths.filter((path) => {
		if (!meshPattern.test(path) || usedSet.has(path)) return false;
		if (!urdfCount) return true;
		const base = path.split("/").pop()?.toLowerCase() ?? path;
		return !usedNames.has(base) && !robotAssetDir.test(path);
	});
}

// SolidWorks and CAD URDF/MJCF exports often write link/joint metadata tables
// beside the model (e.g. JOINTS.csv). They are not motion files.
export function linkTableCsv(head: string) {
	const text = head.slice(0, 4000).replace(/^\uFEFF/, "");
	return (
		(/link name\s*,/i.test(text) &&
			/mesh filename/i.test(text) &&
			/joint name/i.test(text)) ||
		(/joint[_\s]name\s*,/i.test(text) &&
			/parent[_\s]link/i.test(text) &&
			/child[_\s]link/i.test(text))
	);
}

// DeepMimic / AMP clips are frequently distributed as JSON with a .txt suffix.
// Ignore unrelated plain-text files such as README.txt, LICENSE.txt, or CMakeLists.txt.
export function isJsonMotionText(head: string) {
	const text = head.replace(/^\uFEFF/, "").trimStart();
	if (text.startsWith("{"))
		return /"(?:Frames|frames|Loop|loop|LoopMode|FrameDuration|joint_pos|dof_pos|root_pos|qpos|poses|motion|clips|motions|sequences)"\s*:/.test(
			text,
		);
	if (text.startsWith("[")) return /^\[\s*(?:\[|\{)/.test(text);
	return false;
}
