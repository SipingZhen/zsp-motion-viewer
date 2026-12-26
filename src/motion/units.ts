// Exported rows are always in viewer coordinates, even if the source was not.
export const viewerUnits = {
	angle_unit: "rad",
	length_unit: "m",
	handedness: "right",
	up_axis: "Z",
	quat_order: "xyzw",
	packed_order: "pos-quat",
};

// Plain CSV and NPY have no metadata slots. Recognize exact downloads during the
// same session, including renamed files, without changing third-party layouts.
export class PlainExports {
	private saved = new Map<number, Promise<string | Blob>[]>();

	private async identify(data: Blob) {
		// Web Crypto is not available on plain HTTP outside localhost.
		if (!globalThis.crypto?.subtle) return data;
		try {
			const digest = await crypto.subtle.digest(
				"SHA-256",
				await data.arrayBuffer(),
			);
			return String.fromCharCode(...new Uint8Array(digest));
		} catch {
			return data;
		}
	}
	clear() {
		this.saved.clear();
	}
	remember(data: Blob) {
		const entries = this.saved.get(data.size) ?? [];
		entries.push(this.identify(data));
		this.saved.set(data.size, entries);
	}
	async matches(file: File) {
		const entries = this.saved.get(file.size);
		if (!entries) return false;
		const key = await this.identify(file);
		const known = await Promise.all(entries);
		if (typeof key === "string" && known.includes(key)) return true;
		if (known.every((saved) => typeof saved === "string")) return false;
		const bytes = new Uint8Array(await file.arrayBuffer());
		for (const prev of known) {
			if (typeof prev === "string") continue;
			const other = new Uint8Array(await prev.arrayBuffer());
			if (bytes.every((v, i) => v === other[i])) return true;
		}
		return false;
	}
}
