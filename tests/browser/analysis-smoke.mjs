import assert from "node:assert/strict";
import { chromium } from "playwright-core";
import { text, ui } from "./smoke-ui.mjs";

const b = await chromium.launch({
	executablePath: process.env.CHROME || "/usr/bin/google-chrome",
	args: ["--no-sandbox", "--enable-unsafe-swiftshader"],
});
try {
	const p = await b.newPage({ viewport: { width: 1440, height: 900 } });
	p.setDefaultTimeout(7000);
	const errors = [];
	p.on("pageerror", (e) => errors.push(e));
	const { title, btn, label, frame, start } = ui(p);
	const pick = (n, k, v) => label(`Curve ${n} ${k}`).selectOption(v);
	await start();
	await p.getByTestId("try-g1").click();
	await pick(1, "source", "Joint");
	await pick(1, "name", "left_knee_joint");
	await title("Expand analysis").click();
	await title("Add curve").click();
	await pick(2, "name", "right_knee_joint");
	await title("Add curve").click();
	await pick(3, "name", "left_knee_joint");
	await pick(3, "metric", "Velocity");
	assert.equal(await p.locator(".plot").count(), 2);
	assert.equal(await p.locator(".curve-value").count(), 3);
	await p.locator(".plot").first().click();
	assert(Math.abs(Number(await frame.inputValue()) - 180) <= 1);
	await title("Zoom in X axis").click();
	await title("Zoom in X axis").click();
	assert.match(await p.locator(".zoom-reset").innerText(), /×/);
	await title("Reset X axis zoom").click();
	assert.equal(await p.locator(".zoom-reset").count(), 0);
	await p.screenshot({ path: "/tmp/zsp-analysis.png" });
	await pick(3, "source", "Link");
	await pick(3, "name", "left_ankle_roll_link");
	await pick(3, "metric", "Link Z speed");
	assert.match(await p.locator(".curve-value").last().innerText(), /m\/s/);
	await title("Remove curve 3").click();
	await title("Collapse analysis").click();
	await p.locator(".analysis").scrollIntoViewIfNeeded();
	await title("Add new XY axis").click();
	assert.equal(await p.locator(".plot").count(), 2);
	assert.equal(await p.locator(".curve-value").count(), 3);
	await btn("Motion").click();
	await p.locator(".asset button", { hasText: "Squat" }).click();
	assert.equal(await p.locator(".plot").count(), 2);
	assert.equal(await p.locator(".curve-value").count(), 3);
	await p.locator(".asset button", { hasText: "Rest pose" }).click();
	await p.locator(".asset button", { hasText: "Walk" }).click();
	await p.locator(".plot").first().waitFor();
	assert.equal(await p.locator(".plot").count(), 2);
	assert.equal(await p.locator(".curve-value").count(), 3);
	const [pop] = await Promise.all([
		p.waitForEvent("popup"),
		title("Pop out to separate window").click(),
	]);
	await pop.locator(".plot").first().waitFor();
	assert.equal(await pop.locator(".plot").count(), 2);
	assert.equal(await pop.locator(".curve-value").count(), 3);
	await pop.locator(".plot").first().click();
	assert(Math.abs(Number(await frame.inputValue()) - 180) <= 2);
	await p.locator(".asset button", { hasText: "Squat" }).click();
	assert.equal(await pop.locator(".plot").count(), 2);
	assert.equal(await pop.locator(".curve-value").count(), 3);
	await pop.close();
	await p.locator(".plot").first().waitFor();
	assert.equal(await p.locator(".plot").count(), 2);
	assert.equal(await p.locator(".curve-value").count(), 3);
	await p.locator(".asset button", { hasText: "Walk" }).click();
	await p.screenshot({ path: "/tmp/zsp-small.png" });
	await title("Follow viewport selection").click();
	await frame.fill("80");
	await btn("Robot").click();
	await title("left_knee_joint").click();
	const joint = p.locator(".inspector input").first();
	const read = async (n) => {
		await frame.fill(String(n));
		return Number(await joint.inputValue());
	};
	const before = await read(77),
		edge = await read(73),
		v = await read(80);
	await joint.fill(String(v + 8));
	await joint.press("Enter");
	assert(
		Math.abs((await read(77)) - before - 8 * (4 / 7) ** 2 * (3 - 8 / 7)) <
			0.001,
	);
	assert.equal(await read(73), edge);
	await frame.fill("80");
	await label("before").fill("0");
	await p.getByText(text("Reapply last transition")).click();
	assert.equal(await read(77), before);
	assert(Math.abs((await read(80)) - v - 8) < 0.001);
	await title("Undo").click();
	await title("Undo").click();
	await label("before").fill("6");
	assert.equal(await read(77), before);
	await frame.fill("80");
	const end = label("Apply offset through frame");
	await end.fill("110");
	await end.press("Enter");
	assert.match(await p.getByTestId("transition-range").innerText(), /74–116/);
	assert.deepEqual(errors, []);
	console.log("Analysis and smoothing passed");
} finally {
	await b.close();
}
