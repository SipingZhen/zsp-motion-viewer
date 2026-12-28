import assert from "node:assert/strict";
import { chromium } from "playwright-core";
import { text, ui, usesG1Archive } from "./smoke-ui.mjs";

const browser = await chromium.launch({
	executablePath: process.env.CHROME || "/usr/bin/google-chrome",
	args: ["--no-sandbox", "--enable-unsafe-swiftshader"],
});

async function check(scenario) {
	const page = await browser.newPage({
		viewport: { width: 1440, height: 900 },
	});
	page.setDefaultTimeout(12000);
	const { start, btn, frame } = ui(page);
	const errors = [];
	const requests = [];
	const skins = [];
	const tools = [];
	page.on("pageerror", (error) => errors.push(error));
	page.on("request", (req) => {
		const path = new URL(req.url()).pathname;
		if (/\/(g1|bumi)\//.test(path)) requests.push(path);
		if (path.endsWith("/human/neutral_human.npz")) skins.push(path);
		if (/\/(Analysis|Batch|terrain|GLTFLoader|OBJLoader)[.-]/.test(path))
			tools.push(path);
	});
	await page.addInitScript((noWorker) => {
		window.meshReads = [];
		window.submitted = [];
		const read = File.prototype.arrayBuffer;
		File.prototype.arrayBuffer = function () {
			if (/\.(STL|zip)$/i.test(this.name)) window.meshReads.push(this.name);
			return read.call(this);
		};
		if (noWorker) window.Worker = undefined;
		else {
			const post = Worker.prototype.postMessage;
			Worker.prototype.postMessage = function (file, ...options) {
				if (file instanceof File && /\.STL$/i.test(file.name))
					window.submitted.push(file.name);
				return post.call(this, file, ...options);
			};
		}
	}, scenario === "fallback");

	let release;
	const gate = new Promise((resolve) => {
		release = resolve;
	});
	try {
		const viewRequests = [];
		if (scenario === "ready") {
			await page.route(/\/(view-[\w-]+\.js|view\.ts)(\?.*)?$/, (route) => {
				viewRequests.push(new URL(route.request().url()));
				return viewRequests.length === 1 ? route.abort() : route.continue();
			});
		} else if (scenario === "priority") {
			await page.route(/\/g1\/(head_link\.STL|meshes\.zip)$/, async (route) => {
				await gate;
				await route.continue();
			});
		} else if (scenario === "cancel") {
			await page.route("**/bumi/meshes.zip", async (route) => {
				await gate;
				await route.continue();
			});
		} else if (scenario === "retry") {
			await page.route("**/g1/meshes.zip", (route) =>
				route.fulfill({ status: 404, body: "No archive" }),
			);
			// Fail both the original request and automatic retry. The next
			// foreground request must keep all other meshes and the URDF.
			await page.route(
				"**/g1/head_link.STL",
				(route) => route.fulfill({ status: 503, body: "temporary" }),
				{ times: 2 },
			);
		}
		await start();
		const packed = await usesG1Archive(page);
		const loose = !packed || scenario === "retry";
		const g1Count = (packed ? 1 : 0) + (loose ? 35 : 0) + 1;
		const mark = (name) =>
			page.waitForFunction(
				(key) => performance.getEntriesByName(key).length > 0,
				name,
			);
		if (scenario === "ready") {
			await page.locator("canvas").first().waitFor();
			assert.equal(viewRequests.length, 2);
			assert.equal(viewRequests[0].pathname, viewRequests[1].pathname);
			assert.ok(viewRequests[1].searchParams.has("retry"));
			assert.equal(await page.locator(".modal").count(), 0);
			await mark("g1-ready");
			await page.evaluate(() => {
				window.loadingShown = false;
				new MutationObserver(() => {
					if (document.querySelector(".modal")) window.loadingShown = true;
				}).observe(document.body, { childList: true, subtree: true });
			});
			await page.getByTestId("try-g1").click();
			await frame.waitFor();
			assert.equal(await page.evaluate(() => window.loadingShown), false);
			await mark("bumi-ready");
		} else if (scenario === "order") {
			await mark("smpl-ready");
			const order = await page.evaluate(() =>
				performance
					.getEntriesByType("mark")
					.map((e) => e.name)
					.filter((name) => /^(g1|bumi|human|smpl)-ready$/.test(name)),
			);
			assert.deepEqual(order, [
				"g1-ready",
				"bumi-ready",
				"human-ready",
				"smpl-ready",
			]);
			assert.deepEqual(tools, []);
			assert.equal(skins.length, 1);
			assert.equal(await page.locator(".modal, footer").count(), 0);
			await page.getByTestId("try-human").click();
			await frame.waitFor();
			await page
				.locator(".dock")
				.getByTitle(text("Switch BVH to SMPL skinned human"))
				.click();
			await page
				.locator(".workspace-mode")
				.filter({ hasText: "SMPL" })
				.waitFor();
			assert.equal(skins.length, 1);
			await page
				.locator(".dock")
				.getByTitle(text("Switch BVH to skeleton"))
				.click();
			await page
				.locator(".workspace-mode")
				.filter({ hasText: "BVH" })
				.waitFor();
		} else if (scenario === "priority") {
			if (packed)
				assert.ok(requests.some((path) => path.endsWith("/g1/meshes.zip")));
			else await page.waitForFunction(() => window.submitted.length === 34);
			assert.equal(
				requests.filter((path) => path.includes("/bumi/")).length,
				0,
			);
			assert.deepEqual(tools, []);
			await page.getByTestId("try-bumi").click();
			await frame.waitFor();
			assert.match(await page.locator(".workspace-mode").innerText(), /Bumi/);
			release();
			await mark("g1-ready");
			assert.match(await page.locator(".workspace-mode").innerText(), /Bumi/);
		} else if (scenario === "cancel") {
			await mark("g1-ready");
			await page.getByTestId("try-human").click();
			const compare = page.getByTestId("compare-demo");
			await compare.waitFor();
			const cd = await page.context().newCDPSession(page);
			const storage = [];
			for (let i = 0; i < 4; i++) {
				await compare.click();
				await page.locator(".modal h3").filter({ hasText: "Bumi" }).waitFor();
				await btn("Cancel").click();
				await page.locator(".modal").waitFor({ state: "hidden" });
				await cd.send("HeapProfiler.collectGarbage");
				const { backingStorageSize } = await cd.send("Runtime.getHeapUsage");
				storage.push(Math.round(backingStorageSize / 1048576));
				assert.equal(
					requests.filter((path) => path.includes("/g1/")).length,
					g1Count,
				);
			}
			console.log("Buffer storage after cancellations (MiB)", storage);
			assert.match(await page.locator(".workspace-mode").innerText(), /BVH/);
			release();
			await mark("bumi-ready");
			await compare.click();
			await page
				.locator(".studio")
				.getByLabel(/右侧机器人|Right robot/)
				.waitFor();
		} else if (scenario === "retry") {
			await mark("bumi-ready");
			assert.equal(await page.locator(".modal").count(), 0);
			assert.equal(await page.evaluate(() => window.submitted.length), 34);
			await page.getByTestId("try-g1").click();
			await frame.waitFor();
			assert.equal(
				requests.filter((p) => p.endsWith("/head_link.STL")).length,
				3,
			);
		} else {
			await mark("bumi-downloaded");
			assert.deepEqual(await page.evaluate(() => window.meshReads), []);
			await page.getByTestId("try-bumi").click();
			await frame.waitFor();
			assert.match(await page.locator(".workspace-mode").innerText(), /Bumi/);
			await page.locator(".robot-select select").first().selectOption("g1");
			await page
				.locator(".workspace-mode")
				.filter({ hasText: "Unitree G1" })
				.waitFor();
			const reads = await page.evaluate(() => window.meshReads);
			assert.equal(
				reads.filter((name) => name.endsWith(".zip")).length,
				packed ? 2 : 1,
			);
			assert.equal(reads.filter((name) => name.endsWith(".STL")).length, 57);
		}
		if (scenario !== "fallback") {
			const submitted = await page.evaluate(() => window.submitted);
			assert.equal(submitted.length, loose ? 35 : 0);
			assert.equal(new Set(submitted).size, submitted.length);
		}
		assert.equal(
			requests.filter((p) => p.endsWith("/g1/meshes.zip")).length,
			packed ? 1 : 0,
		);
		assert.equal(new Set(requests).size, g1Count + 2);
		assert.equal(requests.length, g1Count + 2 + (scenario === "retry" ? 2 : 0));
		assert.deepEqual(errors, []);
		console.log("Preload passed", scenario);
	} finally {
		release();
		await page.close();
	}
}

try {
	for (const scenario of [
		"ready",
		"order",
		"priority",
		"cancel",
		"retry",
		"fallback",
	])
		await check(scenario);
} finally {
	await browser.close();
}
