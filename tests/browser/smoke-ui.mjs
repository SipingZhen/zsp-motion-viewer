import assert from "node:assert/strict";
import { translate } from "../../src/i18n/labels.ts";

const lang = process.env.VIEWER_LANG ?? "zh";
assert(["zh", "en"].includes(lang));
export const text = (key) => translate(lang, key) ?? key;

// Only production builds include the generated G1 archive.
export async function usesG1Archive(page) {
	return (await page.locator('script[src$="/@vite/client"]').count()) === 0;
}

export function ui(p) {
	const title = (key) => p.getByTitle(text(key), { exact: true });
	const btn = (key) => p.getByRole("button", { name: text(key), exact: true });
	const label = (key, options) => p.getByLabel(text(key), options);
	const frame = p.getByTestId("frame-index");
	async function start() {
		await p.goto(process.env.URL || "http://localhost:5173");
		await p.getByTestId("try-g1").waitFor();
		assert.match(await p.getByTestId("try-g1").innerText(), /试用 Unitree G1/);
		if (lang === "en") await p.getByTitle("Switch to English").click();
		await p
			.locator(lang === "zh" ? 'html[lang="zh-CN"]' : 'html[lang="en"]')
			.waitFor();
		assert.equal(
			(await p.getByTestId("try-g1").innerText()).trim(),
			text("Try Unitree G1"),
		);
	}
	return { title, btn, label, frame, start };
}
