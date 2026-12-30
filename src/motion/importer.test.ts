/// <reference types="vite/client" />
import { afterEach, expect, it, vi } from "vitest";
import bvh from "../../tests/fixtures/review-cases/one.bvh?raw";
import { readBvh } from "./bvh";
import { readMotion } from "./importer";

afterEach(() => vi.unstubAllGlobals());

const json = () =>
	new File([JSON.stringify({ joint_pos: [[1]] }).padEnd(256000)], "one.json");

it("can open large motion and BVH files when worker construction is blocked", async () => {
	vi.stubGlobal(
		"Worker",
		class {
			constructor() {
				throw Error("Workers blocked");
			}
		},
	);
	const { signal } = new AbortController();
	expect((await readMotion(json(), signal))[0].fields.joint_pos).toEqual([[1]]);
	const file = new File([bvh.padEnd(256000)], "one.bvh");
	expect((await readBvh(file.name, file, signal)).clip.rows).toHaveLength(3);
});

it("retries locally only for worker startup failures and terminates each worker", async () => {
	const terminate = vi.fn();
	let fail = true;
	vi.stubGlobal(
		"Worker",
		class {
			terminate = terminate;
			onerror?: (e: Event) => void;
			onmessage?: (e: MessageEvent) => void;
			postMessage() {
				if (fail) this.onerror?.(new Event("error"));
				else
					this.onmessage?.(
						new MessageEvent("message", { data: { error: "Invalid motion" } }),
					);
			}
		},
	);
	const file = json();
	const read = vi.spyOn(file, "text");
	const controller = new AbortController();
	await readMotion(file, controller.signal);
	fail = false;
	await expect(readMotion(file, controller.signal)).rejects.toThrow(
		"Invalid motion",
	);
	fail = true;
	const cancelled = readMotion(file, controller.signal);
	controller.abort();
	await expect(cancelled).rejects.toThrow();
	expect(read).toHaveBeenCalledTimes(1);
	expect(terminate).toHaveBeenCalledTimes(3);
});
