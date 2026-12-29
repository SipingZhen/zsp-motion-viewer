import { spawnSync } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const suite = [
	"preload-smoke.mjs",
	"smoke.mjs",
	"robot-smoke.mjs",
	"mjcf-smoke.mjs",
	"analysis-smoke.mjs",
	"regression-smoke.mjs",
	"studio-smoke.mjs",
	"batch-smoke.mjs",
	"review-smoke.mjs",
	"recovery-smoke.mjs",
];

const filters = process.argv.slice(2);
const selected = filters.length
	? suite.filter((file) => filters.some((term) => file.includes(term)))
	: suite;

if (!selected.length) {
	console.error(
		`No browser smoke tests matched: ${filters.join(", ")}\nAvailable: ${suite.join(", ")}`,
	);
	process.exit(1);
}

const dir = dirname(fileURLToPath(import.meta.url));
for (const file of selected) {
	console.log(`\n==> Running tests/browser/${file}`);
	const result = spawnSync(process.execPath, [join(dir, file)], {
		stdio: "inherit",
		env: process.env,
	});
	if (result.error) {
		console.error(result.error);
		process.exit(1);
	}
	if (result.status !== 0) {
		process.exit(result.status ?? 1);
	}
}
