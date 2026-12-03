import { describe, expect, test } from "bun:test";
import {
	countMemberRows, homePurgeCommands, parseForgetArguments, planForgetSteps, unexpectedResidue, type SchemaColumns,
} from "./forget-member";

const table = (...columns: string[]) => new Map(columns.map(column => [column, column.endsWith("s") || column === "participants" ? "_text" : "varchar"]));

const FULL: SchemaColumns = new Map([
	["messages", table("id", "author_id", "content", "embedding", "embeds", "attachments")],
	["conversation_segments", table("id", "participants", "voice_participants", "message_ids", "message_count", "summary", "topic_label", "dynamics", "focus", "embedding", "ai_metadata", "transcription_data")],
	["conversation_exchanges", table("from_user", "to_user")],
	["episode_attention", table("from_user", "to_user")],
	["message_reactions", table("user_id", "author_id")],
	["user_profiles", table("user_id")],
	["pair_dossiers", table("user_a", "user_b")],
	["user_personas", table("user_id", "created_by")],
	["guild_active_personas", table("user_id", "activated_by")],
	["voice_history", table("user_id")], ["voice_sessions", table("user_id", "owner_at_join")], ["voice_states", table("user_id")],
	["voice_channel_ownership", table("user_id")],
	["voice_channel_preferences", table("user_id", "whitelist", "blacklist", "muted_users", "deafened_users", "blocked_users")],
	["channels", table("current_owner_id")], ["roles", table("owner_id")],
	["members", table("user_id", "username", "display_name", "discriminator", "roles", "nick", "bio", "opted_out")],
]);

const tablesOf = (schema: SchemaColumns) => planForgetSteps(schema).map(step => step.table);

describe("planForgetSteps", () => {
	test("covers every table that holds a user's id or words, and a conversation's derived text goes before the messages it came from", () => {
		const steps = planForgetSteps(FULL);
		const tables = new Set(steps.map(step => step.table));
		for (const name of FULL.keys()) expect(tables.has(name)).toBe(true);
		const firstMessagesDelete = steps.findIndex(step => step.apply.startsWith("DELETE FROM messages"));
		const arrays = steps.findIndex(step => step.what.includes("message_ids"));
		expect(arrays).toBeGreaterThanOrEqual(0);
		expect(arrays).toBeLessThan(firstMessagesDelete);
		// Their member rows are blanked and kept, never deleted: the kept row is what stops the bot storing their messages.
		const members = steps.filter(step => step.table === "members");
		expect(members.length).toBe(1);
		expect(members[0]!.apply.startsWith("UPDATE members SET")).toBe(true);
		expect(members[0]!.apply).toContain("opted_out = true");
	});

	test("every statement takes the id as the one parameter, never inside the text", () => {
		for (const step of planForgetSteps(FULL)) {
			for (const sql of [step.count, step.apply]) {
				expect(sql).toContain("$1::text");
				expect(sql.match(/\$\d+/g)!.every(one => one === "$1")).toBe(true);
			}
		}
	});

	test("a database that lacks a table or a column is planned around, never named in a statement", () => {
		const bare = new Map(FULL);
		bare.delete("pair_dossiers");
		bare.set("conversation_segments", table("id", "participants", "message_ids", "message_count", "summary"));
		bare.set("messages", table("id", "author_id", "content"));
		const steps = planForgetSteps(bare);
		expect(tablesOf(bare)).not.toContain("pair_dossiers");
		const sql = steps.map(step => `${step.count}\n${step.apply}`).join("\n");
		for (const missing of ["pair_dossiers", "voice_participants", "ai_metadata", "transcription_data", "embedding"]) expect(sql).not.toContain(missing);
	});

	test("without the opted_out column on members nothing is blanked, so a member row is never changed half-way", () => {
		const old = new Map(FULL);
		old.set("members", table("user_id", "username"));
		expect(tablesOf(old)).not.toContain("members");
	});
});

describe("unexpectedResidue", () => {
	test("the blanked members rows may hold the id in their key columns and nowhere else", () => {
		const left = unexpectedResidue([
			{ table: "members", column: "id", rows: 2 },
			{ table: "members", column: "user_id", rows: 2 },
			{ table: "members", column: "bio", rows: 1 },
			{ table: "messages", column: "content", rows: 1 },
		]);
		expect(left).toEqual([{ table: "members", column: "bio", rows: 1 }, { table: "messages", column: "content", rows: 1 }]);
	});
});

describe("the command line", () => {
	test("takes a user id and a Home, dry by default", () => {
		expect(parseForgetArguments(["123456789012345678", "--home", "/h"])).toEqual({ userId: "123456789012345678", home: "/h", confirm: false });
		expect(parseForgetArguments(["--confirm", "--home", "/h", "123456789012345678"])).toEqual({ userId: "123456789012345678", home: "/h", confirm: true });
	});

	test("has no default Home and refuses anything that is not a user id", () => {
		expect(typeof parseForgetArguments(["123456789012345678"])).toBe("string");
		expect(typeof parseForgetArguments(["--home", "/h"])).toBe("string");
		expect(typeof parseForgetArguments(["member-name", "--home", "/h"])).toBe("string");
		expect(typeof parseForgetArguments(["123456789012345678", "--home"])).toBe("string");
		expect(typeof parseForgetArguments(["123456789012345678", "--home", "/h", "--force"])).toBe("string");
	});

	test("the Home's forgetting is four typed lines ending at the person's confirm", () => {
		const lines = homePurgeCommands("123456789012345678");
		expect(lines).toEqual([
			"/animus purge new forget-member",
			"/animus purge forget-member add person member:123456789012345678",
			"/animus purge forget-member show",
			"/animus purge forget-member confirm",
		]);
	});
});

describe("an id is matched whole", () => {
	test("a 15-digit prefix of a real id and ids of the wrong length are refused as arguments", () => {
		expect(typeof parseForgetArguments(["800000000000000", "--home", "/h"])).toBe("string");
		expect(typeof parseForgetArguments(["8000000000000000", "--home", "/h"])).toBe("string");
		expect(typeof parseForgetArguments(["800000000000000000001", "--home", "/h"])).toBe("string");
		expect(typeof parseForgetArguments(["80000000000000001", "--home", "/h"])).toBe("object");
		expect(typeof parseForgetArguments(["8000000000000000001", "--home", "/h", "--confirm"])).toBe("object");
	});

	test("no statement finds or replaces the id by plain substring: each is a whole-word match or inside a <@id> mention", () => {
		for (const step of planForgetSteps(FULL)) {
			for (const sql of [step.count, step.apply]) expect(sql).not.toContain("position(");
		}
		const rewrite = planForgetSteps(FULL).find(step => step.what.startsWith("rewrite other members' messages"))!;
		expect(rewrite.apply).toContain("regexp_replace(");
		expect(rewrite.apply).toContain("'\\m' || $1::text || '\\M'");
		expect(rewrite.apply).toContain("'<@' || $1::text || '>'");
		expect(rewrite.count).toContain("~ ('\\m'");
	});

	test("a member the bot holds no row for is counted as none, so the script stops", async () => {
		const tx = { unsafe: async () => [{ n: 0 }] };
		expect(await countMemberRows(tx, "80000000000000001")).toBe(0);
		expect(await countMemberRows({ unsafe: async () => [{ n: 2 }] }, "80000000000000001")).toBe(2);
	});
});
