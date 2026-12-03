/**
 * The history load's two sides of one comparison: what Postgres holds and what the Animus Home holds, reduced to the same line per entity.
 *
 * A line is `key|field|field|...` with the fields of the kind in a fixed order: a text as its md5 (an empty or absent text as nothing), a time
 * as whole milliseconds since the epoch, a flag as `true` or `false`, a number as its digits, anything absent as nothing. The digest of a kind
 * is the sha256 of its lines in key order joined by newlines. Postgres reduces rows to the same values in SQL (`DIGEST_SQL`, one statement a
 * kind) and the Home reduces an entity's stored fields in `homeDigestValues`; both rest on the rules of `items.ts`, which writes an empty text,
 * a null and an unreadable time as a field left out. Counts, times and digests are all that is ever printed: never a key, a text or a name.
 */
import { createHash } from "node:crypto";
import { ANIMUS_SPOOL_SOURCE, type AnimusKindName } from "./items";

export const HISTORY_KINDS = Object.keys(ANIMUS_SPOOL_SOURCE) as readonly AnimusKindName[];

type DigestHow = "md5" | "plain" | "ms";
interface DigestField { readonly name: string; readonly how: DigestHow }

const field = (name: string, how: DigestHow = "plain"): DigestField => ({ name, how });

/** The fields of each kind that its digest line holds after the key, in order. `opted_out` is the bot's own switch (`members.opted_out`): "true" or nothing. */
export const DIGEST_FIELDS: Readonly<Record<AnimusKindName, readonly DigestField[]>> = {
	guild: [field("name", "md5"), field("member_count"), field("active")],
	channel: [field("guild"), field("name", "md5"), field("type"), field("parent"), field("nsfw"), field("active")],
	member: [field("username", "md5"), field("display_name", "md5"), field("global_name", "md5"), field("nick", "md5"), field("bot"), field("opted_out")],
	membership: [field("guild"), field("member"), field("nick", "md5"), field("joined_at", "ms"), field("active"), field("roles")],
	message: [
		field("guild"), field("channel"), field("author"), field("created_at", "ms"), field("edited_at", "ms"), field("reply_to"), field("attachments"), field("content", "md5"),
	],
};

/** One entity reduced for comparison: its key and the values of the kind's digest fields, in order. */
export interface DigestRow { readonly key: string; readonly values: readonly string[] }

const md5Hex = (text: string): string => createHash("md5").update(text, "utf8").digest("hex");
const sha256Hex = (text: string): string => createHash("sha256").update(text, "utf8").digest("hex");

/** The values of an entity's stored fields as the digest line holds them. */
export function homeDigestValues(kind: AnimusKindName, stored: Readonly<Record<string, unknown>>): string[] {
	return DIGEST_FIELDS[kind].map(({ name, how }) => {
		const value = stored[name];
		if (how === "md5") return typeof value === "string" && value !== "" ? md5Hex(value) : "";
		if (how === "ms") {
			const at = typeof value === "string" ? Date.parse(value) : Number.NaN;
			return Number.isNaN(at) ? "" : String(Math.floor(at));
		}
		if (typeof value === "string") return value;
		return typeof value === "number" && Number.isFinite(value) ? String(value) : "";
	});
}

/** A line of a kind's digest. */
export const digestLine = (row: DigestRow): string => [row.key, ...row.values].join("|");

const byKey = (a: DigestRow, b: DigestRow): number => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0);

/** The sha256 of the lines in key order, joined by newlines. */
export function digestOfRows(rows: readonly DigestRow[]): string {
	return sha256Hex([...rows].sort(byKey).map(digestLine).join("\n"));
}

/** Postgres's side of a row: the key and the rest of its line, as `array_to_string(..., '|')` gives it. */
export function digestRowOfLine(key: string, rest: string): DigestRow {
	return { key, values: rest.split("|") };
}

export interface DigestDifference {
	/** Keys Postgres has and the Home lacks. */
	readonly missing: number;
	/** Keys the Home has and Postgres lacks: nothing in the load removes them. */
	readonly extra: number;
	/** For keys both have, how many keys differ in each field. */
	readonly fields: Readonly<Record<string, number>>;
	/** The keys to send again: those missing and those that differ. Never printed. */
	readonly toRespool: readonly string[];
}

/** How the Home's rows differ from Postgres's, for one kind. */
export function diffDigestRows(kind: AnimusKindName, postgres: readonly DigestRow[], home: readonly DigestRow[]): DigestDifference {
	const names = DIGEST_FIELDS[kind].map(one => one.name);
	const held = new Map(home.map(row => [row.key, row]));
	const fields: Record<string, number> = {};
	const toRespool: string[] = [];
	let missing = 0;
	for (const row of postgres) {
		const there = held.get(row.key);
		if (!there) { missing += 1; toRespool.push(row.key); continue; }
		let differs = false;
		names.forEach((name, at) => {
			if (row.values[at] !== there.values[at]) { fields[name] = (fields[name] ?? 0) + 1; differs = true; }
		});
		if (differs) toRespool.push(row.key);
	}
	const wanted = new Set(postgres.map(row => row.key));
	const extra = home.reduce((n, row) => n + (wanted.has(row.key) ? 0 : 1), 0);
	return { missing, extra, fields, toRespool };
}

