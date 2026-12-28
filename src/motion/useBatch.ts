import { useState } from "react";

const defaults = {
	fps: 0,
	ext: "npz",
	axis: "Z",
	alphabetic: false,
	excluded: new Set<number>(),
};
type Settings = typeof defaults;

// The rest take identifies a library across switches without retaining its meshes.
export function useBatch(library: number) {
	const [libraries, setLibraries] = useState(new Map<number, Settings>());
	const settings = libraries.get(library) ?? defaults;
	function update(patch: Partial<Settings>) {
		setLibraries((old) =>
			new Map(old).set(library, {
				...(old.get(library) ?? defaults),
				...patch,
			}),
		);
	}
	function select(ids: number[], checked: boolean) {
		const excluded = new Set(settings.excluded);
		for (const id of ids) {
			if (checked) excluded.delete(id);
			else excluded.add(id);
		}
		update({ excluded });
	}
	return { ...settings, update, select };
}
export type BatchSettings = ReturnType<typeof useBatch>;
