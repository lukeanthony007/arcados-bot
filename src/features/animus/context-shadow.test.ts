import { describe, expect, test } from "bun:test";
import {
	animusAddressOf, contextModeFrom, createContextShadow, p95Of, subjectIdsOfTurn,
	CONTEXT_SHADOW_ERROR_INTERVAL_MS, CONTEXT_SHADOW_P95_INTERVAL_MS, CONTEXT_SHADOW_SUBJECTS_MAX,
	type ContextAnswer, type ContextPort, type ContextShadowDeps,
} from "./context-shadow";

const SPEAKER = "111111111111111111";
const OTHER = "222222222222222222";
const THIRD = "333333333333333333";
const FOURTH = "444444444444444444";
const ADDRESS = "source/study/discord/ariya-bot";
const SECRET = "the-words-of-a-member-never-logged";

interface Rig {
	readonly lines: string[];
	readonly asked: string[][];
	readonly opened: string[];
	clock: number;
	readonly shadow: ReturnType<typeof createContextShadow>;
}

function rig(options: { mode?: "postgres" | "shadow"; home?: string | undefined; answer?: (subjects: readonly string[]) => ContextAnswer; openFails?: Error } = {}): Rig {
	const lines: string[] = [];
	const asked: string[][] = [];
	const opened: string[] = [];
	const state = { clock: 0 };
	const answer = options.answer ?? ((subjects: readonly string[]) => ({
		parts: subjects.flatMap(subject => [{ subject, part: "card", chars: 120 }, { subject, part: "words", chars: 300 }]),
		cut: false,
	}));
	const port: ContextPort = {
		context: request => {
			asked.push([...request.subjects]);
			return { ...answer(request.subjects), text: SECRET } as ContextAnswer;
		},
	};
	const deps: Partial<ContextShadowDeps> = {
		mode: () => options.mode ?? "shadow",
		home: () => ("home" in options ? options.home : "/home/luke/Source/study/discord/ariya-bot"),
		openPort: home => {
			if (options.openFails) throw options.openFails;
			opened.push(home);
			return port;
		},
		addressOf: () => ADDRESS,
		defer: work => work(),
		now: (() => { let t = 0; return () => (t += 2); })(),
		wallClock: () => state.clock,
		rssBytes: () => 300 * 1_048_576,
		log: line => { lines.push(line); },
	};
	const made: Rig = {
		lines, asked, opened,
		get clock() { return state.clock; },
		set clock(value: number) { state.clock = value; },
		shadow: createContextShadow(deps),
	};
	return made;
}

const turn = { speakerId: SPEAKER, content: `what about <@${OTHER}> and <@!${THIRD}> and <@${FOURTH}>`, replyToAuthorId: FOURTH };

describe("ARIYA_CONTEXT switch", () => {
	test("only shadow turns the reads on; unset, postgres and anything else leave the bot as it was", () => {
		expect(contextModeFrom(undefined)).toBe("postgres");
		expect(contextModeFrom("postgres")).toBe("postgres");
		expect(contextModeFrom("animus")).toBe("postgres");
		expect(contextModeFrom(" Shadow ")).toBe("shadow");
	});

	test("in postgres mode a turn asks nothing, opens no port and logs nothing", () => {
		const off = rig({ mode: "postgres" });
		off.shadow.observe(turn);
		expect(off.opened).toEqual([]);
		expect(off.asked).toEqual([]);
		expect(off.lines).toEqual([]);
		expect(off.shadow.stats()).toEqual({ turns: 0, failures: 0 });
	});

	test("with no Home named, shadow mode does nothing", () => {
		const noHome = rig({ home: undefined });
		noHome.shadow.observe(turn);
		expect(noHome.opened).toEqual([]);
		expect(noHome.lines).toEqual([]);
	});

	test("in shadow mode a turn asks the port for the speaker and at most two others, by their entity ids", () => {
		const on = rig();
		on.shadow.observe(turn);
		expect(on.asked).toEqual([[`${ADDRESS}:member:${SPEAKER}`, `${ADDRESS}:member:${OTHER}`, `${ADDRESS}:member:${THIRD}`]]);
		expect(CONTEXT_SHADOW_SUBJECTS_MAX).toBe(3);
	});
});

