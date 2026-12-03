import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
	ANIMUS_SPOOL_SOURCE,
	buildChannelItem,
	buildGuildItem,
	buildMemberItem,
	buildMembershipItem,
	buildMessageItem,
	isoInstantOrNull,
	type MemberRow,
	type MessageRow,
} from "./items";

const kinds = JSON.parse(readFileSync(join(import.meta.dir, "..", "..", "..", ".agents", "kinds.json"), "utf8")) as { name: string; key: string; fields: { name: string }[] }[];
const fieldsOf = (kind: string) => kinds.find(entry => entry.name === kind)!.fields.map(field => field.name).sort();

const memberRow = (extra: Partial<MemberRow> = {}): MemberRow => ({
	guild_id: "g1", user_id: "u1", username: "ann", display_name: "Ann", global_name: null, nick: "annie", bot: false,
	joined_at: new Date("2025-01-02T03:04:05.678Z"), active: true, roles: ["r1", "r2"], ...extra,
});
const messageRow = (extra: Partial<MessageRow> = {}): MessageRow => ({
	id: "m1", guild_id: "g1", channel_id: "c1", author_id: "u1", content: "hello there", created_at: new Date("2025-10-15T10:00:00.000Z"),
	edited_at: null, attachments: null, referenced_message_id: null, active: true, ...extra,
});

describe("items against .agents/kinds.json", () => {
	test("every kind has a source and an item carrying exactly the kind's fields, so a row replaces the entity whole", () => {
		const built = {
			guild: buildGuildItem({ id: "g1", name: "G", member_count: 3, active: true }),
			channel: buildChannelItem({ id: "c1", guild_id: "g1", name: "general", type: 0, parent_id: null, nsfw: false, active: true }),
			member: buildMemberItem(memberRow()),
			membership: buildMembershipItem(memberRow()),
			message: buildMessageItem(messageRow()),
		};
		expect(Object.keys(ANIMUS_SPOOL_SOURCE).sort()).toEqual(kinds.map(kind => kind.name).sort());
		for (const [kind, item] of Object.entries(built)) expect(Object.keys(item).sort()).toEqual(fieldsOf(kind));
	});

	test("a row with every value empty still carries every field, as null", () => {
		const empty = buildMemberItem({ guild_id: "g1", user_id: "u1", username: null, display_name: "", global_name: null, nick: undefined, bot: null, joined_at: null, active: null, roles: null });
		expect(Object.keys(empty).sort()).toEqual(fieldsOf("member"));
		expect(Object.values({ ...empty, user_id: null }).every(value => value === null)).toBe(true);
	});
});

describe("member items", () => {
	test("opted_out is on the item for every member, and 'true' only from the row's own switch", () => {
		expect(buildMemberItem(memberRow({ opted_out: true })).opted_out).toBe("true");
		expect(buildMemberItem(memberRow({ opted_out: false })).opted_out).toBeNull();
		expect("opted_out" in buildMemberItem(memberRow())).toBe(true);
	});

	test("a later item of an opted-out member (a new nick) is built from the same row and keeps the opt-out", () => {
		const before = buildMemberItem(memberRow({ opted_out: true }));
		const after = buildMemberItem(memberRow({ opted_out: true, nick: "someone else" }));
		expect(after.nick).toBe("someone else");
		expect(after.opted_out).toBe(before.opted_out);
	});

	test("the key is the user id alone, and names keep their spelling", () => {
		const item = buildMemberItem(memberRow({ guild_id: "g2" }));
		expect(item).toEqual({ user_id: "u1", username: "ann", display_name: "Ann", global_name: null, nick: "annie", bot: "false", opted_out: null });
	});
});

describe("membership items", () => {
	test("the key holds the user id as a whole word after the guild's, and roles, join time and activity are spelled for the kind", () => {
		expect(buildMembershipItem(memberRow({ active: false }))).toEqual({
			id: "g1:u1", guild: "g1", member: "u1", nick: "annie", joined_at: "2025-01-02T03:04:05.678Z", active: "false", roles: "r1,r2",
		});
	});

	test("a member with no roles has none", () => {
		expect(buildMembershipItem(memberRow({ roles: [] })).roles).toBeNull();
	});
});

describe("message items", () => {
	test("a live message with text carries the text, an ISO time, its reply target and its attachment count", () => {
		const item = buildMessageItem(messageRow({ referenced_message_id: "m0", attachments: ["a", "b"], edited_at: "2025-10-15T10:05:00Z" }));
		expect(item).toEqual({
			id: "m1", guild: "g1", channel: "c1", author: "u1", created_at: "2025-10-15T10:00:00.000Z", edited_at: "2025-10-15T10:05:00.000Z",
			reply_to: "m0", attachments: 2, content: "hello there",
		});
	});

	test("an inactive (deleted) message is sent without its text, so the words leave the Home", () => {
		expect(buildMessageItem(messageRow({ active: false })).content).toBeNull();
	});

	test("a message with blank text is sent without content, and text is never trimmed otherwise", () => {
		expect(buildMessageItem(messageRow({ content: "  \n " })).content).toBeNull();
		expect(buildMessageItem(messageRow({ content: " spaced " })).content).toBe(" spaced ");
	});
});

describe("isoInstantOrNull", () => {
	test("keeps whole milliseconds and refuses what is not a time", () => {
		expect(isoInstantOrNull("2025-10-15T10:00:00.123+02:00")).toBe("2025-10-15T08:00:00.123Z");
		expect(isoInstantOrNull("not a time")).toBeNull();
		expect(isoInstantOrNull(undefined)).toBeNull();
	});
});

describe("guild and channel items", () => {
	test("a thread's channel names its parent, and a number stays a number", () => {
		expect(buildChannelItem({ id: "c2", guild_id: "g1", name: "t", type: 11, parent_id: "c1", nsfw: true, active: false })).toEqual({
			id: "c2", guild: "g1", name: "t", type: 11, parent: "c1", nsfw: "true", active: "false",
		});
		expect(buildGuildItem({ id: "g1", name: "G", member_count: 0, active: true }).member_count).toBe(0);
	});
});
