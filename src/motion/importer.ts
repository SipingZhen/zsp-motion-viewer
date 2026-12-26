import { decode, type MotionEntry } from "./adapters";
export function readMotion(
	file: File,
	signal: AbortSignal,
): Promise<MotionEntry[]> {
	if (signal.aborted) return Promise.reject(Error("Cancelled"));
	if (
		typeof Worker === "undefined" ||
		(file.size < 256000 && !/\.(npz|pt|pth)$/i.test(file.name))
	)
		return decode(file);
	const worker = new Worker(new URL("./worker.ts", import.meta.url), {
		type: "module",
	});
	return new Promise<MotionEntry[]>((resolve, reject) => {
		const stop = () => reject(Error("Cancelled"));
		signal.addEventListener("abort", stop, { once: true });
		worker.onmessage = ({ data }) => {
			signal.removeEventListener("abort", stop);
			if (data.error) reject(Error(data.error));
			else resolve(data.fields);
		};
		worker.onerror = (e) => reject(Error(e.message));
		worker.postMessage(file);
	}).finally(() => worker.terminate());
}
