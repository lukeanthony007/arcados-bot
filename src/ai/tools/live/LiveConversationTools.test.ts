import { describe, expect, test } from "bun:test";
import { getRecentChannelTopics, getServerActivitySummary } from "./LiveConversationTools";

/** A database that records every statement; each returns one active channel / no rows so the tools run to the end. */
function recordingContext() {
	const sql: string[] = [];
	const db = {
		optedOutUserIds: async () => new Set<string>(),
		query: async (text: string) => {
			sql.push(text);
			return { success: true, data: text.includes("GROUP BY cs.channel_id") ? [{ channel_id: "900000000000000001", channel_name: "general", conversation_count: 1, total_messages: 3, unique_participants: 2 }] : [] };
		},
	};
	return { sql, context: { guildId: "g", userId: "u", db } as never };
}

const everyReadOfSegmentsSkipsOptedOut = (sql: string[]) => {
	const reads = sql.filter(text => text.includes("FROM conversation_segments"));
	expect(reads.length).toBeGreaterThan(0);
	for (const text of reads) expect(text).toContain("optout.opted_out = true");
};

describe("the channel topic tools skip conversations an opted-out member was in", () => {
	test("getRecentChannelTopics reads summaries, topics and participant names only from conversations without them", async () => {
		const { sql, context } = recordingContext();
		await getRecentChannelTopics.execute({ channelId: "900000000000000001" }, context);
		everyReadOfSegmentsSkipsOptedOut(sql);
	});

	test("getServerActivitySummary's counts, participant totals and recent topics all skip them", async () => {
		const { sql, context } = recordingContext();
		await getServerActivitySummary.execute({}, context);
		everyReadOfSegmentsSkipsOptedOut(sql);
		expect(sql.find(text => text.includes("unnest(cs2.participants)"))).toContain("cs2.participants");
		expect(sql.find(text => text.includes("unnest(cs2.participants)"))!.match(/optout\.opted_out/g)!.length).toBe(2);
	});
});
