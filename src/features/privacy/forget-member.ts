/**
 * Forgetting a member in the bot's Postgres (plan step B8, section 2.7): the statements that remove one user's words and everything made
 * from them, planned from the columns the database really has, counted before they run, and checked by a scan of every text column after.
 *
 * Nothing here prints or returns a word or an id: counts only. The Home side of forgetting (the engine's purge) is typed by a person and is
 * not in this file.
 *
 * What stays: one `members` row for each guild the user was in, with every name and profile column blanked and `opted_out` set. That row is how
 * the bot knows to store none of their messages again (`PostgreSQLManager.upsertMessage`), and its key holds their id, as the engine's own
 * filter does.
 */

export interface ForgetSql {
	unsafe(query: string, params?: unknown[]): Promise<any[]>;
}

/** Table, then column to its Postgres type name (`udt_name`). */
export type SchemaColumns = ReadonlyMap<string, ReadonlyMap<string, string>>;

export interface ForgetStep {
	readonly table: string;
	/** What the step does to the table, in words. */
	readonly what: string;
	/** A SELECT with `$1` the user id, returning one row `{ rows, elements }`: rows touched and array elements removed. */
	readonly count: string;
	/** The statement, with `$1` the user id. */
	readonly apply: string;
}

export interface ForgetStepResult {
	readonly table: string;
	readonly what: string;
	readonly rows: number;
	readonly elements: number;
}

export interface ResidueRow {
	readonly table: string;
	readonly column: string;
	readonly rows: number;
}

/** What the bot says in a message in place of a mention of a forgotten member. */
export const FORGOTTEN_MENTION = "<@forgotten>";

/** The tables whose id columns hold a user and that the steps below do not touch, each with the reason: the scan must find nothing in them. */
export const FORGET_NOT_HOLDING: Readonly<Record<string, string>> = {
	guilds: "owner_id names the guild's Discord owner and cannot be empty; a guild the user owns is reported by the scan",
	channels: "current_owner_id is cleared; every other column is a channel's",
	roles: "owner_id is cleared; every other column is a role's",
};

const USER_PARAM = "$1::text";
/** The id as a whole number in text: never the start or middle of a longer one. */
const ID_WORD = `('\\m' || ${USER_PARAM} || '\\M')`;
const asRows = (value: unknown): number => Number(value ?? 0);

const hasColumns = (schema: SchemaColumns, table: string, ...columns: string[]): boolean => {
	const held = schema.get(table);
	return held !== undefined && columns.every(column => held.has(column));
};
const columnsPresent = (schema: SchemaColumns, table: string, wanted: readonly string[]): string[] =>
	wanted.filter(column => schema.get(table)?.has(column) === true);

/** `count` for a statement that touches whole rows: how many rows `where` matches. */
const rowsWhere = (table: string, where: string): string => `SELECT COUNT(*)::int AS rows, 0 AS elements FROM ${table} WHERE ${where}`;

