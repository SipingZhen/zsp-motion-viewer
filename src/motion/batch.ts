import { output, validateClip, type Clip, type ExportModel } from "../motion";
import { channels, remapper } from "./swap";
import { resample, type Rig } from "./resample";

export type BatchOptions = {
	fps: number;
	alphabetic: boolean;
	up: string;
	ext: string;
};
export function convertBatch(
	clip: Clip,
	model: Rig & Pick<ExportModel, "path" | "bvhHierarchy">,
	options: BatchOptions,
) {
	validateClip(clip, model);
	const { fps, alphabetic, up, ext } = options;
	let c = fps ? resample(clip, model, fps) : clip;
	const joints = model.joints.slice();
	if (alphabetic) {
		joints.sort((a, b) => (a.joint < b.joint ? -1 : a.joint > b.joint ? 1 : 0));
		c = remapper(channels(model), channels({ joints }))(c);
	}
	if (up === "Y") {
		if (ext === "csv") throw Error("CSV requires Z-up");
		const starts = [0, ...c.tracks.map((t) => t.index)];
		c = {
			...c,
			rows: c.rows.map((row) => {
				const out = row.slice();
				for (const k of starts)
					for (const j of [k + 1, k + 4]) {
						out[j] = row[j + 1];
						out[j + 1] = -row[j];
					}
				return out;
			}),
		};
	}
	return output(c, { ...model, joints }, ext, up);
}
export function archiveName(path: string, ext: string, used: Set<string>) {
	const base =
		path
			.replaceAll("\\", "/")
			.split("/")
			.filter((p) => p && p !== "." && p !== "..")
			.join("/")
			.replace(/[<>:"|?*\p{Cc}]/gu, "_")
			.replace(/\.[^./]+$/, "") || "motion";
	let name = `${base}.${ext}`;
	for (let i = 2; used.has(name.toLowerCase()); i++)
		name = `${base}_${i}.${ext}`;
	used.add(name.toLowerCase());
	return name;
}
