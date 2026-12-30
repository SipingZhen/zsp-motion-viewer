import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { unzipSync } from "fflate";
import { build } from "vite";

const read = (file) => readFileSync(file, "utf8");

// Vite copies public/ even when Git ignores the files. Only ship reviewed assets.
const modelLicenses = [
	"g1/LICENSE",
	"g1/LICENSE-URDF",
	"bumi/LICENSE",
	"human/LICENSE-CC0.txt",
];
const expected = [
	...modelLicenses,
	"bumi/Bumi.urdf",
	"bumi/meshes.zip",
	"human/neutral_human.npz",
	"g1/G1.urdf",
	...new Set(
		Array.from(
			read("public/g1/G1.urdf").matchAll(/filename="([^"]+\.STL)"/g),
			([, name]) => `g1/${name}`,
		),
	),
];

const assets = readdirSync("public", { recursive: true, withFileTypes: true })
	.filter((item) => !item.isDirectory())
	.map((item) => {
		assert(item.isFile(), "Do not ship symlinks in public/");
		return relative("public", join(item.parentPath, item.name))
			.split(sep)
			.join("/");
	});
assert.deepEqual(
	assets.sort(),
	expected.sort(),
	"Review unexpected or missing public assets",
);

// Check public/ before Vite has a chance to copy any private files.
await build();

// The packed and fallback paths must supply exactly the same meshes.
const packed = unzipSync(readFileSync("dist/g1/meshes.zip"));
const stls = expected.filter((file) => file.endsWith(".STL"));
assert.deepEqual(
	Object.keys(packed)
		.map((name) => `g1/${name}`)
		.sort(),
	stls.sort(),
);
for (const file of stls) {
	const name = file.slice("g1/".length);
	assert(readFileSync(`public/${file}`).equals(packed[name]), file);
}

const bumi = unzipSync(readFileSync("dist/bumi/meshes.zip"));
const bumiNames = new Set(
	Array.from(
		read("dist/bumi/Bumi.urdf").matchAll(/filename="([^"]+\.STL)"/g),
		([, name]) => name,
	),
);
assert(bumiNames.size > 0);
assert.deepEqual(Object.keys(bumi).sort(), [...bumiNames].sort());
for (const name of bumiNames) assert(bumi[name].length > 0, name);

for (const file of ["LICENSE", "LICENSE.en"]) {
	assert.equal(read(`dist/${file}.txt`), read(file), file);
}
const notices = read("dist/THIRD_PARTY_NOTICES.txt");
for (const file of modelLicenses) {
	const original = read(`public/${file}`);
	assert.equal(read(`dist/${file}`), original, file);
	assert(notices.includes(original.trim()), file);
}
const { packages } = JSON.parse(read("package-lock.json"));
for (const [path, pkg] of Object.entries(packages)) {
	if (!path || (pkg.dev && path !== "node_modules/vite")) continue;
	const { name } = JSON.parse(read(`${path}/package.json`));
	assert(notices.includes(`${name} ${pkg.version}\n`), name);
}
console.log(
	"Verified public assets, project licenses and third-party notices.",
);
