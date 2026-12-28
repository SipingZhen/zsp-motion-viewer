import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { unzipSync, strFromU8 } from "fflate";
import { chromium } from "playwright-core";
import { text, ui } from "./smoke-ui.mjs";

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
async function reopenProject() {
	await tab(6);
	const saved = p.waitForEvent("download");
	await sheet.getByRole("button", { name: /保存项目|Save project/ }).click();
	const project = await saved;
	const buffer = await readFile(await project.path());
	await reset();
	await open.setInputFiles({
		name: project.suggestedFilename(),
		mimeType: "application/octet-stream",
		buffer,
	});
	await frame.waitFor();
}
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
	assert.equal(await labels.locator("button").count(), 0);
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
	await reopenProject();
	await openBatch();
	await tab(1);
	await labels.waitFor();
	assert.match(await labels.innerText(), /Raise_30fps/);
	assert.match(await labels.innerText(), /Arms\/Raise.npz/);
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
	assert.equal(
		await reference.locator("option").filter({ hasText: "bHuman" }).count(),
		0,
	);
	const multi = p.getByTestId("compare-demo");
	const left = sheet.getByLabel(/左侧机器人|Left robot/);
	const right = sheet.getByLabel(/右侧机器人|Right robot/);
	await multi.click();
	await right.waitFor();
	assert.equal(await left.inputValue(), "g1");
	assert.equal(await right.inputValue(), "bumi");
	await right.selectOption("builtin://smpl-human");
	await labels.filter({ hasText: "bHuman" }).waitFor();
	assert.equal(await sheet.locator("select").last().isDisabled(), true);
	await reset();
	await p.getByTestId("try-bumi").click();
	await frame.waitFor();
	assert.match(await p.locator(".workspace-mode").innerText(), /Bumi/);
	const quality = p.waitForEvent("download", { timeout: 60000 });
	await p.getByTestId("quality-csv").click();
	const bumiReport = await readFile(await (await quality).path(), "utf8");
	assert.match(bumiReport, /"Bumi\/Walk","(通过|Pass)",60,360/);
	await tab(1);
	await p.getByTestId("compare-demo").click();
	const sides = labels.locator("button");
	await sides.first().filter({ hasText: "Bumi/Walk" }).waitFor();
	await sides.last().filter({ hasText: "Examples/Walk" }).waitFor();
	assert.equal(await left.inputValue(), "bumi");
	assert.equal(await right.inputValue(), "g1");
	await right.selectOption("bumi");
	assert.equal(await left.inputValue(), "g1");
	assert.equal(await right.inputValue(), "bumi");
	const display = title("Display layers");
	const layer = (key) =>
		p.locator(".layers").getByLabel(text(key), { exact: true });
	const visual = layer("Visual geometry");
	const collision = layer("Collision");
	const contact = btn("Contact");
	const threshold = p.locator(".near-distance input");
	const assembly = p.locator(".contact-assembly input");
	const viewport = p.locator(".canvas canvas");
	const { x, y, width, height } = await viewport.boundingBox();
	// Sample only the right model area, excluding the toolbar and split labels.
	const blueReferenceVisible = async () => {
		const png = await p.screenshot({
			clip: {
				x: x + width * 0.6,
				y: y + height * 0.2,
				width: width * 0.3,
				height: height * 0.6,
			},
		});
		return p.evaluate(async (src) => {
			const image = new Image();
			image.src = src;
			await image.decode();
			const ctx = new OffscreenCanvas(image.width, image.height).getContext(
				"2d",
			);
			ctx.drawImage(image, 0, 0);
			const { data } = ctx.getImageData(0, 0, image.width, image.height);
			let blue = 0;
			for (let i = 0; i < data.length; i += 4)
				if (data[i + 2] > data[i] + 65 && data[i + 2] > 130) blue++;
			return blue > 500;
		}, "data:image/png;base64," + png.toString("base64"));
	};
	assert.ok(!(await blueReferenceVisible()));
	const pickSide = async (right) => {
		await viewport.click({
			position: { x: width * (right ? 0.75 : 0.25), y: height / 2 },
		});
		assert.equal(
			await sides.nth(Number(right)).getAttribute("aria-pressed"),
			"true",
		);
	};
	await pickSide(true);
	await display.click();
	assert.ok(await visual.isChecked());
	assert.ok(!(await collision.isChecked()));
	await collision.check();
	await visual.uncheck();
	await contact.click();
	await threshold.fill("4");
	await assembly.uncheck();
	await pickSide(false);
	assert.equal(await contact.getAttribute("aria-pressed"), "false");
	assert.ok(!(await threshold.isVisible()));
	await display.click();
	assert.ok(await visual.isChecked());
	assert.ok(!(await collision.isChecked()));
	await contact.click();
	assert.ok(await assembly.isChecked());
	await threshold.fill("1");
	await sides.last().click();
	assert.equal(await threshold.inputValue(), "4");
	assert.ok(!(await assembly.isChecked()));
	await display.click();
	assert.ok(!(await visual.isChecked()));
	assert.ok(await collision.isChecked());
	await display.click();
	const offset = sheet.getByLabel(/参考时间偏移|Reference offset/);
	await offset.fill("100");
	assert.ok(!(await threshold.isVisible()));
	await offset.fill("0");
	assert.ok(await threshold.isVisible());
	await right.selectOption("g1");
	await sides.first().click();
	assert.equal(await threshold.inputValue(), "4");
	await display.click();
	assert.ok(!(await visual.isChecked()));
	assert.ok(await collision.isChecked());
	await display.click();
	await sides.last().click();
	assert.equal(await threshold.inputValue(), "1");
	await left.selectOption("g1");
	await sides.first().click();
	await display.click();
	await visual.uncheck();
	await display.click();
	await sheet.getByRole("button", { name: /同机器人对比|Same robot/ }).click();
	assert.ok(await blueReferenceVisible());
	await p.locator(".studio-trigger").click();
	assert.equal(await contact.getAttribute("aria-pressed"), "false");
	await display.click();
	assert.ok(await visual.isChecked());
	assert.ok(!(await collision.isChecked()));
	await display.click();
	await p.locator(".clip-list .parked").click();
	await p.getByTestId("compare-demo").click();
	await labels.filter({ hasText: "Bumi/Walk" }).waitFor();
	assert.ok(await sheet.getByLabel(/分别跟随|Track each/).isChecked());
	await frame.fill("359");
	assert.match(await labels.innerText(), /Bumi\/Walk/);
	await p.setViewportSize({ width: 390, height: 820 });
	await title("Expand").click();
	await sheet.waitFor({ state: "hidden" });
	assert.ok(await labels.isVisible());
	await p.locator(".studio-trigger").click();
	await right.waitFor();
	assert.equal(await left.inputValue(), "bumi");
	assert.equal(await right.inputValue(), "g1");
	assert.equal(await frame.inputValue(), "359");
	await p.setViewportSize({ width: 1366, height: 800 });
	const leftMotion = sheet.getByLabel(/左侧动作|Left motion/);
	const rightMotion = sheet.getByLabel(/右侧动作|Right motion/);
	await left.selectOption("g1");
	await leftMotion.selectOption({ label: "Examples/Wave" });
	await right.selectOption("g1");
	assert.equal(await left.inputValue(), "bumi");
	assert.equal(await right.inputValue(), "g1");
	assert.equal(
		await rightMotion.locator("option:checked").innerText(),
		"Examples/Wave",
	);
	await reset();
	const wheel = await readFile("docs/review-cases/wheel.urdf", "utf8");
	const model = (name) => ({
		name: name + ".urdf",
		mimeType: "text/xml",
		buffer: Buffer.from(wheel.replace('name="wheel"', `name="${name}"`)),
	});
	await open.setInputFiles(model("First"));
	await btn("Motion").click();
	await multi.click();
	await left.waitFor();
	assert.equal(await left.inputValue(), "urdf:1");
	assert.equal(await right.inputValue(), "g1");
	await frame.fill("35");
	assert.equal(await frame.inputValue(), "35");
	await title("Play").click();
	await title("Pause").waitFor();
	await p.evaluate(() => window.dispatchEvent(new Event("blur")));
	await title("Play").waitFor();
	await open.setInputFiles([model("Second"), model("Third")]);
	await right
		.locator('option[value="urdf:2"]:checked')
		.waitFor({ state: "attached" });
	assert.equal(await left.inputValue(), "urdf:1");
	// A multi-URDF package opens only its first model. Import the third
	// separately so the rebinding checks below have three independent robots.
	assert.equal(await right.locator('option[value="urdf:3"]').count(), 0);
	await open.setInputFiles(model("Third"));
	await right.locator('option[value="urdf:3"]').waitFor({ state: "attached" });
	await p.locator(".studio-trigger").click();
	const current = p.getByLabel(/当前机器人|Current robot/, { exact: true });
	await current.selectOption("urdf:2");
	await p.locator(".workspace-mode").filter({ hasText: "Second" }).waitFor();
	assert.equal(await current.inputValue(), "urdf:2");
	await open.setInputFiles("docs/review-cases/turn.json");
	await frame.waitFor();
	const binding = p.getByLabel(/动作绑定机器人|Bind motion to robot/);
	assert.equal(await binding.inputValue(), "urdf:2");
	await binding.selectOption("urdf:3");
	assert.equal(await current.inputValue(), "urdf:3");
	await multi.click();
	assert.equal(await left.inputValue(), "urdf:1");
	assert.equal(await right.inputValue(), "urdf:2");
	await right.selectOption("urdf:3");
	await labels.filter({ hasText: "turn.json" }).waitFor();
	await frame.fill("4");
	await left.selectOption("urdf:3");
	assert.equal(await left.inputValue(), "urdf:3");
	assert.equal(await right.inputValue(), "urdf:1");
	await sheet.getByRole("button", { name: /同机器人对比|Same robot/ }).click();
	assert.ok(await reference.isVisible());
	assert.equal(await reference.locator("option").count(), 1);
	await reopenProject();
	assert.equal(await current.inputValue(), "urdf:3");
	await multi.click();
	assert.equal(await left.inputValue(), "urdf:1");
	assert.equal(await right.inputValue(), "urdf:2");
	assert.deepEqual(errors, []);
	console.log(
		"Motion tree, persistent preview selection, CSV, split view, 120 Hz contacts, Bumi, user robot defaults and rebinding passed",
	);
} finally {
	await browser.close();
}
