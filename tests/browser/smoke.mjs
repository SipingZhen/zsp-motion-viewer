import assert from "node:assert/strict";
import { cp, mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { chromium } from "playwright-core";
import { text, ui, usesG1Archive } from "./smoke-ui.mjs";

const b = await chromium.launch({
	executablePath: process.env.CHROME || "/usr/bin/google-chrome",
	args: ["--no-sandbox", "--enable-unsafe-swiftshader"],
});
const tmp = await mkdtemp(`${tmpdir()}/zsp-`);
const p = await b.newPage({ viewport: { width: 1440, height: 900 } });
const { title, btn, label, frame, start } = ui(p);
const errors = [];
p.setDefaultTimeout(7000);
const file = p.locator("input[type=file]").first();
const inject = async (name) => {
	await file.setInputFiles(name);
	await p
		.locator("footer .name strong")
		.filter({ hasText: name.split("/").pop() })
		.waitFor();
	await p.waitForSelector("footer");
	await p.waitForSelector(".shade", { state: "hidden" });
	assert.equal(await frame.inputValue(), "0");
};
try {
	p.on("pageerror", (e) => {
		console.error(e);
		errors.push(e);
	});
	p.on("console", (m) => {
		if (m.type() === "error") {
			console.error(m.text());
			errors.push(m.text());
		}
	});
	const g1Requests = [];
	p.on("request", (req) => {
		if (req.url().includes("/g1/")) g1Requests.push(req.url());
	});
	await start();
	await p.waitForSelector(".welcome");
	await p.waitForFunction(() =>
		["g1", "bumi", "human"].every(
			(name) => performance.getEntriesByName(`${name}-ready`).length,
		),
	);
	assert.equal(await p.locator(".shade, footer, .parked").count(), 0);
	await title("Help").click();
	const links = p.locator(".modal a[href$='.txt']");
	assert.equal(await links.count(), 3);
	for (const [index, expected] of [
		"个人非商业使用许可协议",
		"Personal Non-Commercial License",
		"Third-party notices",
	].entries()) {
		const link = links.nth(index);
		assert.equal(await link.getAttribute("target"), "_blank");
		const url = await link.evaluate((el) => el.href);
		assert.equal(new URL(url).origin, new URL(p.url()).origin);
		const response = await p.request.get(url);
		assert.equal(response.status(), 200);
		assert.ok((await response.text()).includes(expected));
	}
	await p.locator(".modal .close").click();
	await p.getByTestId("try-g1").waitFor();
	await p.screenshot({ path: "/tmp/empty.png" });
	const expectedRequests = (await usesG1Archive(p)) ? 2 : 36;
	assert.equal(g1Requests.length, expectedRequests);
	assert.equal(new Set(g1Requests).size, expectedRequests);
	await p.getByTestId("try-g1").click();
	await p.waitForSelector("footer");
	assert.equal(g1Requests.length, expectedRequests);
	assert.equal(await p.locator(".parked").count(), 0);
	await p.screenshot({ path: "/tmp/work.png" });
	// Folder overrides should affect the three untimed arm clips only.
	await title("Arms/Raise.npz").click();
	await btn("Folder").click();
	await label("Motion FPS").fill("50");
	await label("Motion FPS").press("Enter");
	for (const [name, rate] of [
		["Arms/Raise.npz", 50],
		["Arms/Curl.npz", 50],
		["Arms/Reach.npz", 50],
		["Core/Twist.npz", 30],
		["Greeting/Bow.npz", 100],
		["Examples/Wave", 60],
		["Examples/Walk", 60],
	]) {
		await title(name).click();
		assert.equal(
			await p.locator("footer .name small").innerText(),
			`${rate} FPS`,
		);
	}
	const xyz = async () =>
		(await p.getByTestId("root-xyz").innerText())
			.trim()
			.split(/\s+/)
			.map(Number);
	const first = await xyz();
	await frame.fill("40");
	const support = await xyz();
	await frame.fill("180");
	const mid = await xyz();
	await frame.fill("359");
	const end = await xyz();
	assert(end[0] - first[0] > 2);
	assert(Math.abs(mid[1] - first[1]) > 0.04);
	assert(mid[2] > support[2] + 0.01);
	await frame.fill("0");
	await title("Play").click();
	await p.waitForFunction(
		() =>
			Number(document.querySelector('[data-testid="frame-index"]').value) > 1,
	);
	await title("Pause").click();
	await title("Stop").click();
	await title("Next frame").click();
	assert.equal(await frame.inputValue(), "1");
	await btn("Robot").click();
	await title("left_knee_joint").click();
	await frame.fill("80");
	await label("before").fill("4");
	await label("after").fill("4");
	const input = p.locator(".inspector input").first();
	await input.fill("42");
	await input.press("Enter");
	await title("Undo").click();
	assert.notEqual(await input.inputValue(), "42");
	await title("Redo").click();
	assert.equal(await input.inputValue(), "42");
	await btn("Origin").click();
	await btn("Ground").click();
	await p.waitForSelector(".distance");
	await p.screenshot({ path: "/tmp/edit.png" });
	await title("Export").click();
	const dl = p.waitForEvent("download");
	await btn("NPZ").click();
	const exportPath = `${tmp}/edit.npz`;
	await (await dl).saveAs(exportPath);
	await inject(exportPath);
	await frame.fill("80");
	await btn("Robot").click();
	await title("left_knee_joint").click();
	assert.equal(await input.inputValue(), "42");
	console.log("Edited NPZ", exportPath);
	await title("New session").click();
	await btn("Clear session").click();
	// A whole directory opens in one pass, with independent file and folder clocks.
	// Keep the default suite runnable without the optional external dataset.
	const directory = process.env.LAFAN1
		? `${process.cwd()}/references/motions/G1`
		: `${tmp}/G1`;
	if (!process.env.LAFAN1) {
		await mkdir(`${directory}/LAFAN1`, { recursive: true });
		for (const name of ["wave_60fps.npy", "walk_forward.npz"])
			await cp(`references/motions/G1/${name}`, `${directory}/${name}`);
		const rows = Array.from({ length: 180 }, (_, i) =>
			[i / 90, 0, 0.8, 0, 0, 0, 1, ...Array(29).fill(0)].join(","),
		).join("\n");
		for (const name of ["dance1_subject1.csv", "walk1_subject1.csv"])
			await writeFile(`${directory}/LAFAN1/${name}`, rows);
	}
	const cd = await p.context().newCDPSession(p);
	for (const type of ["dragEnter", "dragOver", "drop"])
		await cd.send("Input.dispatchDragEvent", {
			type,
			x: 550,
			y: 360,
			data: {
				items: [],
				files: [directory],
				dragOperationsMask: 1,
			},
		});
	const source = p.getByTestId("rate-source");
	const fps = label("Motion FPS");
	const setRate = async (rate) => {
		await fps.fill(rate);
		await fps.press("Enter");
	};
	await p
		.locator("footer .name strong")
		.filter({ hasText: "dance1_subject1.csv" })
		.waitFor({ timeout: 20000 });
	assert.equal(await p.locator(".modal").count(), 0);
	assert.equal(await frame.inputValue(), "0");
	assert.equal(await source.innerText(), "30 FPS · LAFAN1");
	await frame.fill("150");
	await btn("Folder").click();
	await setRate("25");
	assert.equal(await frame.inputValue(), "150");
	await btn("File").click();
	await setRate("48");
	assert.equal(await source.innerText(), `48 FPS · ${text("File override")}`);
	await title("G1/LAFAN1/walk1_subject1.csv").click();
	assert.equal(await source.innerText(), `25 FPS · ${text("Rate folder")}`);
	await btn("Folder").click();
	await label("Settings folder").selectOption("G1");
	await setRate("40");
	await title("G1/wave_60fps.npy").click();
	assert.equal(await source.innerText(), `40 FPS · ${text("Rate folder")}`);
	await title("G1/walk_forward.npz").click();
	assert.match(
		await source.innerText(),
		new RegExp(`^60 FPS · ${text("Rate file")}`),
	);
	await title("G1/LAFAN1/dance1_subject1.csv").click();
	assert.equal(await source.innerText(), `48 FPS · ${text("File override")}`);
	await setRate("");
	assert.equal(await source.innerText(), `25 FPS · ${text("Rate folder")}`);
	await btn("Folder").click();
	await title("Reset settings for this scope").click();
	await btn("File").click();
	assert.equal(await source.innerText(), `40 FPS · ${text("Rate folder")}`);
	await p.getByText(text("Units & orientation")).click();
	const lengthUnit = label("Length", { exact: true });
	const baseHeight = (await xyz())[2];
	await lengthUnit.selectOption("0.01");
	assert(Math.abs((await xyz())[2] - baseHeight * 0.01) < 0.001);
	await lengthUnit.selectOption("");
	assert.equal((await xyz())[2], baseHeight);
	await btn("Field mapping…").scrollIntoViewIfNeeded();
	await p.screenshot({ path: "/tmp/settings.png" });
	await btn("Field mapping…").click();
	await btn("Cancel").click();
	await title("New session").click();
	await btn("Clear session").click();
	const json = `${tmp}/case.json`;
	await writeFile(
		json,
		JSON.stringify({
			joint_pos: [[0], [0.2]],
			joint_names: ["left_knee_joint"],
			objects: [
				{
					name: "Ball",
					positions: [
						[1, 0, 0],
						[1, 0, 1],
					],
				},
			],
		}),
	);
	const unknown = `${tmp}/alternate.json`;
	await writeFile(
		unknown,
		JSON.stringify({
			custom: [
				[1, 2, 3],
				[4, 5, 6],
			],
			dt: 0.02,
		}),
	);
	await file.setInputFiles([unknown, json]);
	await title("case.json").waitFor();
	assert.equal(await p.locator(".modal").count(), 0);
	await btn("Map fields…").click();
	await label("Root position").selectOption("custom");
	await btn("Add as new clip").click();
	assert.equal(await source.innerText(), `50 FPS · ${text("Rate file")} · dt`);
	assert.deepEqual(await xyz(), [1, 2, 3]);
	await title("case.json").click();
	await btn("Scene").click();
	await btn("Ball").click();
	await title("Next frame").click();
	assert.equal(await label("Z · m").inputValue(), "1");
	await btn("Box").click();
	await btn("Animate in a copy").click();
	await title("Next frame").click();
	const z = label("Z · m");
	await z.fill("1.75");
	await z.press("Enter");
	await title("Previous frame").click();
	assert.equal(await z.inputValue(), "0.12");
	await title("Next frame").click();
	assert.equal(await z.inputValue(), "1.75");
	await title("New session").click();
	await btn("Clear session").click();
	await p.locator("input[type=file]").last().setInputFiles("public/g1");
	await title("left_knee_joint").waitFor();
	assert.match(await p.locator("body").innerText(), /39 (links|个连杆)/);
	if (process.env.NUMPY)
		for (const ext of ["npz", "npy", "csv"]) await inject(`/tmp/g1.${ext}`);
	await title("New session").click();
	await btn("Clear session").click();
	await file.setInputFiles("public/g1/head_link.STL");
	await btn("head_link.STL").waitFor();
	const triangle = Buffer.from(
		new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]).buffer,
	);
	const gltf = {
		asset: { version: "2.0" },
		buffers: [{ byteLength: 36 }],
		bufferViews: [{ buffer: 0, byteLength: 36 }],
		accessors: [
			{
				bufferView: 0,
				componentType: 5126,
				count: 3,
				type: "VEC3",
				max: [1, 1, 0],
				min: [0, 0, 0],
			},
		],
		meshes: [{ primitives: [{ attributes: { POSITION: 0 } }] }],
		nodes: [{ mesh: 0 }],
		scenes: [{ nodes: [0] }],
		scene: 0,
	};
	const raw = JSON.stringify(gltf);
	const chunk = Buffer.from(raw.padEnd(Math.ceil(raw.length / 4) * 4));
	const glb = Buffer.concat([
		Buffer.from(
			new Uint32Array([
				0x46546c67,
				2,
				28 + chunk.length + 36,
				chunk.length,
				0x4e4f534a,
			]).buffer,
		),
		chunk,
		Buffer.from(new Uint32Array([36, 0x004e4942]).buffer),
		triangle,
	]);
	gltf.buffers[0].uri = "file.bin";
	for (const [name, data] of Object.entries({
		"mesh.obj": "v 0 0 0\nv 1 0 0\nv 0 1 0\nf 1 2 3",
		"file.bin": triangle,
		"tri.gltf": JSON.stringify(gltf),
		"tri.glb": glb,
	}))
		await writeFile(`${tmp}/${name}`, data);
	await file.setInputFiles(
		["mesh.obj", "file.bin", "tri.gltf", "tri.glb"].map((n) => `${tmp}/${n}`),
	);
	for (const name of ["mesh.obj", "tri.gltf", "tri.glb"])
		await btn(name).waitFor();
	await file.setInputFiles("public/g1/G1.urdf");
	await p.waitForSelector(".modal");
	assert.match(await p.locator(".modal").innerText(), /Missing mesh|缺少网格/);
	assert.deepEqual(errors, []);
	console.log("smoke passed");
} catch (e) {
	console.log((await p.locator("body").innerText()).slice(-650));
	throw e;
} finally {
	await b.close();
}
