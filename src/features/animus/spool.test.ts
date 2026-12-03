import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createAnimusSpool, ANIMUS_SPOOL_LOG_INTERVAL_MS } from "./spool";

// Risk R2: nothing here may touch a live Home. The spool takes its Home from ARIYA_ANIMUS_HOME alone, so a test that finds it set elsewhere stops.
const ENV_HOME = process.env.ARIYA_ANIMUS_HOME;
if (ENV_HOME !== undefined && ENV_HOME !== "" && !ENV_HOME.startsWith("/tmp/")) throw new Error("ARIYA_ANIMUS_HOME must begin with /tmp/ to run these tests (a live Home is never a test's).");

const ROOT = mkdtempSync("/tmp/ariya-animus-spool-test-");
afterAll(() => rmSync(ROOT, { recursive: true, force: true }));
beforeAll(() => { delete process.env.ARIYA_ANIMUS_HOME; });

/** A folder that holds an Animus Home as far as the spool writer checks (`.agents/memory/agent.json`). */
function scratchHome(name: string): string {
	const home = join(ROOT, name);
	mkdirSync(join(home, ".agents", "memory"), { recursive: true });
	writeFileSync(join(home, ".agents", "memory", "agent.json"), "{}");
	return home;
}

const item = { id: "m1", content: "words that must never reach a log" };

describe("the port is off", () => {
	test("with no Home set nothing is written or counted, and the answer is false", () => {
		const spool = createAnimusSpool({ home: () => undefined });
		expect(spool.writeItems("messages", [item])).toBe(false);
		expect(spool.stats()).toEqual({ itemsWritten: 0, filesWritten: 0, failures: 0, failuresByCode: {} });
	});
});

describe("writing into a scratch Home", () => {
	test("one call is one inbox file with one JSON line an item, and the store's .gitignore is completed first", () => {
		const home = scratchHome("ok");
		const spool = createAnimusSpool({ home: () => home });
		expect(spool.writeItems("messages", [item, { id: "m2", content: null }])).toBe(true);
		const folder = join(home, ".agents", "memory", "inbox", "messages");
		const files = readdirSync(folder);
		expect(files).toHaveLength(1);
		expect(files[0]).toMatch(/^\d{13}-\d+-\d{6}\.jsonl$/);
		expect(readFileSync(join(folder, files[0]!), "utf8").trimEnd().split("\n").map(line => JSON.parse(line))).toEqual([item, { id: "m2", content: null }]);
		expect(readFileSync(join(home, ".agents", "memory", ".gitignore"), "utf8")).toContain("inbox/");
		expect(spool.stats()).toMatchObject({ itemsWritten: 2, filesWritten: 1, failures: 0 });
	});

	test("an empty list writes nothing", () => {
		const home = scratchHome("empty");
		const spool = createAnimusSpool({ home: () => home });
		expect(spool.writeItems("messages", [])).toBe(false);
		expect(existsSync(join(home, ".agents", "memory", "inbox"))).toBe(false);
	});

	test("a .gitignore that cannot be completed counts PORT_GITIGNORE_INCOMPLETE, writes nothing and does not throw", () => {
		const home = scratchHome("ignore-blocked");
		mkdirSync(join(home, ".agents", "memory", ".gitignore"));
		const spool = createAnimusSpool({ home: () => home, log: () => {} });
		expect(spool.writeItems("messages", [item])).toBe(false);
		expect(spool.stats().failuresByCode).toEqual({ PORT_GITIGNORE_INCOMPLETE: 1 });
		expect(existsSync(join(home, ".agents", "memory", "inbox"))).toBe(false);
	});

	test("a folder that is no Home counts PORT_NOT_A_HOME", () => {
		const spool = createAnimusSpool({ home: () => join(ROOT, "nowhere"), log: () => {} });
		expect(spool.writeItems("messages", [item])).toBe(false);
		expect(spool.stats().failuresByCode).toEqual({ PORT_NOT_A_HOME: 1 });
	});
});

describe("failure logging", () => {
	const failing = (error: unknown) => () => { throw error; };

	test("failures within a minute give one line; the next failure after the minute gives another that counts what was missed", () => {
		let now = 1_000_000;
		const lines: string[] = [];
		const spool = createAnimusSpool({
			home: () => "/tmp/not-used", write: failing(Object.assign(new Error(`could not write ${item.content}`), { code: "PORT_FILE_TOO_LARGE" })),
			now: () => now, log: line => lines.push(line),
		});
		for (let n = 0; n < 5; n += 1) { now += 1_000; spool.writeItems("messages", [item]); }
		expect(lines).toHaveLength(1);
		now += ANIMUS_SPOOL_LOG_INTERVAL_MS;
		spool.writeItems("messages", [item]);
		expect(lines).toHaveLength(2);
		expect(lines[1]).toContain("5 write failure(s) since the last line"); // the first line covered 1 failure; failures 2 to 5 plus this one: 5
		expect(lines[1]).toContain("6 in all");
		expect(lines[1]).toContain("PORT_FILE_TOO_LARGE=6");
	});

	test("a line never carries an item's text or an error's message", () => {
		const lines: string[] = [];
		const spool = createAnimusSpool({ home: () => "/tmp/not-used", write: failing(new Error(`bad ${item.content}`)), now: () => 1, log: line => lines.push(line) });
		spool.writeItems("messages", [item]);
		expect(lines.join("\n")).not.toContain("never reach");
		expect(lines.join("\n")).not.toContain("bad");
		expect(spool.stats().failuresByCode).toEqual({ UNCODED: 1 });
	});

	test("a thrown non-error and a log that throws are both swallowed", () => {
		const spool = createAnimusSpool({ home: () => "/tmp/not-used", write: failing("a string"), now: () => 1, log: () => { throw new Error("log is down"); } });
		expect(() => spool.writeItems("messages", [item])).not.toThrow();
		expect(spool.stats().failures).toBe(1);
	});
});
