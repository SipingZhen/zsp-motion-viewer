import { afterEach, expect, it, vi } from "vitest";
import { BuiltinAssets } from "./builtinMeshes";
import { createPreload } from "./preload";

afterEach(() => {
	vi.useRealTimers();
	vi.unstubAllGlobals();
});

function stall(_url: string, { signal }: { signal: AbortSignal }) {
	return new Promise<Response>((_, reject) => {
		signal.addEventListener("abort", () => reject(signal.reason), {
			once: true,
		});
	});
}

it("detaches cancelled foreground jobs while retaining one shared request", async () => {
	const fetch = vi.fn(stall);
	vi.stubGlobal("fetch", fetch);
	const preload = createPreload();
	const warm = preload.g1.warm();
	for (let i = 0; i < 4; i++) {
		const controller = new AbortController();
		const job = preload.g1.borrow(controller.signal, () => {});
		controller.abort();
		await expect(job).rejects.toMatchObject({ name: "AbortError" });
	}
	expect(fetch).toHaveBeenCalledTimes(1);
	const request = fetch.mock.calls[0][1].signal;
	expect(request.aborted).toBe(false);
	preload.clear();
	expect(request.aborted).toBe(true);
	await warm;
	expect(fetch).toHaveBeenCalledTimes(1);
});

it("retries a stalled mesh once and keeps the other files for a later retry", async () => {
	vi.useFakeTimers();
	vi.stubGlobal("Worker", undefined);
	const fetch = vi.fn(async (url: string, options: { signal: AbortSignal }) => {
		if (url.endsWith(".urdf"))
			return new Response('<mesh filename="a.STL"/><mesh filename="b.STL"/>');
		if (url.endsWith("b.STL")) return stall(url, options);
		return new Response("a");
	});
	vi.stubGlobal("fetch", fetch);
	const assets = new BuiltinAssets();
	const load = () =>
		assets.prepare("g1", new AbortController().signal, () => {});
	const failed = expect(load()).rejects.toThrow("Timeout: b.STL");
	await vi.runAllTimersAsync();
	await failed;
	expect(fetch.mock.calls.map(([path]) => path.split("/").pop())).toEqual([
		"G1.urdf",
		"a.STL",
		"b.STL",
		"b.STL",
	]);
	fetch.mockResolvedValueOnce(new Response("b"));
	await expect(load()).resolves.toMatchObject({ deferred: true });
	expect(fetch).toHaveBeenCalledTimes(5);
	expect(await assets.files.get("b.STL")?.text()).toBe("b");
	expect(vi.getTimerCount()).toBe(0);
});

it("queues every G1 mesh before any mesh finishes downloading", async () => {
	vi.useFakeTimers();
	vi.stubGlobal("Worker", undefined);
	const controller = new AbortController();
	const names = Array.from({ length: 35 }, (_, i) => `${i}.STL`);
	const urdf = names.map((name) => `<mesh filename="${name}"/>`).join("");
	const fetch = vi.fn((url: string, options: { signal: AbortSignal }) =>
		url.endsWith(".urdf")
			? Promise.resolve(new Response(urdf))
			: stall(url, options),
	);
	vi.stubGlobal("fetch", fetch);
	const pending = new BuiltinAssets().prepare(
		"g1",
		controller.signal,
		() => {},
	);
	await vi.advanceTimersByTimeAsync(0);
	const requested = fetch.mock.calls.map(([url]) => url.split("/").pop());
	controller.abort();
	await expect(pending).rejects.toMatchObject({ name: "AbortError" });
	expect(requested).toEqual(["G1.urdf", ...names]);
	expect(vi.getTimerCount()).toBe(0);
});

it.each(["Bumi.urdf", "meshes.zip"])(
	"starts both Bumi transfers together and retries only the missing %s",
	async (missing) => {
		vi.stubGlobal("Worker", undefined);
		const fetch = vi.fn(
			async (url: string) =>
				new Response("data", { status: url.endsWith(missing) ? 404 : 200 }),
		);
		vi.stubGlobal("fetch", fetch);
		const assets = new BuiltinAssets();
		const load = () =>
			assets.prepare("bumi", new AbortController().signal, () => {});
		const first = load();
		expect(fetch).toHaveBeenCalledTimes(2);
		await expect(first).rejects.toThrow("HTTP 404");
		fetch.mockResolvedValueOnce(new Response("ok"));
		await expect(load()).resolves.toMatchObject({ deferred: true });
		expect(fetch).toHaveBeenCalledTimes(3);
		expect(fetch.mock.calls[2][0]).toMatch(missing);
	},
);
