import { decode } from "./adapters";

self.onmessage = async ({ data }: MessageEvent<File>) => {
	try {
		self.postMessage({ fields: await decode(data) });
	} catch (error) {
		self.postMessage({ error: String(error) });
	}
};
