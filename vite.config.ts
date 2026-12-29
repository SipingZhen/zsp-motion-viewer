import { zipSync } from "fflate";
import { defineConfig, type Plugin } from "vite";
import { licenses } from "./scripts/licenses.mjs";

// Keep the original STLs available for individual retries and local imports.
function g1Archive(): Plugin {
	return {
		name: "g1-archive",
		apply: "build",
		transformIndexHtml() {
			// Start the production archive alongside the entry script. The
			// development server loads individual meshes instead.
			return [
				{
					tag: "link",
					attrs: {
						rel: "preload",
						as: "fetch",
						crossorigin: "",
						href: "/g1/meshes.zip",
						fetchpriority: "low",
					},
					injectTo: "head",
				},
			];
		},
		async buildStart() {
			const dir = "public/g1/";
			const xml = await this.fs.readFile(`${dir}G1.urdf`, { encoding: "utf8" });
			const files: Record<string, Uint8Array> = {};
			for (const [, name] of xml.matchAll(/filename="([\w.-]+\.STL)"/g)) {
				files[name] ??= await this.fs.readFile(`${dir}${name}`);
			}
			this.emitFile({
				type: "asset",
				fileName: "g1/meshes.zip",
				source: zipSync(files, { mtime: new Date(2000, 0, 1) }),
			});
		},
	};
}

// Keep WebGLRenderer in the on-demand viewer chunk. Three's distribution
// bundles it into the same module as the math used during startup.
export default defineConfig({
	plugins: [licenses(), g1Archive()],
	resolve: { alias: [{ find: /^three$/, replacement: "three/src/Three.js" }] },
});