// ---- Postgres's side: the rows of each kind, and the SQL that reduces them to the same lines

const md5Of = (column: string) => `COALESCE(md5(NULLIF(${column}, '')), '')`;
const plainOf = (column: string) => `COALESCE(NULLIF(${column}::text, ''), '')`;
const flagOf = (column: string) => `CASE WHEN ${column} THEN 'true' WHEN NOT ${column} THEN 'false' ELSE '' END`;
const msOf = (column: string) => `COALESCE(floor(extract(epoch FROM ${column}) * 1000)::bigint::text, '')`;

interface KindSql {
	/** What the kind's rows come from. A member is one row a user: the freshest, as the later row wins in the order `updated_at`, `guild_id`. */
	readonly from: string;
	readonly key: string;
	readonly columns: string;
	/** The order the history is spooled in. */
	readonly order: string;
	/** The digest values, in `DIGEST_FIELDS` order. */
	readonly values: readonly string[];
}

const MEMBER_COLUMNS = "guild_id, user_id, username, display_name, global_name, nick, bot, joined_at, active, roles";
// A user is opted out when any row of theirs says so: the window reads every row of the user before the freshest is picked.
const MEMBER_COLUMNS_OPTED_OUT = `${MEMBER_COLUMNS}, user_opted_out AS opted_out`;
const MEMBERS_DISTINCT = "(SELECT DISTINCT ON (user_id) *, COALESCE(bool_or(opted_out) OVER (PARTITION BY user_id), false) AS user_opted_out FROM members ORDER BY user_id, updated_at DESC NULLS LAST, guild_id DESC) AS member";

const KIND_SQL: Readonly<Record<AnimusKindName, KindSql>> = {
	guild: {
		from: "guilds", key: "id", columns: "id, name, member_count, active", order: "id",
		values: [md5Of("name"), plainOf("member_count"), flagOf("active")],
	},
	channel: {
		from: "channels", key: "id", columns: "id, guild_id, name, type, parent_id, nsfw, active", order: "id",
		values: [plainOf("guild_id"), md5Of("name"), plainOf("type"), plainOf("parent_id"), flagOf("nsfw"), flagOf("active")],
	},
	member: {
		from: MEMBERS_DISTINCT, key: "user_id", columns: MEMBER_COLUMNS_OPTED_OUT, order: "user_id",
		values: [md5Of("username"), md5Of("display_name"), md5Of("global_name"), md5Of("nick"), flagOf("bot"), "CASE WHEN user_opted_out THEN 'true' ELSE '' END"],
	},
	membership: {
		from: "members", key: "guild_id || ':' || user_id", columns: MEMBER_COLUMNS, order: "guild_id, user_id",
		values: [plainOf("guild_id"), plainOf("user_id"), md5Of("nick"), msOf("joined_at"), flagOf("active"), "COALESCE(array_to_string(array_remove(roles, ''), ','), '')"],
	},
	message: {
		from: "messages", key: "id", order: "length(id), id",
		columns: "id, guild_id, channel_id, author_id, content, created_at, edited_at, attachments, referenced_message_id, active",
		values: [
			plainOf("guild_id"), plainOf("channel_id"), plainOf("author_id"), msOf("created_at"), msOf("edited_at"), plainOf("referenced_message_id"),
			"COALESCE(cardinality(attachments), 0)::text",
			// items.ts: no text when the row is inactive or the text is blank.
			"CASE WHEN active IS NOT FALSE AND btrim(content, E' \\t\\n\\r\\f\\v') <> '' THEN md5(content) ELSE '' END",
		],
	},
};

/** A statement that reads a kind's rows for the load, all of them, or only those whose keys are bound as `$1` to `$count`. */
export function historyRowsSql(kind: AnimusKindName, count?: number): string {
	const sql = KIND_SQL[kind];
	const where = count === undefined ? "" : ` WHERE ${sql.key} IN (${Array.from({ length: count }, (_, at) => `$${at + 1}`).join(", ")})`;
	return `SELECT ${sql.columns} FROM ${sql.from}${where} ORDER BY ${sql.order}`;
}

/** The one statement a kind's digest rows are read with: each row's key and the rest of its line. */
export function digestSql(kind: AnimusKindName): string {
	const sql = KIND_SQL[kind];
	return `SELECT ${sql.key} AS key, array_to_string(ARRAY[${sql.values.join(", ")}]::text[], '|') AS rest FROM ${sql.from}`;
}
