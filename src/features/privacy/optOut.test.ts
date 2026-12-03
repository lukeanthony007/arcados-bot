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
