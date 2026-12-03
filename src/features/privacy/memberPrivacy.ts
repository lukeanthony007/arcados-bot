/**
 * What `/privacy optout` and `/privacy optin` change, said in words a member can read, and the service that applies them.
 * The reply is the whole promise the bot makes, so it states what stops and what cannot be undone.
 */
import type { PostgreSQLManager } from "../../database/PostgreSQLManager";

export type PrivacyChoice = "optout" | "optin";

/** What happened to a member's choice. `unknown member` means the bot holds no member row for the user, so nothing could be set. */
export type PrivacyOutcome = "set" | "unknown member" | "failed";

/** The bot's opt-out, applied to every row of a user. */
export interface MemberPrivacy {
	apply(userId: string, choice: PrivacyChoice): Promise<PrivacyOutcome>;
}

export function createMemberPrivacy(db: Pick<PostgreSQLManager, "setMemberOptedOut">): MemberPrivacy {
	return {
		async apply(userId, choice) {
			const result = await db.setMemberOptedOut(userId, choice === "optout");
			if (!result.success) return "failed";
			return (result.data?.rows ?? 0) > 0 ? "set" : "unknown member";
		},
	};
}

const OPT_OUT_TEXT = [
	"You opted out. From now on:",
	"- I stop using your messages for memory, profiles (dossiers), personas and the Animus record. I do not store new messages of yours, and I do not read old ones when I answer, write about the server, or look things up.",
	"- Nobody can make me speak as you, and I will not describe you to anyone who asks.",
	"- Your old messages stay in my database until you ask the bot's owner to forget you completely and they remove them, and what was made from them, by hand.",
	"What I cannot undo: anything of yours that was already sent to a model before now cannot be recalled. Summaries already written about conversations you were in are no longer read by me, but they are not erased unless the owner forgets you.",
	"`/privacy optin` turns this off. Messages sent while you were opted out are not stored, so they are not recovered.",
].join("\n");

const OPT_IN_TEXT = [
	"You opted back in. From now on I store and use your messages again, and may write a profile of you from them.",
	"Messages you sent while you were opted out were not stored and are not recovered.",
].join("\n");

/** The ephemeral reply to a `/privacy` command. */
export function privacyReply(choice: PrivacyChoice, outcome: PrivacyOutcome): string {
	if (outcome === "unknown member") return "I do not have you in my records yet, so there is nothing to change. Send a message here and try again.";
	if (outcome === "failed") return "I could not save that right now, so nothing changed. Try again in a minute.";
	return choice === "optout" ? OPT_OUT_TEXT : OPT_IN_TEXT;
}
