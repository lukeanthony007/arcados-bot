import type { PostgreSQLManager } from "../../database/PostgreSQLManager";
import { textNamesOptedOut } from "../../features/privacy/optOut";

/** Max characters of server notes prepended to a conversation's first turn (a rendered dossier is ~2.5k) */
const MAX_PREFACE_CHARS = 2800;

/**
 * "Server <name>: <summary>" for framing the first turn of a conversation, or "" if the guild
 * has no summary. This is the only context enrichment that reached prompts in the old engine.
 */
export async function getServerSummaryPreface(
	db: PostgreSQLManager,
	guildId: string,
): Promise<string> {
	if (!db.isConnected()) return "";
	const result = await db.query(
		"SELECT name, server_summary FROM guilds WHERE id = $1",
		[guildId],
	);
	const row:
		| { name: string | null; server_summary: string | null }
		| undefined = result.success ? result.data?.[0] : undefined;
	if (!row?.server_summary) return "";
	// A summary written before someone opted out can still name them: it is not read until it is written again.
	try {
		if (textNamesOptedOut(row.server_summary, await db.optedOutIdentities())) return "";
	} catch {
		return "";
	}

	const text = `Background notes on the Discord server "${row.name || guildId}" (private context for you, don't recite them):\n${row.server_summary}`;
	return text.length > MAX_PREFACE_CHARS
		? `${text.slice(0, MAX_PREFACE_CHARS - 1)}…`
		: text;
}
