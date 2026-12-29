// Share idle and foreground imports. Browsers cache failed imports by URL,
// so retry only the expected same-origin entry with a fresh query string.
export function moduleLoader<T>(
	name: "view" | "Analysis" | "Batch" | "demo",
	load: () => Promise<T>,
) {
	let pending: Promise<T> | undefined;
	async function request(): Promise<T> {
		try {
			return await load();
		} catch (error) {
			if (!(error instanceof TypeError)) throw error;
			const file = error.message.match(/\/([\w-]+\.js)$/)?.[1];
			const dev =
				name === "Batch"
					? "studio/Batch.tsx"
					: name + (name === "Analysis" ? ".tsx" : ".ts");
			const url = new URL(
				file?.startsWith(`${name}-`) ? file : dev,
				import.meta.url,
			);
			if (!error.message.endsWith(url.href)) throw error;
			await new Promise((resolve) => setTimeout(resolve, 500));
			url.searchParams.set("retry", String(Date.now()));
			return import(/* @vite-ignore */ url.href);
		}
	}
	return () => {
		pending ??= request().catch((error) => {
			pending = undefined;
			throw error;
		});
		return pending;
	};
}

const analysis = moduleLoader("Analysis", () => import("./Analysis"));
export async function loadAnalysis() {
	return { default: (await analysis()).Analysis };
}
export const loadBatch = moduleLoader("Batch", () => import("./studio/Batch"));
export const loadDemo = moduleLoader("demo", () => import("./demo"));
