import { numpy } from "./motion/numpy";
import { type Folders, prepare } from "./motion/settings";
import type { Robot } from "./robot";

// The in-app demos and local reference files must use exactly the same poses.
const bumiDemos = [
	[
		"Bumi/Walk",
		new URL("../references/motions/Bumi/walk_forward.npz", import.meta.url),
	],
] as const;
const g1Demos = [
	[
		"Examples/Walk",
		new URL("../references/motions/G1/walk_forward.npz", import.meta.url),
	],
	[
		"Examples/Wave",
		new URL("../references/motions/G1/wave_60fps.npy", import.meta.url),
	],
	[
		"Examples/Squat",
		new URL("../references/motions/G1/squat_60fps.npz", import.meta.url),
	],
	[
		"Arms/Raise.npz",
		new URL("../references/motions/G1/Arms/Raise.npz", import.meta.url),
	],
	[
		"Arms/Curl.npz",
		new URL("../references/motions/G1/Arms/Curl.npz", import.meta.url),
	],
	[
		"Arms/Reach.npz",
		new URL("../references/motions/G1/Arms/Reach.npz", import.meta.url),
	],
	[
		"Core/Twist.npz",
		new URL("../references/motions/G1/Core/Twist.npz", import.meta.url),
	],
	[
		"Greeting/Bow.npz",
		new URL("../references/motions/G1/Greeting/Bow.npz", import.meta.url),
	],
] as const;

// Only binding the motion to the rig needs to wait for the model.
export async function fetchDemo(key: "g1" | "bumi", signal: AbortSignal) {
	signal.throwIfAborted();
	const demos = key === "bumi" ? bumiDemos : g1Demos;
	const files = await Promise.all(
		demos.map(async ([name, url]) => {
			const r = await fetch(url, { signal });
			if (!r.ok) throw Error(`Cannot load ${name}`);
			return { name, bytes: new Uint8Array(await r.arrayBuffer()) };
		}),
	);
	return (robot: Robot) => {
		signal.throwIfAborted();
		const folders: Folders = new Map();
		return files.map(({ name, bytes }) => {
			// Small samples can be inlined by Vite as data URLs without a suffix.
			const fields = numpy(bytes, bytes[0] === 0x50 && bytes[1] === 0x4b);
			return prepare(name, fields, robot, folders);
		});
	};
}
