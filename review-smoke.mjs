import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { unzipSync, strFromU8 } from "fflate";
import { chromium } from "playwright-core";
import { ui } from "./smoke-ui.mjs";

const browser = await chromium.launch({
	executablePath: process.env.CHROME || "/usr/bin/google-chrome",
	args: ["--no-sandbox", "--enable-unsafe-swiftshader"],
});
const p = await browser.newPage({ viewport: { width: 1366, height: 800 } });
p.setDefaultTimeout(20000);
const errors = [];
p.on("pageerror", (e) => errors.push(e));
const { start, title, btn, frame } = ui(p);
const tree = p.locator(".motion-tree");
const batch = p.locator(".batch");
const sheet = p.locator(".studio");
const checked = () => tree.locator(".tree-file input:checked").count();
const tab = (n) => sheet.locator(`[data-tool="${n}"]`).click();
const openBatch = () =>
	p.getByRole("button", { name: /重采样 \/ 批量|Resample \/ Batch/ }).click();
const fps = batch.getByLabel(/目标帧率|Target FPS/);
const format = batch.getByLabel(/^格式|^Format/);
const capture = async (name) => {
	const event = p.waitForEvent("download");
	await batch.getByRole("button", { name }).click();
	return readFile(await (await event).path());
};
async function reset() {
	await title("New session").click();
	await btn("Clear session").click();
	await p.getByTestId("try-g1").waitFor();
}
const open = p.locator("input[type=file]").first();
try {
	await start();
	await p.getByTestId("try-g1").click();
	await title("Arms/Raise.npz").click();
	const header = p.locator(".clip-header h3");
	assert.ok(await header.evaluate((el) => el.offsetHeight < 28));
	assert.equal(await checked(), 8);
	await tree.getByRole("button", { name: /清空选择|Deselect all/ }).click();
	const arms = tree.getByTitle("Arms", { exact: true });
	await arms.click();
	assert.equal(await title("Arms/Raise.npz").count(), 0);
	await tree.getByLabel(/选择目录 Arms|Select folder Arms/).check();
	await arms.click();
	assert.equal(await checked(), 3);
	const search = tree.getByRole("searchbox");
	await search.fill("arms/rai");
	assert.equal(await checked(), 1);
	await tree.getByRole("button", { name: /取消匹配|Clear matches/ }).click();
	await search.fill("");
	assert.equal(await checked(), 2);
	assert.ok(
		await tree
			.getByLabel(/选择目录 Arms|Select folder Arms/)
			.evaluate((el) => el.indeterminate),
	);
	await tree.getByRole("button", { name: /清空选择|Deselect all/ }).click();
	await tree.getByLabel(/选择动作 Arms\/Raise|Select clip Arms\/Raise/).check();
	await openBatch();
	await fps.selectOption("30");
	await format.selectOption("json");
	await batch.getByRole("button", { name: /预览当前|Preview current/ }).click();
	await p.locator("footer").getByText("30 FPS").waitFor();
	await tab(1);
	await frame.fill("40");
	const labels = p.locator(".split-labels");
	await labels.waitFor();
	assert.match(await labels.innerText(), /Raise_30fps/);
	assert.match(await labels.innerText(), /Arms\/Raise.npz/);
	await sheet.getByLabel(/参考时间偏移|Reference offset/).fill("100");
	assert.match(
		await labels.innerText(),
		/超出参考范围|Outside reference range/,
	);
	await sheet.getByLabel(/参考时间偏移|Reference offset/).fill("0");
	await sheet.getByRole("button", { name: /同步叠加|Overlay/ }).click();
	assert.equal(await labels.count(), 0);
	await tab(0);
	await tab(5);
	await fps.waitFor();
	assert.equal(await fps.inputValue(), "30");
	assert.equal(await format.inputValue(), "json");
	assert.equal(await checked(), 1);
	const report = (await capture(/检查并导出质检|export quality/)).toString();
	assert.equal(report.trim().split("\n").length, 2);
	assert.match(report, /Arms\/Raise.npz","(通过|Pass)"/);
	assert.deepEqual(Object.keys(unzipSync(await capture(/ZIP/))), [
		"Arms/Raise.json",
	]);
	await p.locator(".studio-trigger").click();
	await openBatch();
	await fps.waitFor();
	assert.equal(await checked(), 1);
	assert.equal(await fps.inputValue(), "30");
	await reset();
	const fixture = "docs/review-cases/contact-120hz.json";
	await open.setInputFiles([fixture, "docs/review-cases/bHuman.json"]);
	await p.locator(".clip-list .parked").waitFor();
	if (await title("bHuman.json").count())
		await p.locator(".clip-list .parked").click();
	await title("contact-120hz.json").click();
	await openBatch();
	await fps.selectOption("120");
	await format.selectOption("json");
	const zip = unzipSync(await capture(/ZIP/));
	assert.deepEqual(
		JSON.parse(strFromU8(zip["contact-120hz.json"])).contacts,
		JSON.parse(await readFile(fixture)).contacts,
	);
	await tab(1);
	await sheet.getByRole("button", { name: /并排对比|Side by side/ }).click();
	const reference = sheet.getByLabel(/参考动作|Reference · blue/);
	const human = await reference
		.locator("option")
		.filter({ hasText: "bHuman" })
		.getAttribute("value");
	await reference.selectOption(human);
	assert.ok(await sheet.getByLabel(/对齐首帧|Align initial/).isChecked());
	await labels.waitFor();
	assert.match(await labels.innerText(), /bHuman/);
	assert.equal(await sheet.locator("select").last().isDisabled(), true);
	assert.deepEqual(errors, []);
	console.log(
		"Motion tree, persistent preview selection, CSV, split view and 120 Hz contacts passed",
	);
} finally {
	await browser.close();
}
