import { type Clip, type ExportModel, output } from "./index";

self.onmessage = ({
	data,
}: MessageEvent<{ clip: Clip; model: ExportModel; ext: string }>) => {
	try {
		const fields = output(data.clip, data.model, data.ext);
		self.postMessage(
			{ fields },
			{ transfer: typeof fields === "string" ? [] : [fields.buffer] },
		);
	} catch (error) {
		self.postMessage({ error: String(error) });
	}
};
