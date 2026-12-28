import { defineConfig } from "vite";
import { licenses } from "./licenses.mjs";

// Keep WebGLRenderer in the on-demand viewer chunk. Three's distribution
// bundles it into the same module as the math used during startup.
export default defineConfig({
	plugins: [licenses()],
	resolve: { alias: [{ find: /^three$/, replacement: "three/src/Three.js" }] },
});