/** The statements for a database with these columns, in the order they run (derived text first, messages after the rows that point at them). */
export function planForgetSteps(schema: SchemaColumns): ForgetStep[] {
	const steps: ForgetStep[] = [];
	const add = (step: ForgetStep) => { steps.push(step); };
	const ownMessageIds = `ARRAY(SELECT id::text FROM messages WHERE author_id = ${USER_PARAM})`;

	// Conversations they were in: the text made from their words goes, and they and their messages leave the arrays.
	if (hasColumns(schema, "conversation_segments", "participants", "message_ids", "message_count")) {
		const voice = hasColumns(schema, "conversation_segments", "voice_participants");
		const inside = (alias: string) => `(${alias}.participants @> ARRAY[${USER_PARAM}]${voice ? ` OR ${alias}.voice_participants @> ARRAY[${USER_PARAM}]` : ""})`;
		const touched = (alias: string) => `(${inside(alias)}${hasColumns(schema, "messages", "id", "author_id") ? ` OR ${alias}.message_ids && ${ownMessageIds}` : ""})`;
		const derived = columnsPresent(schema, "conversation_segments", ["summary", "topic_label", "dynamics", "focus", "embedding", "ai_metadata", "transcription_data"]);
		if (derived.length > 0) {
			add({
				table: "conversation_segments",
				what: `blank the ${derived.join(", ")} of conversations they were in (written from their words)`,
				count: rowsWhere("conversation_segments cs", inside("cs")),
				apply: `UPDATE conversation_segments cs SET ${derived.map(column => `${column} = NULL`).join(", ")} WHERE ${inside("cs")}`,
			});
		}
		add({
			table: "conversation_segments",
			what: "take them out of participants and their messages out of message_ids",
			count: `SELECT COUNT(*)::int AS rows,
					COALESCE(SUM((SELECT COUNT(*) FROM unnest(cs.participants) p WHERE p = ${USER_PARAM})${voice ? ` + (SELECT COUNT(*) FROM unnest(cs.voice_participants) p WHERE p = ${USER_PARAM})` : ""}
						+ (SELECT COUNT(*) FROM unnest(cs.message_ids) m WHERE m = ANY(${ownMessageIds}))), 0)::int AS elements
				FROM conversation_segments cs WHERE ${touched("cs")}`,
			apply: `UPDATE conversation_segments cs SET
					participants = array_remove(cs.participants, ${USER_PARAM}),
					${voice ? `voice_participants = array_remove(cs.voice_participants, ${USER_PARAM}),` : ""}
					message_ids = k.kept,
					message_count = COALESCE(cardinality(k.kept), 0)
				FROM (SELECT s.id, ARRAY(SELECT x FROM unnest(s.message_ids) x WHERE x <> ALL(${ownMessageIds})) AS kept
					FROM conversation_segments s WHERE ${touched("s")}) k
				WHERE k.id = cs.id`,
		});
		// Conversations they were not in can still name them: the attention map and the roles hold ids of whoever was mentioned or left unattended.
		const naming = columnsPresent(schema, "conversation_segments", ["focus", "dynamics"]);
		if (naming.length > 0) {
			const holds = `(${naming.map(column => `COALESCE(${column}::text, '')`).join(" || ' ' || ")}) ~ ${ID_WORD} AND NOT (participants @> ARRAY[${USER_PARAM}])`;
			add({
				table: "conversation_segments",
				what: `blank the ${naming.join(" and ")} of other conversations that name them (recomputed by the next pass over the conversation)`,
				count: rowsWhere("conversation_segments", holds),
				apply: `UPDATE conversation_segments SET ${naming.map(column => `${column} = NULL`).join(", ")} WHERE ${holds}`,
			});
		}
	}
	if (hasColumns(schema, "conversation_exchanges", "from_user", "to_user")) {
		add({ table: "conversation_exchanges", what: "delete exchanges from or to them", count: rowsWhere("conversation_exchanges", `from_user = ${USER_PARAM} OR to_user = ${USER_PARAM}`), apply: `DELETE FROM conversation_exchanges WHERE from_user = ${USER_PARAM} OR to_user = ${USER_PARAM}` });
	}
	if (hasColumns(schema, "episode_attention", "from_user", "to_user")) {
		add({ table: "episode_attention", what: "delete attention from or to them", count: rowsWhere("episode_attention", `from_user = ${USER_PARAM} OR to_user = ${USER_PARAM}`), apply: `DELETE FROM episode_attention WHERE from_user = ${USER_PARAM} OR to_user = ${USER_PARAM}` });
	}
	if (hasColumns(schema, "message_reactions", "user_id", "author_id")) {
		add({ table: "message_reactions", what: "delete reactions by them and reactions to their messages", count: rowsWhere("message_reactions", `user_id = ${USER_PARAM} OR author_id = ${USER_PARAM}`), apply: `DELETE FROM message_reactions WHERE user_id = ${USER_PARAM} OR author_id = ${USER_PARAM}` });
	}

	// Other members' messages that name them: the mention and any bare id become a word with no id in it.
	if (hasColumns(schema, "messages", "id", "author_id", "content")) {
		const clearEmbedding = hasColumns(schema, "messages", "embedding") ? ", embedding = NULL" : "";
		add({
			table: "messages",
			what: "rewrite other members' messages that name them (the id removed; the embedding made from the old text cleared)",
			count: rowsWhere("messages", `author_id <> ${USER_PARAM} AND content ~ ${ID_WORD}`),
			apply: `UPDATE messages SET content = regexp_replace(replace(replace(content, '<@!' || ${USER_PARAM} || '>', '${FORGOTTEN_MENTION}'), '<@' || ${USER_PARAM} || '>', '${FORGOTTEN_MENTION}'), ${ID_WORD}, 'forgotten', 'g')${clearEmbedding}
				WHERE author_id <> ${USER_PARAM} AND content ~ ${ID_WORD}`,
		});
		for (const column of columnsPresent(schema, "messages", ["embeds", "attachments"])) {
			add({
				table: "messages",
				what: `empty the ${column} of other members' messages that hold their id`,
				count: rowsWhere("messages", `author_id <> ${USER_PARAM} AND array_to_string(${column}, ' ') ~ ${ID_WORD}`),
				apply: `UPDATE messages SET ${column} = '{}' WHERE author_id <> ${USER_PARAM} AND array_to_string(${column}, ' ') ~ ${ID_WORD}`,
			});
		}
		add({ table: "messages", what: "delete their messages (text, embeddings, embeds and attachments)", count: rowsWhere("messages", `author_id = ${USER_PARAM}`), apply: `DELETE FROM messages WHERE author_id = ${USER_PARAM}` });
	}

	// What was written about them.
	if (hasColumns(schema, "user_profiles", "user_id", "dossier")) {
		const reset = columnsPresent(schema, "user_profiles", ["dossier", "summary", "dossier_written_at"]).map(column => `${column} = NULL`);
		for (const counter of columnsPresent(schema, "user_profiles", ["dossier_message_count", "dossier_conversation_count"])) reset.push(`${counter} = 0`);
		const holds = `user_id <> ${USER_PARAM} AND dossier::text ~ ${ID_WORD}`;
		add({ table: "user_profiles", what: "reset other members' dossiers that name them (the stale check writes them again, without them)", count: rowsWhere("user_profiles", holds), apply: `UPDATE user_profiles SET ${reset.join(", ")} WHERE ${holds}` });
	}
	if (hasColumns(schema, "user_profiles", "user_id")) {
		add({ table: "user_profiles", what: "delete their profile and dossier", count: rowsWhere("user_profiles", `user_id = ${USER_PARAM}`), apply: `DELETE FROM user_profiles WHERE user_id = ${USER_PARAM}` });
	}
	if (hasColumns(schema, "pair_dossiers", "user_a", "user_b")) {
		add({ table: "pair_dossiers", what: "delete pair dossiers that name them", count: rowsWhere("pair_dossiers", `user_a = ${USER_PARAM} OR user_b = ${USER_PARAM}`), apply: `DELETE FROM pair_dossiers WHERE user_a = ${USER_PARAM} OR user_b = ${USER_PARAM}` });
	}
	if (hasColumns(schema, "guild_active_personas", "user_id")) {
		add({ table: "guild_active_personas", what: "delete a persona of theirs that is speaking", count: rowsWhere("guild_active_personas", `user_id = ${USER_PARAM}`), apply: `DELETE FROM guild_active_personas WHERE user_id = ${USER_PARAM}` });
		if (hasColumns(schema, "guild_active_personas", "activated_by")) {
			add({ table: "guild_active_personas", what: "clear them as the one who switched a persona on", count: rowsWhere("guild_active_personas", `activated_by = ${USER_PARAM}`), apply: `UPDATE guild_active_personas SET activated_by = NULL WHERE activated_by = ${USER_PARAM}` });
		}
	}
	if (hasColumns(schema, "user_personas", "user_id")) {
		add({ table: "user_personas", what: "delete their persona (the character sheet and style examples are their words)", count: rowsWhere("user_personas", `user_id = ${USER_PARAM}`), apply: `DELETE FROM user_personas WHERE user_id = ${USER_PARAM}` });
		if (hasColumns(schema, "user_personas", "created_by")) {
			add({ table: "user_personas", what: "clear them as the one who built another member's persona", count: rowsWhere("user_personas", `created_by = ${USER_PARAM}`), apply: `UPDATE user_personas SET created_by = NULL WHERE created_by = ${USER_PARAM}` });
		}
	}

	// Voice.
	for (const table of ["voice_history", "voice_sessions", "voice_states", "voice_channel_ownership", "voice_channel_preferences"]) {
		if (hasColumns(schema, table, "user_id")) {
			add({ table, what: "delete their rows", count: rowsWhere(table, `user_id = ${USER_PARAM}`), apply: `DELETE FROM ${table} WHERE user_id = ${USER_PARAM}` });
		}
	}
	if (hasColumns(schema, "voice_sessions", "owner_at_join")) {
		add({ table: "voice_sessions", what: "clear them as a channel's owner at join", count: rowsWhere("voice_sessions", `owner_at_join = ${USER_PARAM}`), apply: `UPDATE voice_sessions SET owner_at_join = NULL WHERE owner_at_join = ${USER_PARAM}` });
	}
	const lists = columnsPresent(schema, "voice_channel_preferences", ["whitelist", "blacklist", "muted_users", "deafened_users", "blocked_users", "banned_users"]);
	if (lists.length > 0) {
		const holds = lists.map(column => `${column} @> ARRAY[${USER_PARAM}]`).join(" OR ");
		add({
			table: "voice_channel_preferences",
			what: `take them out of other members' ${lists.join(", ")}`,
			count: `SELECT COUNT(*)::int AS rows, COALESCE(SUM(${lists.map(column => `(SELECT COUNT(*) FROM unnest(${column}) e WHERE e = ${USER_PARAM})`).join(" + ")}), 0)::int AS elements FROM voice_channel_preferences WHERE ${holds}`,
			apply: `UPDATE voice_channel_preferences SET ${lists.map(column => `${column} = array_remove(${column}, ${USER_PARAM})`).join(", ")} WHERE ${holds}`,
		});
	}

	// Ownership columns that name them.
	if (hasColumns(schema, "channels", "current_owner_id")) {
		add({ table: "channels", what: "clear them as a voice channel's owner", count: rowsWhere("channels", `current_owner_id = ${USER_PARAM}`), apply: `UPDATE channels SET current_owner_id = NULL WHERE current_owner_id = ${USER_PARAM}` });
	}
	if (hasColumns(schema, "roles", "owner_id")) {
		add({ table: "roles", what: "clear them as a role's owner (role sync gives an ownerless role to the bot's owner)", count: rowsWhere("roles", `owner_id = ${USER_PARAM}`), apply: `UPDATE roles SET owner_id = NULL WHERE owner_id = ${USER_PARAM}` });
	}

	// Derived profile columns an older version of the bot wrote on `members`: another member's row that names them is emptied in that column.
	for (const column of columnsPresent(schema, "members", ["relationship_network", "psych_profile", "behavior_patterns", "temporal_profile", "summary", "notes"])) {
		const holds = `user_id <> ${USER_PARAM} AND ${column}::text ~ ${ID_WORD}`;
		add({ table: "members", what: `empty the ${column} of other members' rows that name them`, count: rowsWhere("members", holds), apply: `UPDATE members SET ${column} = NULL WHERE ${holds}` });
	}

	// Their member rows stay as a blank row that says opted out.
	if (hasColumns(schema, "members", "user_id", "opted_out")) {
		const blanked = columnsPresent(schema, "members", [
			"global_name", "avatar", "avatar_decoration", "banner", "accent_color", "bio", "flags", "premium_type", "public_flags", "nick",
			"communication_disabled_until", "premium_since", "timeout", "status", "activities", "client_status",
			"summary", "keywords", "emojis", "notes", "relationship_network", "psych_profile", "behavior_patterns", "temporal_profile",
		]);
		const required = columnsPresent(schema, "members", ["username", "display_name"]).map(column => `${column} = ''`);
		if (hasColumns(schema, "members", "discriminator")) required.push("discriminator = '0'");
		if (hasColumns(schema, "members", "roles")) required.push("roles = '{}'");
		const sets = [...required, ...blanked.map(column => `${column} = NULL`), "opted_out = true"];
		add({ table: "members", what: "blank their member rows (names, profile, roles) and mark them opted out; the rows stay", count: rowsWhere("members", `user_id = ${USER_PARAM}`), apply: `UPDATE members SET ${sets.join(", ")} WHERE user_id = ${USER_PARAM}` });
	}
	return steps;
}

