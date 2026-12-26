export type Files = Map<string, File>;
export function indexFiles(files: File[]) {
	return new Map(files.map((f) => [f.webkitRelativePath || f.name, f]));
}
export async function dropped(data: DataTransfer): Promise<Files> {
	const files: Files = new Map();
	async function read(e: FileSystemEntry) {
		if (e.isFile) {
			const file = await new Promise<File>((resolve, reject) =>
				(e as FileSystemFileEntry).file(resolve, reject),
			);
			files.set(e.fullPath.slice(1), file);
		} else {
			const reader = (e as FileSystemDirectoryEntry).createReader();
			while (true) {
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
	return new Map([...files].sort(([a], [b]) => a.localeCompare(b)));
}
export function resolve(files: Files, base: string, uri: string) {
	const ref = decodeURIComponent(uri)
		.replaceAll("\\", "/")
		.replace(/^package:\/\//, "");
	const stack = base.split("/").slice(0, -1);
	for (const part of ref.split("/")) {
		if (part === "..") stack.pop();
		else if (part && part !== ".") stack.push(part);
	}
	if (files.has(stack.join("/"))) return stack.join("/");
	let suffix = ref.replace(/^(\.\.?\/)+/, "");
	while (suffix) {
		const hits = [...files.keys()].filter(
			(k) => k === suffix || k.endsWith(`/${suffix}`),
		);
		if (hits.length === 1) return hits[0];
		if (hits.length > 1) throw Error(`Ambiguous mesh path: ${uri}`);
		if (!suffix.includes("/")) break;
		suffix = suffix.slice(suffix.indexOf("/") + 1);
	}
	throw Error(`Missing mesh: ${uri} — include the entire model folder.`);
}
export const meshPattern = /\.(stl|glb|gltf|obj)$/i;
