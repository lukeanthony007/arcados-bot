import { describe, expect, test } from "bun:test";
import { createAnimusSpool } from "./spool";
import { setAnimusHookSpool, shadowWriteMembers, shadowWriteMessages, ANIMUS_HOOK_FILE_ITEMS } from "./hooks";

type Written = { source: string; items: readonly Record<string, unknown>[] };
function recording(home: string | undefined, fail = false) {
	const written: Written[] = [];
	const spool = createAnimusSpool({
		home: () => home,
		write: (_h, source, items) => { if (fail) throw Object.assign(new Error("x"), { code: "PORT_NOT_A_HOME" }); written.push({ source, items }); return ""; },
		log: () => {},
	});
	setAnimusHookSpool(spool);
	return written;
}

const message = { id: "m1", guild_id: "g", channel_id: "c", author_id: "u", content: "hello", created_at: "2025-10-15T10:00:00Z", edited_at: null, attachments: [], referenced_message_id: null, active: true };
const member = { guild_id: "g", user_id: "u", username: "n", display_name: null, global_name: null, nick: null, bot: false, opted_out: true, joined_at: null, active: false, roles: ["r1"] };

describe("shadow-write hooks", () => {
	test("with no Home set nothing is written", () => {
		const written = recording(undefined);
		shadowWriteMessages([message]);
		expect(written).toEqual([]);
	});
	test("a delete (active false) sends the same id with no content, so one passage is removed", () => {
		const written = recording("/tmp/x");
		shadowWriteMessages([{ ...message, active: false }]);
		expect(written).toHaveLength(1);
		expect(written[0]!.items).toHaveLength(1);
		expect(written[0]!.items[0]).toMatchObject({ id: "m1", content: null });
	});
	test("a departed member keeps opted_out from the members row, in both the member and the membership files", () => {
		const written = recording("/tmp/x");
		shadowWriteMembers([member]);
		expect(written.map(w => w.source).sort()).toEqual(["members", "memberships"]);
		expect(written.find(w => w.source === "members")!.items[0]).toMatchObject({ user_id: "u", opted_out: "true" });
		expect(written.find(w => w.source === "memberships")!.items[0]).toMatchObject({ id: "g:u", active: "false" });
	});
	test("a big sweep is cut into files", () => {
		const written = recording("/tmp/x");
		shadowWriteMembers(Array.from({ length: ANIMUS_HOOK_FILE_ITEMS + 1 }, (_, i) => ({ ...member, user_id: `u${i}` })));
		expect(written.filter(w => w.source === "members").map(w => w.items.length)).toEqual([ANIMUS_HOOK_FILE_ITEMS, 1]);
	});
	test("a failing write and an unreadable row never throw into the handler", () => {
		recording("/tmp/x", true);
		expect(() => shadowWriteMessages([message])).not.toThrow();
		recording("/tmp/x");
		expect(() => shadowWriteMembers([{ roles: 5 } as never])).not.toThrow();
		expect(() => shadowWriteMessages(undefined)).not.toThrow();
	});
});
