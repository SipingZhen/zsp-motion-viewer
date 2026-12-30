import { decode, type MotionEntry } from "./adapters";
export async function readMotion(
	file: File,
	signal: AbortSignal,
): Promise<MotionEntry[]> {
	signal.throwIfAborted();
	const local = () => decode(file);
	const small =
		file.size < 256000 && !/\.(npz|pkl|joblib|pt|pth|motion)$/i.test(file.name);
	const entries = small
		? await local()
		: await runWorker(
				() =>
					new Worker(new URL("./worker.ts", import.meta.url), {
						type: "module",
					}),
				file,
				signal,
				local,
			);
	signal.throwIfAborted();
	return entries;
}

class WorkerUnavailable extends Error {}

// Retry locally if the browser blocks worker creation or loading the module.
// A decoder error or user cancellation must never trigger a second attempt.
export async function runWorker<T>(
	create: () => Worker,
	payload: unknown,
	signal: AbortSignal,
	local: () => T | Promise<T>,
): Promise<T> {
	signal.throwIfAborted();
	if (typeof Worker === "undefined") return local();
	let worker: Worker | undefined;
	try {
		worker = create();
		return await request<T>(worker, payload, signal);
	} catch (error) {
		signal.throwIfAborted();
		if (worker && !(error instanceof WorkerUnavailable)) throw error;
		return local();
	}
}

function request<T>(worker: Worker, payload: unknown, signal: AbortSignal) {
	let cancel: () => void;
	return new Promise<T>((resolve, reject) => {
		cancel = () => reject(Error("Cancelled"));
		if (signal.aborted) return cancel();
		signal.addEventListener("abort", cancel, { once: true });
		worker.onmessage = ({ data }) =>
			data.error ? reject(Error(data.error)) : resolve(data.fields);
		worker.onerror = (e) => {
			e.preventDefault();
			reject(new WorkerUnavailable(e.message));
		};
		worker.onmessageerror = () =>
			reject(Error("Cannot decode worker response"));
		worker.postMessage(payload);
	}).finally(() => {
		signal.removeEventListener("abort", cancel);
		worker.terminate();
	});
}