/** The tables and columns of the public schema, with each column's Postgres type name. */
export async function readPublicSchema(tx: ForgetSql): Promise<SchemaColumns> {
	const rows = (await tx.unsafe("SELECT table_name, column_name, udt_name FROM information_schema.columns WHERE table_schema = 'public'")) as { table_name: string; column_name: string; udt_name: string }[];
	const schema = new Map<string, Map<string, string>>();
	for (const row of rows) {
		const columns = schema.get(row.table_name) ?? new Map<string, string>();
		columns.set(row.column_name, row.udt_name);
		schema.set(row.table_name, columns);
	}
	return schema;
}

const SCANNED_TYPES: Readonly<Record<string, true>> = { varchar: true, text: true, bpchar: true, _varchar: true, _text: true, jsonb: true, json: true };

/** Rows that hold the user id inside any text, array or JSON column, by table and column. Counts only. */
export async function scanForUserResidue(tx: ForgetSql, schema: SchemaColumns, userId: string): Promise<ResidueRow[]> {
	const found: ResidueRow[] = [];
	for (const [table, columns] of schema) {
		for (const [column, type] of columns) {
			if (SCANNED_TYPES[type] !== true) continue;
			const rows = asRows((await tx.unsafe(`SELECT COUNT(*)::int AS n FROM "${table}" WHERE "${column}"::text ~ ${ID_WORD}`, [userId]))[0]?.n);
			if (rows > 0) found.push({ table, column, rows });
		}
	}
	return found;
}

