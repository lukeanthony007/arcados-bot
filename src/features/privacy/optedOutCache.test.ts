import { describe, expect, test } from "bun:test";
import { createOptedOutCache } from "./optedOutCache";

const ids = (...list: string[]): ReadonlySet<string> => new Set(list);

describe("createOptedOutCache", () => {
	test("fails closed: with nothing cached, a failed read throws instead of answering 'nobody opted out'", async () => {
		const cache = createOptedOutCache(async () => { throw new Error("down"); }, 1000);
		await expect(cache.ids()).rejects.toThrow("down");
	});

	test("a failed refresh keeps serving the last good answer", async () => {
		let at = 0;
		let fail = false;
		const cache = createOptedOutCache(async () => { if (fail) throw new Error("down"); return ids("a"); }, 10, () => at);
		expect([...(await cache.ids())]).toEqual(["a"]);
		at = 50;
		fail = true;
		expect([...(await cache.ids())]).toEqual(["a"]);
	});

	test("an invalidation during an in-flight read is not overwritten by that stale read", async () => {
		const release: Array<() => void> = [];
		let calls = 0;
		const truth = { current: ids() };
		const cache = createOptedOutCache(() => {
			calls += 1;
			const snapshot = truth.current;
			return new Promise<ReadonlySet<string>>(resolve => release.push(() => resolve(snapshot)));
		}, 60_000);
		const first = cache.ids();
		// The read has taken its snapshot (nobody opted out); then someone opts out and the cache is invalidated.
		truth.current = ids("u1");
		cache.invalidate();
		release[0]!();
		await Promise.resolve();
		await Promise.resolve();
		release[1]?.();
		const answer = await first;
		expect(answer.has("u1")).toBe(true);
		expect(calls).toBe(2);
		// And what is cached afterwards is the fresh answer.
		expect((await cache.ids()).has("u1")).toBe(true);
		expect(calls).toBe(2);
	});

	test("invalidate makes the next call read again even inside the time window", async () => {
		let n = 0;
		const cache = createOptedOutCache(async () => ids(`r${++n}`), 60_000);
		expect([...(await cache.ids())]).toEqual(["r1"]);
		expect([...(await cache.ids())]).toEqual(["r1"]);
		cache.invalidate();
		expect([...(await cache.ids())]).toEqual(["r2"]);
	});
});
