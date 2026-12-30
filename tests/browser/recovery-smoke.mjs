// Exercise production chunk failures and session round-trips in a real browser.
import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { unzipSync, zipSync } from "fflate";
import { chromium } from "playwright-core";
import { ui } from "./smoke-ui.mjs";

const browser = await chromium.launch({
	executablePath: process.env.CHROME || "/usr/bin/google-chrome",
	args: ["--no-sandbox", "--enable-unsafe-swiftshader"],
});
async function check(test) {
	const p = await browser.newPage({ viewport: { width: 1440, height: 900 } });
	p.setDefaultTimeout(15000);
	p.on("dialog", (dialog) => dialog.accept());
	const errors = [];
	p.on("pageerror", (e) => errors.push(e));
	try {
		await test(p, ui(p));
		assert.deepEqual(errors, []);
		console.log("Recovery passed", test.name);
	} finally {
		await p.close();
	}
}

const batch = (p) =>
	p.getByRole("button", { name: /重采样 \/ 批量|Resample \/ Batch/ });
async function recoverTools(p, { start, frame, btn }) {
	let demos = 0;
	const blocked = new Set(["Analysis", "Batch"]);
	await p.route(/\/demo(-[\w-]+\.js|\.ts)(\?.*)?$/, (route) =>
		++demos === 1 ? route.abort() : route.continue(),
	);
	await p.route(/\/(Analysis|Batch)(-[\w-]+\.js|\.tsx)(\?.*)?$/, (route) =>
		[...blocked].some((name) => route.request().url().includes(`/${name}`))
			? route.abort()
			: route.continue(),
	);
	await start();
	await p.getByTestId("try-g1").click();
	await frame.waitFor();
	assert.equal(demos, 2);
	const retry = p
		.getByRole("alert")
		.getByRole("button", { name: /重试|Retry/ });
	await retry.waitFor();
	await frame.fill("24");
	blocked.delete("Analysis");
	await retry.click();
	await p.getByLabel("Curve 1 source").waitFor();
	assert.equal(await frame.inputValue(), "24");
	await batch(p).click();
	await retry.waitFor();
	blocked.delete("Batch");
	await retry.click();
	await p.locator(".batch fieldset").waitFor();
	assert.equal(await frame.inputValue(), "24");
	await p.locator(".studio-trigger").click();
	await p
		.locator("input[type=file]")
		.first()
		.setInputFiles("public/g1/head_link.STL");
	await btn("head_link.STL").waitFor();
}

async function missingBumi(p, { start, frame }) {
	let attempts = 0;
	await p.route("**/bumi/meshes.zip", (route) =>
		++attempts === 1
			? route.fulfill({
					body: Buffer.from(zipSync({})),
					contentType: "application/zip",
				})
			: route.continue(),
	);
	await start();
	await p.waitForFunction(
		() => performance.getEntriesByName("human-ready").length > 0,
	);
	assert.equal(
		await p.evaluate(() => performance.getEntriesByName("bumi-ready").length),
		0,
	);
	await p.getByTestId("try-bumi").click();
	await frame.waitFor();
	assert.equal(attempts, 2);
}

async function cancelDrop(p, { start, btn, frame }) {
	await start();
	// Hold an asynchronous filesystem callback until a new motion is open.
	await p.evaluate(() => {
		const file = new File(["invalid"], "late.urdf");
		const entry = {
			isFile: true,
			fullPath: "/late.urdf",
			file(resolve) {
				window.finishDrop = () => resolve(file);
			},
		};
		const event = new DragEvent("drop", { bubbles: true });
		Object.defineProperty(event, "dataTransfer", {
			value: { items: [{ webkitGetAsEntry: () => entry }] },
		});
		document.querySelector("main").dispatchEvent(event);
	});
	await btn("Cancel").click();
	await p
		.locator("input[type=file]")
		.first()
		.setInputFiles([
			"tests/fixtures/review-cases/wheel.urdf",
			"tests/fixtures/review-cases/turn.json",
		]);
	await frame.fill("2");
	await p.evaluate(async () => {
		window.finishDrop();
		await new Promise((resolve) =>
			requestAnimationFrame(() => requestAnimationFrame(resolve)),
		);
	});
	assert.equal(await p.locator(".shade").count(), 0);
	assert.equal(await frame.inputValue(), "2");
}

async function localBatch(p, { start, frame }) {
	await p.addInitScript(() => {
		window.Worker = undefined;
	});
	await start();
	await p
		.locator("input[type=file]")
		.first()
		.setInputFiles([
			"tests/fixtures/review-cases/wheel.urdf",
			"tests/fixtures/review-cases/turn.json",
		]);
	await frame.waitFor();
	await batch(p).click();
	const panel = p.locator(".batch");
	await panel.getByLabel(/^格式|^Format/).selectOption("json");
	const result = p.waitForEvent("download");
	await panel.getByRole("button", { name: /ZIP/ }).click();
	const files = unzipSync(await readFile(await (await result).path()));
	assert.equal(
		JSON.parse(Buffer.from(files["turn.json"]).toString()).joint_pos.length,
		5,
	);
}

