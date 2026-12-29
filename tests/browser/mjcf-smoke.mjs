import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { chromium } from "playwright-core";
import { ui } from "./smoke-ui.mjs";

const browser = await chromium.launch({
	executablePath: process.env.CHROME || "/usr/bin/google-chrome",
	args: ["--no-sandbox", "--enable-unsafe-swiftshader"],
});
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
page.setDefaultTimeout(12000);
const errors = [];
page.on("pageerror", (e) => errors.push(e));
const { start, label, frame, title, btn } = ui(page);
const input = page.locator("input[type=file]").first();
const file = (name, text) => ({
	name,
	mimeType: "application/octet-stream",
	buffer: Buffer.from(text),
});
const part = file("part.obj", "v 0 0 0\nv 1 0 0\nv 0 1 0\nf 1 2 3\n");
const model = file(
	"arm.xml",
	`<mujoco model="arm">
	<compiler meshdir="assets"/>
	<default>
		<default class="motor">
			<joint axis="0 1 0" range="-30 60" ref="15"/>
			<default class="surface"><geom type="mesh" contype="0" conaffinity="0"/></default>
		</default>
	</default>
	<asset><mesh file="part.obj" scale=".2 .2 .2"/><material name="paint" rgba=".7 .3 .2 1"/></asset>
	<worldbody><body name="base" pos="0 0 .8" childclass="motor">
		<freejoint/>
		<inertial mass="2" pos="0 0 0" diaginertia=".1 .1 .1"/>
		<geom class="surface" mesh="part" material="paint"/>
		<geom type="box" size=".1 .1 .1"/>
		<body name="arm">
			<joint name="elbow" pos=".1 0 0"/>
			<geom type="capsule" size=".04" fromto="0 0 0 0 0 .5"/>
			<body name="tip" pos="0 0 .5">
				<joint name="extend" type="slide" range="0 .3" ref=".1"/>
				<geom type="sphere" size=".08"/>
			</body>
		</body>
	</body></worldbody>
</mujoco>`,
);
const scene = file(
	"scene.xml",
	`<mujoco model="Arm scene"><include file="arm.xml"/>
	<worldbody><geom type="plane" size="0 0 .1"/></worldbody></mujoco>`,
);
try {
	await start();
	await input.setInputFiles([
		part,
		model,
		scene,
		file("package.xml", "<package/>"),
	]);
	const elbow = label("elbow", { exact: true }),
		extend = label("extend", { exact: true });
	await elbow.waitFor();
	assert.equal(await page.locator(".motor").count(), 2);
	assert.equal(
		await page.locator('.robot-select option[value^="mjcf:"]').count(),
		1,
	);
	assert.equal(await page.locator(".warning").count(), 0);
	assert.equal(Math.round(Number(await elbow.getAttribute("max"))), 60);
	assert.equal(Math.round(Number(await elbow.inputValue())), 15);
	assert.equal(Number(await extend.inputValue()), 0.1);
	assert.equal(Number(await extend.getAttribute("max")), 0.3);
	await title("Display layers").click();
	assert.equal(await label("Inertia", { exact: true }).isDisabled(), false);
	await label("Collision", { exact: true }).check();
	await title("Display layers").click();
	await input.setInputFiles(
		file(
			"walk.json",
			JSON.stringify({
				qpos: [
					[0, 0, 0.8, 1, 0, 0, 0, 0, 0.1],
					[1, 0, 0.8, 1, 0, 0, 0, 0.5, 0.2],
				],
			}),
		),
	);
	await frame.waitFor();
	await frame.fill("1");
	await page.locator(".studio-trigger").click();
	const sheet = page.getByTestId("motion-tools");
	await sheet.locator('[data-tool="6"]').click();
	const download = page.waitForEvent("download");
	await sheet.getByRole("button", { name: /保存项目|Save project/ }).click();
	const project = await download;
	const saved = file(
		project.suggestedFilename(),
		await readFile(await project.path()),
	);
	await page.reload();
	await page.getByTestId("try-g1").waitFor();
	await input.setInputFiles(saved);
	await frame.waitFor();
	assert.equal(await frame.inputValue(), "1");
	await btn("Robot").click();
	await page
		.locator(".mesh-list button")
		.filter({ hasText: "part.obj" })
		.waitFor();
	assert.equal(await page.locator(".warning").count(), 0);
	await input.setInputFiles(
		file("broken.xml", '<mujoco><include file="missing.xml"/></mujoco>'),
	);
	await page.locator(".modal").filter({ hasText: "missing.xml" }).waitFor();
	await title("Close").click();
	await input.setInputFiles(
		file("loop.xml", '<mujoco><include file="loop.xml"/></mujoco>'),
	);
	await page.locator(".modal").filter({ hasText: "loop.xml" }).waitFor();
	assert.deepEqual(errors, []);
	console.log("MJCF smoke passed");
} catch (e) {
	console.log((await page.locator("body").innerText()).slice(0, 650));
	throw e;
} finally {
	await browser.close();
}
