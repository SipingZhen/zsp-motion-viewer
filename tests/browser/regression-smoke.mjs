// Run against the dev server or a production preview. See README for both locales.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { unzipSync } from "fflate";
import { chromium } from "playwright-core";
import { text, ui } from "./smoke-ui.mjs";

const browser = await chromium.launch({
	executablePath: process.env.CHROME || "/usr/bin/google-chrome",
	args: ["--no-sandbox", "--enable-unsafe-swiftshader"],
});
const p = await browser.newPage({ viewport: { width: 1440, height: 900 } });
p.setDefaultTimeout(12000);
const { title, btn, label, start, frame } = ui(p);
const errors = [];
p.on("pageerror", (error) => errors.push(error));
const open = p.locator("input[type=file]").first();
const active = p.locator("footer .name strong");
const mode = p.locator(".workspace-mode");
const input = p.locator(".inspector input").first();
const idle = () => p.locator(".shade").waitFor({ state: "hidden" });
const sample = (name) => `tests/fixtures/review-cases/${name}`;
async function load(files, result) {
	await open.setInputFiles(files);
	await active.filter({ hasText: result }).waitFor();
	await idle();
	assert.equal(await frame.inputValue(), "0");
}
async function reset() {
	await title("New session").click();
	await btn("Clear session").click();
	await p.getByTestId("try-g1").waitFor();
}
async function edit(value) {
	await input.fill(String(value));
	await input.press("Enter");
}
async function download(format = "JSON") {
	await title("Export").click();
	const event = p.waitForEvent("download");
	await btn(format).click();
	return readFile(await (await event).path());
}
async function exported() {
	const data = JSON.parse(await download());
	assert(
		data.joint_pos.every(
			(row) =>
				row.length === data.joint_names.length && row.every(Number.isFinite),
		),
	);
	return data;
}
const skin = p
	.locator(".dock")
	.getByTitle(text("Switch BVH to SMPL skinned human"));
const bones = p.locator(".dock").getByTitle(text("Switch BVH to skeleton"));
const content = (name, buffer) => ({
	name,
	mimeType: "application/octet-stream",
	buffer,
});

