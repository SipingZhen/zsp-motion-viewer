export function download(blob: Blob, name: string) {
	const url = URL.createObjectURL(blob),
		a = document.createElement("a");
	a.download = name;
	a.href = url;
	a.click();
	setTimeout(() => URL.revokeObjectURL(url), 60000);
}
export function startVideo(
	source: HTMLCanvasElement,
	name: string,
	done: (error?: string) => void,
) {
	if (!globalThis.MediaRecorder || !source.captureStream)
		throw Error("MediaRecorder unavailable");
	const mimeType = [
		"video/webm;codecs=vp9",
		"video/webm;codecs=vp8",
		"video/webm",
		"video/mp4",
	].find((t) => MediaRecorder.isTypeSupported(t));
	if (!mimeType) throw Error("No supported video codec");
	const canvas = document.createElement("canvas");
	const scale = Math.min(1, 1920 / Math.max(source.width, source.height));
	canvas.width = Math.max(2, Math.floor((source.width * scale) / 2) * 2);
	canvas.height = Math.max(2, Math.floor((source.height * scale) / 2) * 2);
	const context = canvas.getContext("2d", { alpha: false });
	if (!context) throw Error("Canvas unavailable");
	const stream = canvas.captureStream(30);
	const chunks: Blob[] = [];
	const cleanup = () => {
		for (const track of stream.getTracks()) track.stop();
	};
	try {
		const recorder = new MediaRecorder(stream, {
			mimeType,
			videoBitsPerSecond: 8000000,
		});
		let error = "";
		let finished = false;
		const finish = () => {
			if (finished) return;
			finished = true;
			cleanup();
			if (!error && chunks.length)
				download(
					new Blob(chunks, { type: recorder.mimeType }),
					name.replace(/[\\/]/g, "_") +
						(mimeType.includes("mp4") ? ".mp4" : ".webm"),
				);
			done(error || (!chunks.length ? "Empty recording" : undefined));
		};
		recorder.ondataavailable = (e) => {
			if (e.data.size) chunks.push(e.data);
		};
		recorder.onerror = () => {
			error = "Video encoding failed";
			if (recorder.state !== "inactive") recorder.stop();
			else finish();
		};
		recorder.onstop = finish;
		recorder.start(1000);
		return {
			frame() {
				if (!source.width || !source.height) return;
				const ratio = Math.min(
					canvas.width / source.width,
					canvas.height / source.height,
				);
				const w = source.width * ratio,
					h = source.height * ratio;
				context.fillStyle = "#505153";
				context.fillRect(0, 0, canvas.width, canvas.height);
				context.drawImage(
					source,
					(canvas.width - w) / 2,
					(canvas.height - h) / 2,
					w,
					h,
				);
			},
			stop() {
				if (recorder.state !== "inactive") recorder.stop();
			},
		};
	} catch (e) {
		cleanup();
		throw e;
	}
}