function glbWithBuffer() {
	const bin = Buffer.from(new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]).buffer);
	const json = JSON.stringify({
		asset: { version: "2.0" },
		scene: 0,
		scenes: [{ nodes: [0] }],
		nodes: [{ mesh: 0 }],
		meshes: [{ primitives: [{ attributes: { POSITION: 0 } }] }],
		buffers: [{ uri: "triangle.bin", byteLength: bin.length }],
		bufferViews: [{ buffer: 0, byteLength: bin.length }],
		accessors: [
			{
				bufferView: 0,
				componentType: 5126,
				count: 3,
				type: "VEC3",
				min: [0, 0, 0],
				max: [1, 1, 0],
			},
		],
	});
	const chunk = Buffer.from(json.padEnd(Math.ceil(json.length / 4) * 4));
	const header = Buffer.from(
		new Uint32Array([
			0x46546c67,
			2,
			20 + chunk.length,
			chunk.length,
			0x4e4f534a,
		]).buffer,
	);
	return [
		{
			name: "test.glb",
			mimeType: "model/gltf-binary",
			buffer: Buffer.concat([header, chunk]),
		},
		{ name: "triangle.bin", mimeType: "application/octet-stream", buffer: bin },
	];
}

async function project(p, { start, btn, title, label, frame }) {
	const root = await mkdtemp(join(tmpdir(), "zsp-robots-"));
	const input = p.locator("input[type=file]").first();
	const tools = p.locator(".studio-trigger");
	const sheet = p.getByTestId("motion-tools");
	await start();
	try {
		const model = await readFile(
			"tests/fixtures/review-cases/wheel.urdf",
			"utf8",
		);
		for (const name of ["A", "B", "C"]) {
			const dir = join(root, "robots", name);
			await mkdir(dir, { recursive: true });
			const xml = model.replace('name="wheel"', `name="${name}"`);
			await writeFile(
				join(dir, `${name}.urdf`),
				name === "C" ? xml.replace('name="spin"', 'name="other"') : xml,
			);
			if (name !== "C")
				await writeFile(
					join(dir, `${name}.json`),
					await readFile("tests/fixtures/review-cases/turn.json"),
				);
		}
		await p
			.locator("input[webkitdirectory]")
			.setInputFiles(join(root, "robots"));
		await frame.waitFor();
		await frame.fill("2");
		await btn("Joints").click();
		await title("Reset joint positions").click();
		const select = label("Select robot", { exact: true });
		await select.selectOption("robots/C/C.urdf");
		await frame.waitFor({ state: "hidden" });
		await select.selectOption("robots/A/A.urdf");
		await frame.waitFor();
		assert.equal(await frame.inputValue(), "2");
		await title("Undo").click();
		await title("Redo").click();
		await btn("Scene").click();
		for (let i = 0; i < 2; i++) {
			await btn("Box").click();
			await btn("Animate in a copy").click();
		}
		await input.setInputFiles(glbWithBuffer());
		await btn("test.glb").waitFor();

		for (let i = 0; i < 2; i++) {
			await tools.click();
			await sheet.locator('[data-tool="6"]').click();
			const download = p.waitForEvent("download");
			await sheet
				.getByRole("button", { name: /保存项目|Save project/ })
				.click();
			const file = await download;
			const buffer = await readFile(await file.path());
			const doc = JSON.parse(
				Buffer.from(unzipSync(buffer)["project.json"]).toString(),
			);
			assert.equal(doc.groups.length, 3);
			for (const name of ["A", "B"]) {
				const group = doc.groups.find(
					(g) => g.path === `robots/${name}/${name}.urdf`,
				);
				assert.equal(
					group.takes[1].clips[0].name,
					`robots/${name}/${name}.json`,
				);
				assert.equal(group.takes.length, name === "A" ? 4 : 2);
			}
			const a = doc.groups.find((g) => g.active);
			assert.ok(a.takes[1].past.length);
			assert.deepEqual(
				a.takes.at(-1).clips[0].tracks.map((t) => t.name),
				["Box 1", "Box 2"],
			);
			assert.deepEqual(
				doc.extras[0].source.files.map(([path]) => path),
				["test.glb", "triangle.bin"],
			);
			await input.setInputFiles({
				name: file.suggestedFilename(),
				buffer,
				mimeType: "application/octet-stream",
			});
			await sheet.waitFor({ state: "hidden" });
			await frame.waitFor();
		}
	} finally {
		await rm(root, { recursive: true, force: true });
	}
}

try {
	await check(project);
	await check(recoverTools);
	await check(missingBumi);
	await check(localBatch);
	await check(cancelDrop);
} finally {
	await browser.close();
}