/** Runs (or, with `apply` false, only counts) the steps; every statement is parameterised by the user id alone. */
export async function runForgetSteps(tx: ForgetSql, steps: readonly ForgetStep[], userId: string, apply: boolean): Promise<ForgetStepResult[]> {
	const results: ForgetStepResult[] = [];
	for (const step of steps) {
		const counted = (await tx.unsafe(step.count, [userId]))[0] as { rows?: unknown; elements?: unknown } | undefined;
		if (apply) await tx.unsafe(step.apply, [userId]);
		results.push({ table: step.table, what: step.what, rows: asRows(counted?.rows), elements: asRows(counted?.elements) });
	}
	return results;
}

/** The residue the forget leaves by design: the blanked `members` rows hold the id in their key columns and nothing else holds it. */
export function unexpectedResidue(residue: readonly ResidueRow[]): ResidueRow[] {
	return residue.filter(row => !(row.table === "members" && (row.column === "id" || row.column === "user_id")));
}

/** The commands Luke types in a session started in the Home's folder to forget the member there; the engine asks a person for the confirm. */
export function homePurgeCommands(userId: string, setName = "forget-member"): string[] {
	return [
		`/animus purge new ${setName}`,
		`/animus purge ${setName} add person member:${userId}`,
		`/animus purge ${setName} show`,
		`/animus purge ${setName} confirm`,
	];
}

