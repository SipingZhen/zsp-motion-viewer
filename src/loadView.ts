type View = typeof import("./view");
let pending: Promise<View> | undefined;

async function requestView(): Promise<View> {
	try {
		return await import("./view");
	} catch (error) {
		if (!(error instanceof TypeError)) throw error;
		// Browsers can cache a failed module import. Only retry our own
		// renderer beside this entry, never an arbitrary URL from an error.
		const name = error.message.match(/\/(view-[\w-]+\.js|view\.ts)$/)?.[1];
		if (!name) throw error;
		const url = new URL(name, import.meta.url);
		if (!error.message.endsWith(url.href)) throw error;
		await new Promise((resolve) => setTimeout(resolve, 500));
		url.searchParams.set("retry", String(Date.now()));
		return import(/* @vite-ignore */ url.href);
	}
}

export function loadView() {
	pending ??= requestView().catch((error) => {
		pending = undefined;
		throw error;
	});
	return pending;
}
