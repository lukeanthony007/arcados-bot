import { describe, expect, test } from "bun:test";
import { authorNotOptedOutSql, parametersNameOptedOutMember, participantsNotOptedOutSql, userNotOptedOutSql } from "./optOut";

const OUT = "555555555555555555";
const OTHER = "666666666666666666";
const optedOut = new Set([OUT]);

describe("parametersNameOptedOutMember", () => {
	test("finds an opted-out member's id however a tool was given it: bare, as a mention, in text, nested, or as a number", () => {
		expect(parametersNameOptedOutMember({ userId: OUT }, optedOut)).toBe(true);
		expect(parametersNameOptedOutMember({ query: `what does <@${OUT}> think` }, optedOut)).toBe(true);
		expect(parametersNameOptedOutMember({ filter: { authors: [OTHER, `<@!${OUT}>`] } }, optedOut)).toBe(true);
		expect(parametersNameOptedOutMember({ userId: Number(OUT.slice(0, 15)) }, new Set([OUT.slice(0, 15)]))).toBe(true);
	});

	test("lets other ids, plain words and an empty opt-out list through", () => {
		expect(parametersNameOptedOutMember({ userId: OTHER, limit: 20, channelId: "777777777777777777" }, optedOut)).toBe(false);
		expect(parametersNameOptedOutMember({ query: "johnny" }, optedOut)).toBe(false);
		expect(parametersNameOptedOutMember({ userId: OUT }, new Set())).toBe(false);
		expect(parametersNameOptedOutMember(null, optedOut)).toBe(false);
	});

	test("an id that only contains another number is not a match", () => {
		expect(parametersNameOptedOutMember({ x: `9${OTHER}` }, new Set([OTHER.slice(1)]))).toBe(false);
	});
});

describe("the SQL conditions", () => {
	test("each tests the opt-out switch of the members row of the column it is given", () => {
		for (const sql of [authorNotOptedOutSql("m"), participantsNotOptedOutSql("cs.participants"), userNotOptedOutSql("x.from_user")]) {
			expect(sql.startsWith("NOT EXISTS (SELECT 1 FROM members optout WHERE")).toBe(true);
			expect(sql).toContain("optout.opted_out = true");
		}
		expect(authorNotOptedOutSql("m")).toContain("optout.user_id = m.author_id");
		expect(authorNotOptedOutSql()).toContain("optout.user_id = author_id");
		expect(participantsNotOptedOutSql("cs.participants")).toContain("optout.user_id = ANY(cs.participants)");
	});
});

import { namePatternSource, namesToLookFor, speakerMayBeHeard, textNamesOptedOut, withoutOptedOutEntries } from "./optOut";

describe("textNamesOptedOut", () => {
	const identities = new Set([OUT, ...namesToLookFor(["Ada", "Al", "Ada Lovelace"])]);

	test("finds the id anywhere and a current name as a whole word, in any case", () => {
		expect(textNamesOptedOut(`close to <@${OUT}>`, identities)).toBe(true);
		expect(textNamesOptedOut("They often argue with ada about trains.", identities)).toBe(true);
		expect(textNamesOptedOut("Ada's voice is dry.", identities)).toBe(true);
	});

	test("does not match inside another word, a too-short name, or another id", () => {
		expect(textNamesOptedOut("Adaptive and cadaver", identities)).toBe(false);
		expect(textNamesOptedOut("Al went home", identities)).toBe(false);
		expect(textNamesOptedOut(`about <@${OTHER}>`, identities)).toBe(false);
		expect(textNamesOptedOut("anything", new Set())).toBe(false);
	});

	test("names that would match ordinary words are kept to three letters or more, once each", () => {
		expect(namesToLookFor([" Ada ", "ADA", "Bo", null, undefined])).toEqual(["ada"]);
		expect(namePatternSource([])).toBeUndefined();
		expect(namePatternSource(["a.b"])).toContain("a\\.b");
	});
});

describe("voice entries", () => {
	test("drops the entries of an opted-out speaker and keeps the rest, including those with no speaker", () => {
		const entries = [{ text: "a", userId: OUT }, { text: "b", userId: OTHER }, { text: "c" }];
		expect(withoutOptedOutEntries(entries, optedOut).map(entry => entry.text)).toEqual(["b", "c"]);
	});

	test("a speaker may be heard unless they opted out, and not when the list cannot be read", async () => {
		const db = (ids: string[] | "fails") => ({ optedOutUserIds: async () => { if (ids === "fails") throw new Error("down"); return new Set(ids); } });
		expect(await speakerMayBeHeard(db([OUT]), OUT)).toBe(false);
		expect(await speakerMayBeHeard(db([OUT]), OTHER)).toBe(true);
		expect(await speakerMayBeHeard(db("fails"), OTHER)).toBe(false);
	});
});
