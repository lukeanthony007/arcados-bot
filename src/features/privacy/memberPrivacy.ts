/**
 * What `/privacy optout` and `/privacy optin` change, said in words a member can read, and the service that applies them.
 * The reply is the whole promise the bot makes, so it states what stops and what cannot be undone.
 */
import type { PostgreSQLManager } from "../../database/PostgreSQLManager";

export type PrivacyChoice = "optout" | "optin";

/** What happened to a member's choice. `unknown member` means the bot holds no member row for the user, so nothing could be set. */
export type PrivacyOutcome = "set" | "unknown member" | "failed";

/** Who is choosing and where, so a member the bot holds no row for yet can still opt out. */
export interface PrivacyMember {
	readonly guildId: string;
	readonly username: string;
	readonly displayName: string;
}

/** The bot's opt-out, applied to every row of a user. */
export interface MemberPrivacy {
	apply(userId: string, choice: PrivacyChoice, member?: PrivacyMember): Promise<PrivacyOutcome>;
}

export function createMemberPrivacy(
	db: Pick<PostgreSQLManager, "setMemberOptedOut">,
	/** Takes a user out of the live chat sessions (see `dropUserFromSessions`). */
	dropFromSessions: (userId: string) => void = () => undefined,
): MemberPrivacy {
	return {
		async apply(userId, choice, member) {
			const result = await db.setMemberOptedOut(userId, choice === "optout", member);
			if (!result.success) return "failed";
			if (choice === "optout") dropFromSessions(userId);
			return (result.data?.rows ?? 0) > 0 ? "set" : "unknown member";
		},
	};
}

const OPT_OUT_TEXT = [
	"You opted out. What is true now:",
	"- I do not store new messages of yours, and I do not use your messages for memory, profiles (dossiers), personas or the Animus record. Your voice is not transcribed.",
	"- When I answer, write about the server or look things up, I skip your messages, your conversations, and any list of people you would be in. No persona of you can speak, and the one speaking now is switched off.",
	"- Your earlier turns in my live chat sessions are dropped. Pair profiles about you were deleted. Profiles of other people and the server summary that name you are reset and are rewritten without you; until then I do not read them.",
	"- Reactions you gave or got may still count in closeness numbers, but those numbers never name you.",
	"- Your old messages stay in my database, unread, until you ask the bot's owner to forget you completely; they then remove them and what was made from them by hand.",
	"What I cannot undo: anything of yours already sent to a model before now cannot be recalled.",
	"`/privacy optin` turns this off. Messages sent while you were opted out are not stored, so they are not recovered.",
].join("\n");

const OPT_IN_TEXT = [
	"You opted back in. From now on I store and use your messages again, and may write a profile of you from them.",
	"Messages you sent while you were opted out were not stored and are not recovered.",
].join("\n");

/** The ephemeral reply to a `/privacy` command. */
export function privacyReply(choice: PrivacyChoice, outcome: PrivacyOutcome): string {
	if (outcome === "unknown member") return "I could not find or make a record for you here, so nothing changed. Use this command in a server I am in.";
	if (outcome === "failed") return "I could not save that right now, so nothing changed. Try again in a minute.";
	return choice === "optout" ? OPT_OUT_TEXT : OPT_IN_TEXT;
}
