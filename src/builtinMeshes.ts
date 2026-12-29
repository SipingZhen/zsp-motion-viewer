import { unzipSync } from "fflate";
import { Box3, BufferAttribute, BufferGeometry, Sphere, Vector3 } from "three";
import type { MeshData } from "./builtinWorker";
import type { Files } from "./files";

function geometry(data: MeshData) {
	const result = new BufferGeometry();
	result.setAttribute("position", new BufferAttribute(data.position, 3));
	result.setAttribute("normal", new BufferAttribute(data.normal, 3));
	result.boundingBox = new Box3(
		new Vector3().fromArray(data.min),
		new Vector3().fromArray(data.max),
	);
	result.boundingSphere = new Sphere(
		new Vector3().fromArray(data.center),
		data.radius,
	);
	return result;
}

// Time out only stalled transfers. Slow connections may need longer than
// 30 seconds overall, especially for the Bumi archive.
async function download(
	base: string,
	name: string,
	signal: AbortSignal,
	foreground: () => boolean,
	progress?: (status: string) => void,
) {
	for (let attempt = 0; ; attempt++) {
		signal.throwIfAborted();
		const controller = new AbortController();
		const abort = () => controller.abort();
		signal.addEventListener("abort", abort, { once: true });
		let timer = setTimeout(abort, 30000);
		try {
			const response = await fetch(base + name, {
				signal: controller.signal,
				priority: foreground() ? "high" : "low",
			});
			if (!response.ok) {
				if (response.status >= 500 && !attempt) {
					controller.abort();
					continue;
				}
				throw Error(`${name} (HTTP ${response.status})`);
			}
			if (!response.body) throw Error(`Empty response: ${name}`);
			const reader = response.body.getReader();
			const chunks: BlobPart[] = [];
			const total = Number(response.headers.get("content-length"));
			let received = 0;
			let last = 0;
			while (true) {
				const part = await reader.read();
				if (part.done) break;
				clearTimeout(timer);
				timer = setTimeout(abort, 30000);
				chunks.push(part.value);
				if (progress && total > 0) {
					received += part.value.byteLength;
					const percent = Math.min(100, Math.floor((received * 100) / total));
					if (percent > last) progress(`ZIP · ${percent}%`);
					last = percent;
				}
			}
			return new File(chunks, name);
		} catch (error) {
			signal.throwIfAborted();
			if (!attempt && (error instanceof TypeError || controller.signal.aborted))
				continue;
			if (controller.signal.aborted) throw Error(`Timeout: ${name}`);
			throw error;
		} finally {
			clearTimeout(timer);
			signal.removeEventListener("abort", abort);
		}
	}
}

async function meshNames(urdf: File) {
	return new Set(
		Array.from(
			(await urdf.text()).matchAll(/filename="([^"]+\.STL)"/g),
			(m) => m[1],
		),
	);
}

// One cache per pending model. Keep completed files across retries, never
// share editable geometry between different sessions or imports.
export class BuiltinAssets {
	readonly files: Files = new Map();
	readonly geometries = new Map<string, BufferGeometry>();
	private triedArchive = false;

	async prepare(
		key: "g1" | "bumi",
		signal: AbortSignal,
		progress: (status: string) => void,
		foreground = () => false,
	) {
		const base = `${import.meta.env.BASE_URL}${key}/`;
		const path = key === "g1" ? "G1.urdf" : "Bumi.urdf";
		const load = (names: Set<string>) =>
			builtinMeshes(this, base, names, signal, progress, foreground);
		const urdf =
			this.files.get(path) ?? download(base, path, signal, foreground);
		// Start both requests immediately. Keep the successful half if the
		// other fails, and use the original STLs as a fallback for G1.
		const packed = key === "bumi" || import.meta.env.PROD;
		const [xml, archive] = await Promise.allSettled([
			urdf,
			packed && !this.triedArchive ? load(new Set(["meshes.zip"])) : undefined,
		]);
		signal.throwIfAborted();
		// Bumi has no loose files, so its failed ZIP must remain retryable.
		this.triedArchive = key === "g1" || archive.status === "fulfilled";
		if (xml.status === "rejected") throw xml.reason;
		this.files.set(path, xml.value);
		if (key === "bumi" && archive.status === "rejected") throw archive.reason;
		if (this.files.has("meshes.zip")) return { path, deferred: true };
		const names = await meshNames(xml.value);
		if ([...names].some((name) => !this.files.has(name))) {
			if (key === "bumi") {
				this.triedArchive = false;
				this.files.clear();
				this.files.set(path, xml.value);
				for (const geometry of this.geometries.values()) geometry.dispose();
				this.geometries.clear();
				throw Error("Incomplete Bumi archive");
			}
			await load(names);
		}
		return { path, deferred: this.geometries.size < names.size };
	}

