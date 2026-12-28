import { unzipSync } from "fflate";
import { STLLoader } from "three/examples/jsm/loaders/STLLoader.js";

const loader = new STLLoader();

// Both bundled models use binary STLs without vertex colors or groups.
function parse(file: File, bytes: ArrayBuffer) {
	if (
		bytes.byteLength < 84 ||
		new DataView(bytes).getUint32(80, true) * 50 + 84 !== bytes.byteLength
	)
		throw Error(`Invalid STL: ${file.name}`);
	const geometry = loader.parse(bytes);
	geometry.computeBoundingBox();
	geometry.computeBoundingSphere();
	const box = geometry.boundingBox;
	const sphere = geometry.boundingSphere;
	if (!box || !sphere || !Number.isFinite(sphere.radius))
		throw Error(`Invalid STL: ${file.name}`);
	return {
		file,
		position: geometry.getAttribute("position").array as Float32Array,
		normal: geometry.getAttribute("normal").array as Float32Array,
		min: box.min.toArray(),
		max: box.max.toArray(),
		center: sphere.center.toArray(),
		radius: sphere.radius,
	};
}
export type MeshData = ReturnType<typeof parse>;

self.onmessage = async ({ data: file }: MessageEvent<File>) => {
	const name = file.name;
	try {
		const bytes = await file.arrayBuffer();
		const meshes: MeshData[] = [];
		if (name === "meshes.zip") {
			for (const [path, entry] of Object.entries(
				unzipSync(new Uint8Array(bytes)),
			)) {
				const bytes =
					entry.buffer instanceof ArrayBuffer &&
					entry.byteOffset === 0 &&
					entry.byteLength === entry.buffer.byteLength
						? entry.buffer
						: entry.slice().buffer;
				meshes.push(parse(new File([bytes], path), bytes));
			}
		} else meshes.push(parse(file, bytes));
		self.postMessage(
			{ name, meshes },
			{
				transfer: meshes.flatMap((m) => [m.position.buffer, m.normal.buffer]),
			},
		);
	} catch (error) {
		self.postMessage({ name, error: String(error) });
	}
};
