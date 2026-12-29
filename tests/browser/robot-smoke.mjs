import { ui, text, usesG1Archive } from "./smoke-ui.mjs";
import { chromium } from "playwright-core";
import assert from "node:assert/strict";
import { tmpdir } from "node:os";
import { mkdtemp } from "node:fs/promises";
const b = await chromium.launch({
	executablePath: process.env.CHROME || "/usr/bin/google-chrome",
	args: ["--no-sandbox", "--enable-unsafe-swiftshader"],
});
const p = await b.newPage({ viewport: { width: 1500, height: 900 } });
const cd = await p.context().newCDPSession(p);
const dir = await mkdtemp(tmpdir() + "/zsp-views-");
console.log(dir);
p.setDefaultTimeout(10000);
const { title, btn, label, frame, start } = ui(p);
const errors = [];
p.on("pageerror", (e) => {
	errors.push(e);
	console.error(e);
});
p.on("console", (m) => {
	if (m.type() === "error") {
		console.log(m.text());
		errors.push(m.text());
	}
});
const shot = (name) => p.screenshot({ path: dir + "/" + name + ".png" });
async function dragOnModel() {
	const box = await p.locator(".canvas canvas").boundingBox();
	const x = box.x + box.width / 2,
		y = box.y + box.height * 0.33;
	await p.mouse.move(x, y);
	await p.mouse.down();
	await p.mouse.move(x + 38, y - 25, { steps: 4 });
	await p.mouse.up();
}
async function drop(name, folder = "references/robots") {
	// Reading a dropped directory is asynchronous. The old panel can still be
	// visible before the loading overlay first appears, even for the same URDF.
	const previous = await p.$(".motor");
	for (const type of ["dragEnter", "dragOver", "drop"])
		await cd.send("Input.dispatchDragEvent", {
			type,
			x: 550,
			y: 360,
			data: {
				items: [],
				files: [`${process.cwd()}/${folder}/${name}`],
				dragOperationsMask: 1,
			},
		});
	if (previous) await p.waitForFunction((el) => !el.isConnected, previous);
	await p.waitForSelector(".shade", { state: "hidden" });
}
try {
	// Keep one download in flight across cancellation and a second click.
	const requests = [];
	p.on("request", (req) => {
		if (req.url().includes("/g1/")) requests.push(req.url());
	});
	let release;
	const gate = new Promise((resolve) => {
		release = resolve;
	});
	// Even a corrupt archive must fall back to the original, cancellable STLs.
	await p.route("**/g1/meshes.zip", (route) =>
		route.fulfill({ body: "invalid ZIP" }),
	);
	await p.route("**/g1/head_link.STL", async (route) => {
		await gate;
		await route.continue();
	});
	const blocked = p.waitForRequest("**/g1/head_link.STL");
	await start();
	await blocked;
	await p.getByTestId("try-g1").click();
	const progress = p.locator(".modal h3").filter({ hasText: /STL.*34 \/ 35/ });
	await progress.waitFor();
	await btn("Cancel").click();
	await p.getByTestId("try-g1").click();
	await progress.waitFor();
	release();
	await frame.waitFor();
	const expectedRequests = (await usesG1Archive(p)) ? 37 : 36;
	assert.equal(requests.length, expectedRequests);
	assert.equal(new Set(requests).size, expectedRequests);
	const fps = label("Motion FPS");
	await fps.fill("37.5");
	await fps.press("Enter");
	await frame.fill("85");
	await title("Play").click();
	await p.waitForTimeout(200);
	await drop("Go2");
	await title("FL_hip_joint").waitFor();
	assert.equal(await p.locator("footer").count(), 0);
	assert.equal(await p.locator(".motor").count(), 12);
	assert(+(await label("FL_calf_joint", { exact: true }).inputValue()) < -45);
	await shot("go2");
	await drop("G1");
	await title("left_hip_pitch_joint").waitFor();
	const restored = Number(await frame.inputValue());
	assert(restored >= 85);
	await drop("G1");
	assert.equal(await frame.inputValue(), String(restored));
	await title("Display layers").click();
	for (const key of ["Inertia", "Center of mass", "Joint axes", "Collision"])
		await label(key, { exact: true }).check();
	await label("Visual geometry").uncheck();
	await shot("layers");
	await title("Display layers").click();
	await p
		.locator(".mesh-list button")
		.filter({ hasText: "head_link.STL" })
		.first()
		.click();
	await p.waitForSelector(".mesh-preview canvas");
	await shot("mesh");
	await btn("Wireframe").click();
	await p.keyboard.press("Escape");
	assert.equal(await frame.inputValue(), String(restored));
	await btn("Motion").click();
	assert.equal(await fps.inputValue(), "37.5");
	assert.equal(
		await p.getByTestId("rate-source").innerText(),
		`37.5 FPS · ${text("File override")}`,
	);
	await title("Rest pose").click();
	await btn("Robot").click();
	await title("Display layers").click();
	for (const key of ["Inertia", "Center of mass", "Joint axes", "Collision"])
		await label(key, { exact: true }).uncheck();
	await label("Visual geometry").check();
	await title("Display layers").click();
	const joint = label("left_knee_joint", { exact: true });
	await joint.scrollIntoViewIfNeeded();
	const r = await joint.boundingBox();
	await p.mouse.move(r.x + 6, r.y + r.height / 2);
	await p.mouse.down();
	await p.mouse.move(r.x + r.width * 0.45, r.y + r.height / 2, { steps: 4 });
	await p.mouse.up();
	console.log("Slider", await joint.inputValue());
	assert(+(await joint.inputValue()) > 45);
	await title("Undo").and(p.locator(":enabled")).waitFor();
	await shot("robot");
	await title("Undo").click();
	assert.equal(+(await joint.inputValue()), 0);
	await dragOnModel();
	await title("Undo").and(p.locator(":enabled")).waitFor();
	await title("Undo").click();
	await title("Orbit over links").click();
	await dragOnModel();
	assert(await title("Undo").isDisabled());
	await title("Orbit over links").click();
	await label("View direction").selectOption("Top");
	await shot("top");
	await title("Reset View").click();
	await title("Display layers").click();
	await label("Center of mass").check();
	await label("Inertia", { exact: true }).check();
	await label("Mesh files", { exact: true }).uncheck();
	await shot("mass");
	await label("Mesh files", { exact: true }).check();
	await title("Display layers").click();
	await drop("SCARA");
	await title("slide").waitFor();
	assert.equal(await p.locator(".motor").count(), 4);
	await title("Display layers").click();
	assert(await label("Inertia", { exact: true }).isDisabled());
	await title("Display layers").click();
	await drop("collada", "tests/fixtures");
	await title("test_hinge").waitFor();
	assert.equal(await p.locator(".warning").count(), 0);
	await p.locator(".mesh-list button").filter({ hasText: "part.DAE" }).click();
	// The DAE is Z-up in millimeters. Swapping Y/Z or dropping the unit breaks this.
	await p
		.locator(".mesh-preview")
		.filter({ hasText: "0.1 × 0.2 × 0.3 m" })
		.waitFor();
	assert.deepEqual(errors, []);
	console.log("robot smoke passed");
} catch (e) {
	console.log((await p.locator("body").innerText()).slice(-880));
	throw e;
} finally {
	await b.close();
}
