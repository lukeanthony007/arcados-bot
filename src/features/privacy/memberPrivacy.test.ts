import { describe, expect, test } from "bun:test";
import { createMemberPrivacy, privacyReply } from "./memberPrivacy";

const dbThatChanges = (rows: number | "fails") => ({
	calls: [] as Array<[string, boolean]>,
	async setMemberOptedOut(userId: string, optedOut: boolean) {
		this.calls.push([userId, optedOut]);
		return rows === "fails" ? { success: false as const, error: "down" } : { success: true as const, data: { rows } };
	},
});

describe("createMemberPrivacy", () => {
	test("optout sets the switch for the user and optin clears it, each on every row of the user", async () => {
		const db = dbThatChanges(2);
		const privacy = createMemberPrivacy(db);
		expect(await privacy.apply("u1", "optout")).toBe("set");
		expect(await privacy.apply("u1", "optin")).toBe("set");
		expect(db.calls).toEqual([["u1", true], ["u1", false]]);
	});

	test("a user the bot holds no row for is not reported as opted out", async () => {
		expect(await createMemberPrivacy(dbThatChanges(0)).apply("u9", "optout")).toBe("unknown member");
	});

	test("a failed write says so", async () => {
		expect(await createMemberPrivacy(dbThatChanges("fails")).apply("u1", "optout")).toBe("failed");
	});
});

describe("privacyReply", () => {
	test("the opt-out reply says what stops, what stays and that what a model was sent cannot be recalled", () => {
		const reply = privacyReply("optout", "set");
		for (const promise of ["memory", "dossiers", "personas", "Animus", "already sent to a model", "forget you completely"]) {
			expect(reply.toLowerCase()).toContain(promise.toLowerCase());
		}
		expect(reply).toContain("/privacy optin");
	});

	test("only a saved choice gets the promise; the other outcomes say nothing changed", () => {
		expect(privacyReply("optout", "failed")).not.toContain("You opted out");
		expect(privacyReply("optout", "unknown member")).not.toContain("You opted out");
		expect(privacyReply("optin", "set")).toContain("opted back in");
	});
});
