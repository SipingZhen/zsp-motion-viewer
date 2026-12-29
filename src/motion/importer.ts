import { decode, type MotionEntry } from "./adapters";
export function readMotion(
	file: File,
	signal: AbortSignal,
): Promise<MotionEntry[]> {
	if (signal.aborted) return Promise.reject(Error("Cancelled"));
	if (
		typeof Worker === "undefined" ||
		(file.size < 256000 &&
			!/\.(npz|pkl|joblib|pt|pth|motion)$/i.test(file.name))
	)
		return decode(file);
	const worker = new Worker(new URL("./worker.ts", import.meta.url), {
		type: "module",
	});
	return runWorker<MotionEntry[]>(worker, file, signal);
}
export class WorkerUnavailable extends Error {}

export function runWorker<T>(
	worker: Worker,
	payload: unknown,
	signal: AbortSignal,
) {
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
