import { describe, expect, test } from "bun:test";
import { buildMessageItem, buildMembershipItem } from "./items";
import { digestLine, digestOfRows, digestRowOfLine, diffDigestRows, digestSql, historyRowsSql, homeDigestValues } from "./history-digest";

describe("the Home's side of the digest line", () => {
	test("a message as the adapter stores it: ids as text, the time as whole milliseconds, the text as its md5", () => {
		// 2024-06-24T12:00:00Z is 1719230400 s; md5("hello") = 5d41402abc4b2a76b9719d911017c592 (both from coreutils).
		const stored = { id: "9", guild: "1", channel: "2", author: "3", created_at: "2024-06-24T12:00:00.123Z", attachments: 0, content: "hello" };
		expect(digestLine({ key: "9", values: homeDigestValues("message", stored) })).toBe("9|1|2|3|1719230400123|||0|5d41402abc4b2a76b9719d911017c592");
	});

	test("an item built from a deleted message, and from a blank one, leaves the content empty in the line", () => {
		const row = { id: "9", guild_id: "1", channel_id: "2", author_id: "3", created_at: "2024-06-24T12:00:00Z", edited_at: null, attachments: ["a"], referenced_message_id: "8" };
		const keep = (item: Record<string, unknown>) => Object.fromEntries(Object.entries(item).filter(([, value]) => value !== null && value !== ""));
		const deleted = homeDigestValues("message", keep(buildMessageItem({ ...row, content: "hello", active: false })));
		const blank = homeDigestValues("message", keep(buildMessageItem({ ...row, content: " \n\t ", active: true })));
		expect(deleted).toEqual(["1", "2", "3", "1719230400000", "", "8", "1", ""]);
		expect(blank).toEqual(deleted);
	});

	test("a membership's roles are joined without empty ones and its missing nick is nothing", () => {
		const item = buildMembershipItem({ guild_id: "1", user_id: "3", username: "u", display_name: null, global_name: null, nick: "", bot: false, joined_at: new Date("2024-06-24T12:00:00Z"), active: true, roles: ["5", "", "6"] });
		const stored = Object.fromEntries(Object.entries(item).filter(([, value]) => value !== null));
		expect(homeDigestValues("membership", stored)).toEqual(["1", "3", "", "1719230400000", "true", "5,6"]);
	});
});

describe("the digest of a kind", () => {
	test("is the sha256 of the lines in key order, whatever order the rows come in", () => {
		const rows = [{ key: "2", values: ["y"] }, { key: "1", values: ["x"] }];
		expect(digestOfRows(rows)).toBe("bb24e858035e4d1baf4a12a735561346a40ea917acafa58b7d82312751243a8e");
		expect(digestOfRows([])).toBe("e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855");
	});

	test("Postgres's `key|rest` splits back to the same values the Home computes, empty fields kept", () => {
		expect(digestRowOfLine("9", "1||3|").values).toEqual(["1", "", "3", ""]);
	});
});

describe("the difference between the two sides", () => {
	test("counts keys by the field that differs, and names the keys to send again", () => {
		const base = ["1", "2", "3", "1719230400000", "", "", "0", "aa"];
		const changed = (at: number, value: string) => base.map((one, index) => (index === at ? value : one));
		const postgres = [
			{ key: "10", values: base }, { key: "11", values: base }, { key: "12", values: base }, { key: "13", values: base },
		];
		const home = [
			{ key: "10", values: base }, { key: "11", values: changed(7, "bb") }, { key: "12", values: changed(3, "1").map((one, index) => (index === 7 ? "cc" : one)) },
			{ key: "99", values: base },
		];
		const difference = diffDigestRows("message", postgres, home);
		expect(difference.missing).toBe(1);
		expect(difference.extra).toBe(1);
		expect(difference.fields).toEqual({ content: 2, created_at: 1 });
		expect([...difference.toRespool].sort()).toEqual(["11", "12", "13"]);
	});
});

describe("opt-out in the history load", () => {
	test("a member's row is read with opted_out, true when any row of the user says so, so a backfill cannot opt them back in", () => {
		expect(historyRowsSql("member")).toContain("user_opted_out AS opted_out");
		expect(historyRowsSql("member")).toContain("bool_or(opted_out) OVER (PARTITION BY user_id)");
		expect(digestSql("member")).toContain("CASE WHEN user_opted_out THEN 'true' ELSE '' END");
	});

	test("the Home's digest value for the field is 'true' only for an opted-out member", () => {
		const stored = { username: "ann", display_name: "Ann", bot: "false" };
		expect(homeDigestValues("member", { ...stored, opted_out: "true" }).at(-1)).toBe("true");
		expect(homeDigestValues("member", { ...stored, opted_out: null }).at(-1)).toBe("");
	});
});
