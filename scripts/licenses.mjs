import { existsSync, readFileSync } from "node:fs";

const root = new URL("../", import.meta.url);
const read = (path) => readFileSync(new URL(path, root), "utf8");

function packageNotice(path) {
	const { name, version } = JSON.parse(read(`${path}/package.json`));
	const text = ["LICENSE", "LICENSE.md", "LICENSE.txt"].find((file) =>
		existsSync(new URL(`${path}/${file}`, root)),
	);
	if (!text) throw new Error(`Missing license for ${name} ${version}`);
	return `${name} ${version}\n\n${read(`${path}/${text}`).trim()}`;
}

// Use the installed versions and full upstream texts, including transitive
// runtime dependencies such as React's scheduler.
function thirdPartyNotices() {
	const sections = [
		"ZSP Motion Viewer — Third-party notices\n\nThe project license does not replace the following upstream terms.",
	];
	const { packages } = JSON.parse(read("package-lock.json"));
	for (const [path, entry] of Object.entries(packages)) {
		if (!path || entry.dev) continue;
		sections.push(packageNotice(path));
	}
	// Vite injects its module preload helper into the shipped application.
	sections.push(packageNotice("node_modules/vite"));
	for (const [name, file] of [
		["Unitree G1 URDF", "g1/LICENSE-URDF"],
		["Unitree G1 meshes", "g1/LICENSE"],
		[
			"Noetix Bumi URDF and meshes (BUMI_V3.0_260119)\nhttps://github.com/Noetix-Robotics/noetix_bumi_lab/tree/2454535c967cd1d6f04dfe0f0289f3c6c608e596/source/NoetixBumi/NoetixBumi/assets/robots/bumi\nThe viewer changes the robot name and mesh paths and packages the original STL files in a ZIP archive.",
			"bumi/LICENSE",
		],
		["Human model", "human/LICENSE-CC0.txt"],
	]) {
		sections.push(`${name}\n\n${read(`public/${file}`).trim()}`);
	}
	return `${sections.join("\n\n----------------------------------------\n\n")}\n`;
}

// Serve identical text in development and in a static deployment.
export function licenses() {
	const files = new Map([
		["LICENSE.txt", read("LICENSE")],
		["LICENSE.en.txt", read("LICENSE.en")],
		["THIRD_PARTY_NOTICES.txt", thirdPartyNotices()],
	]);
	return {
		name: "viewer-licenses",
		configureServer(server) {
			server.middlewares.use(server.config.base, (req, res, next) => {
				const source = files.get(req.url?.split("?")[0].slice(1));
				if (!source) return next();
				res.setHeader("Content-Type", "text/plain; charset=utf-8");
				res.end(source);
			});
		},
		generateBundle() {
			for (const [fileName, source] of files)
				this.emitFile({ type: "asset", fileName, source });
		},
	};
}
