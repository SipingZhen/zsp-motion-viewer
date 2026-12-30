import { decodeBvh } from "./bvhData";

self.onmessage = async ({ data }: { data: { file: File; name: string } }) => {
	try {
		self.postMessage({ fields: decodeBvh(data.name, await data.file.text()) });
	} catch (error) {
		self.postMessage({ error: String(error) });
	}
};