	// Only called on foreground demand when a module worker was unavailable.
	async extractArchive(
		signal: AbortSignal,
		progress: (status: string) => void,
	) {
		const archive = this.files.get("meshes.zip");
		if (!archive) return;
		const bytes = await archive.arrayBuffer();
		signal.throwIfAborted();
		this.files.delete("meshes.zip");
		const g1 = this.files.get("G1.urdf");
		try {
			const entries = unzipSync(new Uint8Array(bytes));
			const xml = g1 ?? this.files.get("Bumi.urdf");
			if (!xml || [...(await meshNames(xml))].some((name) => !entries[name]))
				throw Error(g1 ? "Incomplete G1 archive" : "Incomplete Bumi archive");
			for (const [path, data] of Object.entries(entries))
				this.files.set(path, new File([new Uint8Array(data)], path));
		} catch (error) {
			if (!g1) {
				this.triedArchive = false;
				throw error;
			}
			await this.prepare("g1", signal, progress, () => true);
		}
	}
}

async function builtinMeshes(
	{ files, geometries }: BuiltinAssets,
	base: string,
	names: Set<string>,
	signal: AbortSignal,
	progress: (status: string) => void,
	foreground: () => boolean,
) {
	signal.throwIfAborted();
	const missing = [...names].filter((name) => !files.has(name));
	// The two large hands occur near the end of the URDF. Fetch them
	// early so their transfers and parsing overlap the smaller parts.
	const large = new Set([
		"torso_link.STL",
		"left_rubber_hand.STL",
		"right_rubber_hand.STL",
	]);
	missing.sort((a, b) => Number(large.has(b)) - Number(large.has(a)));

	const pending = new Map<
		string,
		{ resolve: (meshes?: MeshData[]) => void; reject: (error: Error) => void }
	>();
	let worker: Worker | undefined;
	function close() {
		worker?.terminate();
		worker = undefined;
		for (const job of pending.values()) job.resolve();
		pending.clear();
	}
	try {
		worker = new Worker(new URL("./builtinWorker.ts", import.meta.url), {
			type: "module",
		});
		worker.onerror = (event) => {
			event.preventDefault();
			close();
		};
		worker.onmessageerror = close;
		worker.onmessage = ({
			data,
		}: MessageEvent<
			{ name: string; meshes: MeshData[] } | { name: string; error: string }
		>) => {
			const job = pending.get(data.name);
			pending.delete(data.name);
			if ("error" in data) job?.reject(Error(data.error));
			else job?.resolve(data.meshes);
		};
	} catch {
		close();
	}
	function parse(file: File) {
		return new Promise<MeshData[] | undefined>((resolve, reject) => {
			if (!worker) return resolve(undefined);
			pending.set(file.name, { resolve, reject });
			try {
				worker.postMessage(file);
			} catch {
				close();
			}
		});
	}
	let completed = names.size - missing.length;
	let failure: Error | undefined;
	async function loadMesh(name: string) {
		try {
			const file = await download(
				base,
				name,
				signal,
				foreground,
				name === "meshes.zip" ? progress : undefined,
			);
			signal.throwIfAborted();
			const meshes = await parse(file);
			signal.throwIfAborted();
			if (meshes) {
				for (const data of meshes) {
					files.set(data.file.name, data.file);
					geometries.set(data.file.name, geometry(data));
				}
			} else {
				// Retain raw files only. Never unzip or parse them on the
				// welcome page when worker startup or messaging fails.
				files.set(name, file);
			}
			completed++;
			if (names.size > 1) progress(`STL · ${completed} / ${names.size}`);
		} catch (error) {
			signal.throwIfAborted();
			// Finish the other downloads so that a retry needs only the gaps.
			failure ??= error instanceof Error ? error : Error(String(error));
		}
	}
	signal.addEventListener("abort", close, { once: true });
	try {
		// Let the browser multiplex downloads. Worker parsing must not
		// delay the next request by another network round trip.
		await Promise.all(missing.map(loadMesh));
		if (failure) throw failure;
	} finally {
		signal.removeEventListener("abort", close);
		close();
	}
}