export interface ForgetArguments {
	readonly userId: string;
	readonly home: string;
	readonly confirm: boolean;
}

/** `<user_id> --home <dir> [--confirm]`, or the reason it is wrong. */
export function parseForgetArguments(argv: readonly string[]): ForgetArguments | string {
	let userId: string | undefined;
	let home: string | undefined;
	let confirm = false;
	for (let at = 0; at < argv.length; at += 1) {
		const one = argv[at]!;
		if (one === "--confirm") confirm = true;
		else if (one === "--home") {
			home = argv[at + 1];
			at += 1;
		} else if (one.startsWith("--")) return `Unknown option ${one}.`;
		else if (userId === undefined) userId = one;
		else return "Give one user id.";
	}
	if (userId === undefined || !/^\d{17,20}$/.test(userId)) return "Give the member's user id: 17 to 20 digits.";
	if (home === undefined || home.startsWith("--") || home === "") return "Give the Home folder with --home <dir>: the script has no default.";
	return { userId, home, confirm };
}

/** How many `members` rows the bot holds for the user; the script stops when it is none, since a mistyped id would otherwise "forget" nobody. */
export async function countMemberRows(tx: ForgetSql, userId: string): Promise<number> {
	return asRows((await tx.unsafe("SELECT COUNT(*)::int AS n FROM members WHERE user_id = $1::text", [userId]))[0]?.n);
}

/** What the script says and exits with when the bot holds no member row for the id. */
export const NO_SUCH_MEMBER = "The bot holds no member row for that id, so there is nothing to forget. Check the id (17 to 20 digits). Nothing was changed.";
