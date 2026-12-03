import { describe, expect, test } from "bun:test";
import { getAttentionEdge, getAttentionProfile } from "./attention";
import { getConnections, getPairFacts } from "./closeness";

const OUT = "555555555555555555";
const OTHER = "666666666666666666";
const db = {
	queries: 0,
	optedOutUserIds: async () => new Set([OUT]),
	query: async () => { db.queries += 1; return { success: true, data: [] }; },
} as never as { queries: number };

describe("facts about an opted-out member", () => {
	test("their connections, pair facts, attention profile and edge are empty and read nothing", async () => {
		expect(await getConnections(db as never, "g", OUT)).toEqual([]);
		expect(await getPairFacts(db as never, "g", OTHER, OUT)).toBeNull();
		expect(await getPairFacts(db as never, "g", OUT, OTHER)).toBeNull();
		expect(await getAttentionProfile(db as never, "g", OUT)).toBeNull();
		expect(await getAttentionEdge(db as never, "g", OTHER, OUT)).toBeNull();
		expect(db.queries).toBe(0);
	});

	test("for anyone else the reads still happen", async () => {
		await getConnections(db as never, "g", OTHER);
		expect(db.queries).toBe(1);
	});
});