try {
	await start();
	// Dragging reassigns the fixed source columns and creates a separate clip.
	const rig = (await readFile(sample("wheel.urdf"), "utf8")).replace(
		"</robot>",
		'<link name="hub"/><joint name="tilt" type="continuous"><parent link="wheel"/><child link="hub"/></joint></robot>',
	);
	await load(
		[
			content("rig.urdf", Buffer.from(rig)),
			content("order.json", Buffer.from('{"joint_pos":[[0.1,0.3],[0.2,0.4]]}')),
		],
		"order.json",
	);
	await btn("Field mapping…").click();
	await p.locator(".joint-order summary").click();
	const rows = p.locator(".joint-order-list button");
	const names = p.locator(".joint-order-list strong");
	assert.deepEqual(await names.allTextContents(), ["spin", "tilt"]);
	await rows.first().dragTo(rows.last());
	assert.deepEqual(await names.allTextContents(), ["tilt", "spin"]);
	await rows.last().press("ArrowUp");
	assert.deepEqual(await names.allTextContents(), ["spin", "tilt"]);
	await rows.first().press("ArrowDown");
	await p.locator(".joint-order select").selectOption("Model order");
	assert.deepEqual(await names.allTextContents(), ["spin", "tilt"]);
	await rows.first().dragTo(rows.last());
	await btn("Add as new clip").click();
	await idle();
	assert.deepEqual((await exported()).joint_pos[0], [0.3, 0.1]);
	await title("order.json").click();
	assert.deepEqual((await exported()).joint_pos[0], [0.1, 0.3]);
	// Configuration in the same import must be available before motion conversion.
	await load(
		[
			content("rig.py", Buffer.from('RIG_2DOF_NAMES = ["tilt", "spin"]')),
			content(
				"configured.json",
				Buffer.from('{"joint_pos":[[0.1,0.3],[0.2,0.4]]}'),
			),
		],
		"configured.json",
	);
	assert.deepEqual((await exported()).joint_pos[0], [0.3, 0.1]);
	await load(
		content("later.json", Buffer.from('{"joint_pos":[[0.5,0.6],[0.2,0.4]]}')),
		"later.json",
	);
	assert.deepEqual((await exported()).joint_pos[0], [0.6, 0.5]);
	await reset();

	// A damaged field must not become a second, apparently valid rest clip.
	const broken = content(
		"broken.json",
		Buffer.from(
			JSON.stringify({
				joint_names: ["left_knee_joint"],
				joint_pos: [[1], [2]],
				root_pos: [
					[0, 0, 0.8],
					[1, 0, null],
				],
			}),
		),
	);
	await load(
		[broken, content("valid.json", await readFile(sample("aRobot.json")))],
		"valid.json",
	);
	assert.equal(await p.locator(".clip-list .asset span").count(), 2);
	assert.match(
		await p.locator(".warning").first().innerText(),
		/root_pos.*1.*3/,
	);
	assert.equal((await exported()).joint_pos.length, 4);
	await reset();

	await p.getByTestId("try-g1").click();
	await frame.waitFor();
	await frame.fill("137");
	const loopStart = label("Loop start");
	const loopEnd = label("Loop end");
	await loopStart.fill("35");
	await loopStart.press("Enter");
	await loopEnd.selectText();
	await loopEnd.pressSequentially("150");
	await loopEnd.press("Enter");
	assert.equal(await loopEnd.inputValue(), "150");
	await title("Delete motion").last().click();
	assert.equal(await frame.inputValue(), "137");
	assert.equal(await loopStart.inputValue(), "35");
	await reset();

	// Sort robot first, then human first. Both remain independently editable.
	for (const reverse of [false, true]) {
		const robotName = reverse ? "zRobot.json" : "aRobot.json";
		const humanName = "bHuman.json";
		await load(
			[
				content(robotName, await readFile(sample("aRobot.json"))),
				content(humanName, await readFile(sample(humanName))),
			],
			reverse ? humanName : robotName,
		);
		for (const human of [reverse, !reverse]) {
			assert.match(await mode.innerText(), human ? /SMPL/ : /Unitree G1/);
			const data = await exported();
			assert.equal(data.joint_names.length, human ? 69 : 29);
			assert.equal(data.joint_pos.length, human ? 3 : 4);
			await p.locator(".clip-list .parked").click();
		}
		await reset();
	}
	await load(sample("two_in_one.json"), "two_in_one · a");
	assert.equal((await exported()).joint_pos.length, 2);
	await title("two_in_one · b.json").click();
	assert.equal((await exported()).joint_pos.length, 3);
	await reset();

	await load(sample("units.json"), "units.json");
	await btn("Folder").click();
	await p.getByText(text("Units & orientation")).click();
	await label("Length", { exact: true }).selectOption("0.01");
	await label("Angles", { exact: true }).selectOption("deg");
	// Import the ZIP entry before exporting any identical standalone CSV.
	await p
		.getByRole("button", { name: /重采样 \/ 批量|Resample \/ Batch/ })
		.click();
	const batch = p.locator(".batch");
	await batch.getByLabel(/^格式|^Format/).selectOption("csv");
	const archive = p.waitForEvent("download");
	await batch.getByRole("button", { name: /ZIP/ }).click();
	const zip = unzipSync(await readFile(await (await archive).path()));
	await p.getByTitle(/关闭工具|Close tools/).click();
	for (const ext of ["ZIP", "JSON", "NPZ", "CSV", "NPY"]) {
		await title("units.json").click();
		const name =
			ext === "ZIP"
				? "batch.csv"
				: ext === "NPY"
					? "jump_height.npy"
					: `renamed.${ext.toLowerCase()}`;
		const bytes =
			ext === "ZIP" ? Buffer.from(zip["units.csv"]) : await download(ext);
		await load(content(name, bytes), name);
		const data = await exported();
		assert.equal(data.root_pos[0][2], 0.75);
		assert(
			Math.abs(
				data.joint_pos[0][data.joint_names.indexOf("left_knee_joint")] -
					Math.PI / 18,
			) < 1e-9,
		);
	}
	await reset();
	await load([sample("turn.json"), sample("wheel.urdf")], "turn.json");
	await frame.fill("2");
	await btn("Joints").click();
	await title("Reset joint positions").click();
	assert.deepEqual(
		(await exported()).joint_pos.map(([v]) => Math.round((v * 180) / Math.PI)),
		[179, 179, 0, 179, 179],
	);
	await title("Undo").click();
	await p.locator(".slider-top").getByText(text("Inspector")).click();
	await btn("Robot").click();
	await title("spin").click();
	await edit(-179);
	assert.deepEqual(
		(await exported()).joint_pos.map(([v]) => Math.round((v * 180) / Math.PI)),
		[179, 180, 181, 180, 179],
	);
	await reset();

	await load(sample("timestamp.json"), "timestamp.json");
	await label("Loop end").fill("2");
	await title("Reverse").click();
	await title("Loop").click();
	await title("Play").click();
	await p.waitForTimeout(350);
	assert.equal(await frame.inputValue(), "2");
	await title("Pause").click();
	await reset();

	await p.reload();
	await p.getByTestId("try-human").click();
	await frame.waitFor();
	await edit(0.7);
	const edited = await download();
	// Keep the fetch in flight until Cancel has been clicked.
	let unblock;
	const gate = new Promise((resolve) => {
		unblock = resolve;
	});
	const url = "**/human/neutral_human.npz";
	await p.route(
		url,
		async (route) => {
			await gate;
			await route.continue();
		},
		{ times: 1 },
	);
	const fetching = p.waitForRequest(url);
	await skin.click();
	await fetching;
	await btn("Cancel").click();
	unblock();
	await idle();
	await p.waitForTimeout(400);
	assert.match(await mode.innerText(), /BVH Human/);
	assert.equal(await input.inputValue(), "0.7");
	await skin.click();
	await idle();
	assert.match(await mode.innerText(), /SMPL/);
	await edit(0.45);
	await bones.click();
	await idle();
	assert.equal(await input.inputValue(), "0.7");
	await title("Undo").click();
	assert.equal(await input.inputValue(), "0.018");
	await title("Redo").click();
	await skin.click();
	await idle();
	assert.equal(await input.inputValue(), "0.45");
	await bones.click();
	await idle();
	await load(content("edited.json", edited), "edited.json");
	assert.match(await mode.innerText(), /BVH Human/);
	assert.equal(await input.inputValue(), "0.7");
	await reset();

	await load([sample("one.bvh"), sample("two.bvh")], "one.bvh");
	await title("Delete motion").first().click();
	await title("two.bvh").click();
	await frame.fill("5");
	for (const button of [skin, bones]) {
		await button.click();
		await idle();
		assert.equal(await frame.inputValue(), "5");
		assert.equal(await active.innerText(), "two.bvh");
		assert.equal(await title("one.bvh").count(), 0);
	}
	assert.deepEqual(errors, []);
	console.log("Motion regressions passed");
} finally {
	await browser.close();
}
