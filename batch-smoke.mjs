import { chromium } from "playwright-core";
import { unzipSync, strFromU8 } from "fflate";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readFile, mkdtemp, mkdir, writeFile, rm } from "node:fs/promises";
import assert from "node:assert/strict";
import { ui } from "./smoke-ui.mjs";

const browser = await chromium.launch({
	executablePath: process.env.CHROME || "/usr/bin/google-chrome",
	args: ["--no-sandbox", "--enable-unsafe-swiftshader"],
});
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
page.setDefaultTimeout(15000);
const errors = [];
page.on("pageerror", (e) => {
	errors.push(e);
	console.error(e);
});
const { start, frame } = ui(page);
try {
	await start();
	const files = page.locator("input[type=file]").first();
	const folder = await mkdtemp(join(tmpdir(), "zsp-batch-"));
	try {
		const nested = join(folder, "motions", "walk");
		await mkdir(nested, { recursive: true });
		await writeFile(
			join(nested, "a.json"),
			JSON.stringify({
				joint_names: ["left_knee_joint"],
				joint_pos: [[0], [1]],
				fps: 10,
			}),
		);
		await writeFile(join(nested, "b.csv"), "time,left_knee_joint\n0,0\n0.1,1");
		await page
			.locator("input[webkitdirectory]")
			.setInputFiles(join(folder, "motions"));
		await frame.waitFor();
	} finally {
		await rm(folder, { recursive: true, force: true });
	}

	await files.setInputFiles("references/motions/G1/walk_forward.npz");
	await page.locator(".clip-list .asset").nth(3).waitFor();
	await page.locator(".canvas canvas").waitFor();
	for (const [i, dx] of [
		[0, 65],
		[1, -65],
	]) {
		const bar = page.locator(".panel-resize").nth(i);
		const box = await bar.boundingBox();
		await page.mouse.move(box.x + 3, box.y + 50);
		await page.mouse.down();
		await page.mouse.move(box.x + 3 + dx, box.y + 50, { steps: 4 });
		await page.mouse.up();
		assert.ok(Math.abs((await bar.boundingBox()).x - box.x - dx) < 3);
	}
	await page
		.locator("summary")
		.filter({ hasText: /多帧残影|Motion ghosts/ })
		.click();
	await page.getByLabel(/每侧数量|Poses per side/).selectOption("2");
	await frame.fill("20");
	await page.getByTitle(/Switch to English|切换为中文/).click();
	assert.equal(await frame.inputValue(), "20");
	await page
		.getByRole("button", { name: /重采样 \/ 批量|Resample \/ Batch/ })
		.click();
	const batch = page.locator(".batch");
	await batch.locator("fieldset").waitFor();
	await batch.getByLabel(/目标帧率|Target FPS/).selectOption("30");
	await batch.getByLabel(/^格式|^Format/).selectOption("json");
	await batch.getByRole("button", { name: /清空选择|Deselect all/ }).click();
	assert.equal(await batch.locator(".tree-file input:checked").count(), 0);
	await batch.getByRole("button", { name: /^全选$|^Select all$/ }).click();
	assert.equal(await batch.locator(".tree-file input:checked").count(), 3);
	await batch
		.getByRole("button", { name: /检查所选动作|Scan selected/ })
		.click();
	await page
		.locator(".studio .finding small")
		.filter({ hasText: /\d+ (异常|events)/ })
		.nth(2)
		.waitFor();
	const csv = page.waitForEvent("download");
	await batch
		.getByRole("button", { name: /检查并导出质检|export quality/ })
		.click();
	const report = await readFile(await (await csv).path(), "utf8");
	assert.match(
		report,
		/"motions\/walk\/a.json","(异常|Finding)",10,2,"(异常跳变|Jump)","left_knee_joint",1,1,/,
	);
	const result = page.waitForEvent("download");
	await batch.getByRole("button", { name: /ZIP/ }).click();
	const zip = unzipSync(await readFile(await (await result).path()));
	assert.equal(Object.keys(zip).length, 3);
	for (const name of ["a.json", "b.json"]) {
		const clip = JSON.parse(strFromU8(zip[`motions/walk/${name}`]));
		assert.equal(clip.fps, 30);
		assert.equal(clip.time.length, 4);
	}
	await batch.getByRole("button", { name: /预览当前|Preview current/ }).click();
	await page.locator("footer").getByText("30 FPS").waitFor();
	assert.deepEqual(errors, []);
	console.log("Batch, preview, ghosts, language and panel smoke passed");
} finally {
	await browser.close();
}