describe("what reaches the log", () => {
	test("one line a turn, with the part names, characters, time and memory, and no text, id or address", () => {
		const on = rig();
		on.shadow.observe(turn);
		on.shadow.observe({ speakerId: SPEAKER, content: "hello" });
		expect(on.lines.length).toBe(2);
		expect(on.lines[1]).toBe("[animus] context shadow: 2 parts, 420 chars (s0[card:120,words:300]), cut=false, 2.0 ms, rss 300MB");
		const everything = on.lines.join("\n");
		for (const private_ of [SECRET, SPEAKER, OTHER, THIRD, ADDRESS, "ariya-bot", "/home/"]) expect(everything).not.toContain(private_);
	});

	test("a failing read logs its code once a minute and never the error's words, and never throws", () => {
		const message = `cannot open ${SECRET} for ${SPEAKER}`;
		const broken = rig({ openFails: Object.assign(new Error(message), { code: "DOMAIN_STORE_LOCKED" }) });
		expect(() => broken.shadow.observe(turn)).not.toThrow();
		broken.shadow.observe(turn);
		expect(broken.shadow.stats()).toEqual({ turns: 0, failures: 2 });
		expect(broken.lines.length).toBe(1);
		expect(broken.lines[0]).toContain("DOMAIN_STORE_LOCKED=1");
		expect(broken.lines.join("\n")).not.toContain(SECRET);
		expect(broken.lines.join("\n")).not.toContain(SPEAKER);
		broken.clock += CONTEXT_SHADOW_ERROR_INTERVAL_MS;
		broken.shadow.observe(turn);
		expect(broken.lines.length).toBe(2);
		expect(broken.lines[1]).toContain("DOMAIN_STORE_LOCKED=3");
	});

	test("an error with no code of its own is logged as UNCODED", () => {
		const plain = rig({ openFails: new Error(SECRET) });
		plain.shadow.observe(turn);
		expect(plain.lines[0]).toContain("UNCODED=1");
		expect(plain.lines[0]).not.toContain(SECRET);
	});

	test("the p95 line comes at most once an hour, the first an hour after the first turn read", () => {
		const on = rig();
		const p95Lines = () => on.lines.filter(line => line.includes(" p95:"));
		on.shadow.observe(turn);
		on.clock += CONTEXT_SHADOW_P95_INTERVAL_MS - 1;
		on.shadow.observe(turn);
		expect(p95Lines()).toEqual([]);
		on.clock += 1;
		on.shadow.observe(turn);
		expect(p95Lines()).toEqual(["[animus] context shadow p95: 2.0 ms over the last 3 turns, max 2.0 ms, rss 300MB"]);
		on.clock += CONTEXT_SHADOW_P95_INTERVAL_MS - 1;
		on.shadow.observe(turn);
		expect(p95Lines().length).toBe(1);
	});
});

describe("subjects and addresses", () => {
	test("the speaker first, then mentions and the reply's author, once each, at most three", () => {
		expect(subjectIdsOfTurn(turn)).toEqual([SPEAKER, OTHER, THIRD]);
		expect(subjectIdsOfTurn({ speakerId: SPEAKER, content: `<@${SPEAKER}> hi`, replyToAuthorId: OTHER })).toEqual([SPEAKER, OTHER]);
		expect(subjectIdsOfTurn({ speakerId: "not-an-id", content: "hi" })).toEqual([]);
	});

	test("a Home's address is its path under the person's folder, lower-case, and none outside it", () => {
		expect(animusAddressOf("/home/luke/Source/study/discord/ariya-bot", "/home/luke")).toBe(ADDRESS);
		expect(animusAddressOf("/tmp/scratch", "/home/luke")).toBeUndefined();
		expect(animusAddressOf("/home/luke", "/home/luke")).toBeUndefined();
	});

	test("the nearest-rank p95", () => {
		const times = Array.from({ length: 100 }, (_, at) => at + 1);
		expect(p95Of(times)).toBe(95);
		expect(p95Of([])).toBe(0);
	});
});

describe("a store held for a moment", () => {
	const busy = () => Object.assign(new Error("database is locked"), { code: "SQLITE_BUSY" });
	function reader(failFirst: number, error: () => Error) {
		let calls = 0;
		const lines: string[] = [];
		const shadow = createContextShadow({
			mode: () => "shadow", home: () => "/h", addressOf: () => ADDRESS, defer: work => work(), log: line => { lines.push(line); },
			now: (() => { let t = 0; return () => (t += 1); })(), wallClock: () => 0, rssBytes: () => 1,
			openPort: () => ({ context: () => { calls += 1; if (calls <= failFirst) throw error(); return { parts: [], cut: false }; } }),
		});
		shadow.observe({ speakerId: SPEAKER, content: "hi" });
		return { calls: () => calls, lines, shadow };
	}

	test("one SQLITE_BUSY is asked again and is no failure", () => {
		const one = reader(1, busy);
		expect(one.calls()).toBe(2);
		expect(one.shadow.stats()).toEqual({ turns: 1, failures: 0 });
	});

	test("two in a row count as a failure, and any other error is not retried", () => {
		const two = reader(2, busy);
		expect(two.calls()).toBe(2);
		expect(two.shadow.stats().failures).toBe(1);
		const other = reader(1, () => Object.assign(new Error("x"), { code: "DOMAIN_STORE_LOCKED" }));
		expect(other.calls()).toBe(1);
		expect(other.shadow.stats().failures).toBe(1);
	});
});
