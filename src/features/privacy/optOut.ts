/**
 * Member opt-out: the SQL the bot's readers add so a member who ran `/privacy optout` (`members.opted_out`) is not read.
 *
 * `opted_out` is held on every `members` row of a user (one row a guild), so a user is opted out when any of their rows says so.
 * Each function returns a SQL condition to AND into a query; none takes a value from outside, so none can be injected into.
 */

/** Condition: the message row aliased `alias` (or an unaliased `messages` query) was not written by a member who opted out. */
export function authorNotOptedOutSql(alias?: string): string {
	const column = alias ? `${alias}.author_id` : "author_id";
	return `NOT EXISTS (SELECT 1 FROM members optout WHERE optout.user_id = ${column} AND optout.opted_out = true)`;
}

/** Condition: none of the user ids in the array column `column` (for example `cs.participants`) belongs to a member who opted out. */
export function participantsNotOptedOutSql(column: string): string {
	return `NOT EXISTS (SELECT 1 FROM members optout WHERE optout.user_id = ANY(${column}) AND optout.opted_out = true)`;
}

/** Condition: the user id in `column` (a text column or a parameter such as `$2`) is not a member who opted out. */
export function userNotOptedOutSql(column: string): string {
	return `NOT EXISTS (SELECT 1 FROM members optout WHERE optout.user_id = ${column} AND optout.opted_out = true)`;
}

/** Whether a tool's parameters name (by a Discord id, bare or as a `<@id>` mention) a member who opted out. */
export function parametersNameOptedOutMember(parameters: unknown, optedOut: ReadonlySet<string>): boolean {
	if (optedOut.size === 0) return false;
	const stack: unknown[] = [parameters];
	while (stack.length > 0) {
		const value = stack.pop();
		if (typeof value === "string") {
			for (const found of value.matchAll(/\d{17,20}/g)) if (optedOut.has(found[0])) return true;
		} else if (typeof value === "number") {
			if (optedOut.has(String(value))) return true;
		} else if (Array.isArray(value)) {
			stack.push(...value);
		} else if (value !== null && typeof value === "object") {
			stack.push(...Object.values(value));
		}
	}
	return false;
}

/** What a tool says in place of anything about a member who opted out. */
export const OPTED_OUT_TOOL_REPLY = "That member opted out of the bot's memory, so nothing about them or their messages is read. Say so in one line and do not look further.";

/** The transcription entries (voice) that are not from a member who opted out; an entry with no speaker is kept. */
export function withoutOptedOutEntries<T extends { userId?: string | undefined }>(entries: readonly T[], optedOut: ReadonlySet<string>): T[] {
	return entries.filter(entry => !(entry.userId && optedOut.has(entry.userId)));
}

/** Whether a speaker may be listened to: false when they opted out, and false when the list cannot be read (fail closed). */
export async function speakerMayBeHeard(db: { optedOutUserIds(): Promise<ReadonlySet<string>> } | undefined, userId: string): Promise<boolean> {
	if (!db) return true;
	try {
		return !(await db.optedOutUserIds()).has(userId);
	} catch {
		return false;
	}
}

const escapeRegExp = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** The shortest name that is looked for in text: a shorter one would match ordinary words. */
export const OPTED_OUT_NAME_MIN_LENGTH = 3;

/** The names of a member that are looked for in text (lower-cased, long enough, once each). */
export function namesToLookFor(names: readonly (string | null | undefined)[]): string[] {
	return [...new Set(names.map(name => (name ?? "").trim().toLowerCase()).filter(name => name.length >= OPTED_OUT_NAME_MIN_LENGTH))];
}

/** A case-insensitive regular expression source for whole-word matches of these names, or undefined when there are none. */
export function namePatternSource(names: readonly string[]): string | undefined {
	return names.length === 0 ? undefined : `(^|[^[:alnum:]])(${names.map(escapeRegExp).join("|")})($|[^[:alnum:]])`;
}

/**
 * Whether a text (a stored dossier or summary) names a member who opted out: by their id anywhere, or by one of their names as a whole word.
 * `identities` holds their ids and the lower-cased names `namesToLookFor` gives.
 */
export function textNamesOptedOut(text: string, identities: ReadonlySet<string>): boolean {
	if (identities.size === 0) return false;
	const lower = text.toLowerCase();
	for (const token of identities) {
		if (/^\d{15,}$/.test(token)) {
			if (text.includes(token)) return true;
			continue;
		}
		const at = lower.indexOf(token);
		if (at < 0) continue;
		for (let from = at; from >= 0; from = lower.indexOf(token, from + 1)) {
			const before = lower[from - 1];
			const after = lower[from + token.length];
			if (!(before && /[\p{L}\p{N}]/u.test(before)) && !(after && /[\p{L}\p{N}]/u.test(after))) return true;
		}
	}
	return false;
}
