import { convertBatch } from "./batch";

self.onmessage = ({ data }) => {
	try {
		const fields = convertBatch(data.clip, data.model, data.options);
		self.postMessage(
			{ fields },
			{ transfer: typeof fields === "string" ? [] : [fields.buffer] },
		);
	} catch (e) {
		self.postMessage({ error: String(e) });
	}
};
