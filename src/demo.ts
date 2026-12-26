import { prepare, type Folders } from "./motion/settings";
import { numpy } from "./motion/numpy";
import type { Robot } from "./robot";

// The in-app demos and local reference files must use exactly the same poses.
const demos = [
	[
		"Walk",
		new URL("../references/motions/G1/walk_forward.npz", import.meta.url),
	],
	["Wave", new URL("../references/motions/G1/wave_60fps.npy", import.meta.url)],
	[
		"Squat",
		new URL("../references/motions/G1/squat_60fps.npz", import.meta.url),
	],
] as const;

export async function demoClips(
	robot: Robot,
	signal: AbortSignal,
	folders: Folders,
) {
	return Promise.all(
		demos.map(async ([name, url]) => {
			const r = await fetch(url, { signal });
			if (!r.ok) throw Error(`Cannot load ${name}`);
			const fields = numpy(
				new Uint8Array(await r.arrayBuffer()),
				url.pathname.endsWith(".npz"),
			);
			return prepare(`Examples/${name}`, fields, robot, folders);
		}),
	);
}
