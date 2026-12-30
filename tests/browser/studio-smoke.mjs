// Run against an existing dev or preview server, in either UI language.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { chromium } from "playwright-core";
import { ui } from "./smoke-ui.mjs";

const browser = await chromium.launch({
	executablePath: process.env.CHROME || "/usr/bin/google-chrome",
	args: ["--no-sandbox", "--enable-unsafe-swiftshader"],
});
const p = await browser.newPage({ viewport: { width: 1440, height: 900 } });
p.setDefaultTimeout(20000);
const errors = [];
p.on("pageerror", (e) => errors.push(e));
p.on("dialog", (m) => m.accept());
const { start, frame, title, label, btn } = ui(p);
const sheet = p.getByTestId("motion-tools");
const tools = () => p.locator(".studio-trigger").click();
const tab = (n) => sheet.locator(`[data-tool="${n}"]`).click();
const act = (name) => sheet.getByRole("button", { name }).click();
const loop = async (s, e) => {
	for (const [key, value] of [
		["Loop start", s],
		["Loop end", e],
	]) {
		const input = label(key);
		await input.fill(String(value));
		await input.press("Enter");
	}
};
const download = async (action) => {
	const [file] = await Promise.all([p.waitForEvent("download"), action()]);
	const buffer = await readFile(await file.path());
	assert(buffer.length > 200);
	return {
		name: file.suggestedFilename(),
		buffer,
		mimeType: "application/octet-stream",
	};
};
const save = async () => {
	await tab(6);
	return download(() => act(/保存项目|Save project/));
};
const load = async (files) =>
	p.locator("input[type=file]").first().setInputFiles(files);
const restore = async (file) => {
	await load(file);
	await sheet.waitFor({ state: "hidden" });
	await frame.waitFor();
};
const last = () => p.locator(".scrub input.bar").getAttribute("max");
try {
	await start();
	await p.getByTestId("try-g1").click();
	await frame.waitFor();
	await tools();
	// The demo's short stance-edge movements must not trigger a slip.
	await sheet.getByText(/^0 (个异常区间|events ·)/).waitFor();
	await frame.fill("70");
	await tab(1);
	await sheet.getByText(/RMSE/).waitFor();
	await sheet.locator("select").last().selectOption({ index: 1 });
	assert.match(await sheet.innerText(), /°/);
	await tab(2);
	await p.locator(".foot-report").first().waitFor();
	assert.equal(await p.locator(".foot-report").count(), 2);
	// Pick the visible wrist in the default G1 view.
	await tab(4);
	await act(/IK 拖动|IK drag/);
	await p.mouse.move(511, 425);
	await p.mouse.down();
	await p.mouse.move(492, 380, { steps: 6 });
	await p.mouse.up();
	assert.equal(await title("Undo").isEnabled(), true);
	await title("Undo").click();
	const ik = sheet.getByRole("button", { name: /IK 拖动|IK drag/ });
	const normal = title("Allow dragging robot joints in 3D");
	await title("Play").click();
	await title("Pause").click();
	await frame.fill("70");
	assert.equal(await ik.getAttribute("aria-pressed"), "false");
	assert.equal(await normal.getAttribute("aria-pressed"), "false");
	await p.mouse.move(511, 425);
	await p.mouse.down();
	await p.mouse.move(492, 380, { steps: 4 });
	await p.mouse.up();
	assert.equal(await title("Undo").isDisabled(), true);
	await normal.click();
	assert.equal(await normal.getAttribute("aria-pressed"), "true");
	await title("Play").click();
	await title("Pause").click();
	assert.equal(await normal.getAttribute("aria-pressed"), "false");
	await tab(3);
	await loop(40, 80);
	await act(/裁剪 #|Trim #/);
	assert.equal(await last(), "40");
	await act(/左右镜像|Mirror ·/);
	assert.equal(await last(), "40");
	await act(/拼接为副本|Join as copy/);
	assert.equal(await last(), "408");
	await tab(4);
	await loop(0, 8);
	await frame.fill("3");
	await act(/锁定 #|Lock #/);
	await p
		.locator(".notice")
		.filter({ hasText: /残差|residual/ })
		.waitFor();
	assert.equal(await title("Undo").isEnabled(), true);
	await tab(5);
	await sheet.locator(".review-tags button").first().click();
	await act(/^(合格|Pass)$/);
	await act(/批量检查|Scan all/);
	await sheet
		.locator(".finding small")
		.filter({ hasText: /\d+ (异常|events)/ })
		.nth(5)
		.waitFor();
	await tools();
	await btn("Scene").click();
	await btn("Box").click();
	await btn("Robot").click();
	await title("left_knee_joint").click();
	await label("Curve 1 source").selectOption("Joint");
	await label("Curve 1 name").selectOption("left_knee_joint");
	await btn("Contact").click();
	const contact = p.locator(".contact-distance input");
	assert.equal(await contact.inputValue(), "5");
	await contact.fill("7.5");
	const near = p.locator(".near-distance input");
	await near.fill("70");
	await tools();
	const file = await save();
	await contact.fill("0");
	await near.fill("20");
	assert.match(file.name, /\.zspmotion$/);
	await tab(7);
	await act(/开始录制|Start recording/);
	await title("Play").click();
	await p.waitForTimeout(1000);
	const video = await download(() => act(/停止并下载视频|Stop and save video/));
	assert.match(video.name, /\.(webm|mp4)$/);
	await title("Pause").click();
	await restore(file);
	assert.equal(await contact.inputValue(), "7.5");
	assert.equal(await near.inputValue(), "70");
	await btn("Contact").click();
	assert.equal(await label("Curve 1 name").inputValue(), "left_knee_joint");
	await btn("Scene").click();
	await p.locator(".asset").filter({ hasText: "Box 1" }).waitFor();
	assert.equal(await frame.inputValue(), "3");
	assert.equal(await label("Loop end").inputValue(), "8");
	assert.equal(await title("Undo").isEnabled(), true);
	await tools();
	await tab(5);
	assert.equal(
		await sheet.locator(".review-tags [aria-pressed=true]").count(),
		2,
	);
	await tools();
	// One second of recorded left stance, including 6 cm in 0.30 s.
	const frames = Array.from({ length: 20 }, (_, i) => i);
	await load({
		name: "slip.json",
		mimeType: "application/json",
		buffer: Buffer.from(
			JSON.stringify({
				fps: 20,
				joint_names: ["left_knee_joint"],
				joint_pos: frames.map(() => [0]),
				root_pos: frames.map((i) => [
					Math.min(0.06, Math.max(0, i - 3) * 0.01),
					0,
					1,
				]),
				foot_contact: frames.map(() => [1, 0]),
			}),
		),
	});
	await p
		.locator("footer .name strong")
		.filter({ hasText: "slip.json" })
		.waitFor();
	await tools();
	await tab(0);
	const slip = sheet
		.locator(".finding")
		.filter({ hasText: "left_ankle_roll_link" });
	await slip.waitFor();
	assert.match(await slip.innerText(), /60\.0 mm · 0\.300 s/);
	const marker = p.locator(".quality-markers button");
	await marker.click();
	assert.equal(await frame.inputValue(), "4");
	await tab(2);
	const feet = sheet.locator(".foot-report");
	assert.match(
		await feet.filter({ hasText: "left_ankle_roll_link" }).innerText(),
		/0\.30 s · 30\.0%/,
	);
	assert.match(
		await feet.filter({ hasText: "right_ankle_roll_link" }).innerText(),
		/0\.00 s · 0\.0%/,
	);
	await sheet.locator("summary").click();
	await sheet.getByLabel(/最小净位移 m|Min. drift m/).fill("0.07");
	await marker.waitFor({ state: "detached" });
	await feet
		.filter({ hasText: "left_ankle_roll_link" })
		.getByText(/0\.00 s · 0\.0%/)
		.waitFor();
	await act(/还原默认值|Defaults/);
	await marker.waitFor();
	await tools();
	// The left foot moves 6 cm in just one interval (50 ms).
	await load({
		name: "rapid.json",
		mimeType: "application/json",
		buffer: Buffer.from(
			JSON.stringify({
				fps: 20,
				joint_names: ["left_knee_joint"],
				joint_pos: frames.map(() => [0]),
				root_pos: frames.map((i) => [i < 6 ? 0 : 0.06, 0, 1]),
				foot_contact: frames.map(() => [1, 0]),
			}),
		),
	});
	await p
		.locator("footer .name strong")
		.filter({ hasText: "rapid.json" })
		.waitFor();
	await tools();
	await tab(0);
	await slip.waitFor();
	assert.match(await slip.innerText(), /快速滑移|Rapid slip/);
	assert.match(await slip.innerText(), /60\.0 mm · 0\.050 s/);
	await marker.click();
	assert.equal(await frame.inputValue(), "6");
	await sheet.locator("summary").click();
	await sheet.getByLabel(/快速滑移 m|Rapid slip m/).fill("0.07");
	await sheet.getByText(/^0 (个异常区间|events ·)/).waitFor();
	await marker.waitFor({ state: "detached" });
	await act(/还原默认值|Defaults/);
	await marker.waitFor();
	await tools();
	// G1 left leg crosses the right knee at frames 2 and 3.
	await load({
		name: "crossed.json",
		mimeType: "application/json",
		buffer: Buffer.from(
			JSON.stringify({
				fps: 10,
				joint_names: ["left_hip_roll_joint"],
				joint_pos: [[0], [0], [-0.4], [-0.4], [0]],
			}),
		),
	});
	await p
		.locator("footer .name strong")
		.filter({ hasText: "crossed.json" })
		.waitFor();
	await tools();
	await tab(0);
	const summary = sheet.getByTestId("self-summary");
	await summary.waitFor();
	// The pelvis has no collision geometry, so its visual surface is excluded.
	assert.match(await summary.innerText(), /2 (帧|frames) · 2 (对部件|pairs)/);
	await sheet.getByLabel(/异常类别|Issue type/).selectOption("self");
	await sheet
		.locator(".finding")
		.filter({ hasText: "left_ankle_pitch_link ↔ right_knee_link" })
		.waitFor();
	const knee = sheet
		.locator(".finding")
		.filter({ hasText: "left_knee_link ↔ right_knee_link" });
	assert.match(await knee.innerText(), /#2–3/);
	await knee.click();
	assert.equal(await frame.inputValue(), "2");
	await frame.fill("0");
	await marker.click();
	assert.equal(await frame.inputValue(), "2");
	await tab(5);
	await sheet.getByLabel(/筛选|Filter/).selectOption("self");
	await sheet.locator(".finding").filter({ hasText: "crossed.json" }).waitFor();
	assert.equal(
		await sheet.locator(".finding").filter({ hasText: "slip.json" }).count(),
		0,
	);
	await tools();
	for (const files of [
		["turn.json", "wheel.urdf"],
		["aRobot.json", "bHuman.json"],
		["one.bvh", "two.bvh"],
	]) {
		await title("New session").click();
		await btn("Clear session").click();
		await p.getByTestId("try-g1").waitFor();
		await load(files.map((f) => `tests/fixtures/review-cases/${f}`));
		await frame.waitFor();
		await p.locator(".shade").waitFor({ state: "hidden" });
		await tools();
		const name = await p.locator("footer .name strong").textContent();
		await restore(await save());
		assert.equal(await p.locator("footer .name strong").textContent(), name);
	}
	// A parked robot keeps its limits even when a different rig is active at save time.
	await title("New session").click();
	await btn("Clear session").click();
	await p.getByTestId("try-g1").waitFor();
	await load("docs/examples/ball.json");
	await frame.waitFor();
	await load({
		name: "check.py",
		mimeType: "text/plain",
		buffer: Buffer.from('joint_pos_limits = {"left_knee_joint": [0.0, 0.1]}\n'),
	});
	await btn("Robot").click();
	const limits = p.locator(".limit-bar").filter({ hasText: "check.py" });
	await limits.waitFor();
	const parked = p.locator(".parked").filter({ hasText: "Unitree G1" });
	await load("tests/fixtures/viewer-audit/cases/standard.json");
	await parked.waitFor();
	await tools();
	await restore(await save());
	await parked.click();
	await btn("Robot").click();
	await limits.waitFor();
	assert.deepEqual(errors, []);
	console.log("Motion tools passed");
} finally {
	await browser.close();
}
