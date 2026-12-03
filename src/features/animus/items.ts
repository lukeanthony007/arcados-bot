/**
 * Postgres rows to Animus spool items, one function a kind. Pure: no I/O, no clock, no Discord objects.
 *
 * The kinds are declared in `.agents/kinds.json` and the adapters in `.agents/sources/` copy an item's fields as they are, so an item
 * is already in the kind's field names and spelled as the kind types them (text, a number, an ISO instant). A row replaces the entity
 * whole and a field left out is removed, so every item carries every field of its kind, `null` where the row has no value.
 *
 * Every item is built from the bot's own table row, never from a Discord event: a member item made from an event would lack `opted_out`
 * and opt the member back in (plan risk R3).
 */

/** The spool source each kind is written to; one source writes one kind. */
export const ANIMUS_SPOOL_SOURCE = {
	guild: "guilds",
	channel: "channels",
	member: "members",
	membership: "memberships",
	message: "messages",
} as const;

export type AnimusKindName = keyof typeof ANIMUS_SPOOL_SOURCE;

type Instant = Date | string | number | null | undefined;
type Maybe<T> = T | null | undefined;

/** A row of `guilds`. */
export interface GuildRow { id: string; name: Maybe<string>; member_count: Maybe<number>; active: Maybe<boolean> }
/** A row of `channels`. */
export interface ChannelRow { id: string; guild_id: string; name: Maybe<string>; type: Maybe<number>; parent_id: Maybe<string>; nsfw: Maybe<boolean>; active: Maybe<boolean> }
/** A row of `members`; `opted_out` is the bot's own durable switch (plan step B8) and absent from the table until then. */
export interface MemberRow {
	guild_id: string; user_id: string;
	username: Maybe<string>; display_name: Maybe<string>; global_name: Maybe<string>; nick: Maybe<string>;
	bot: Maybe<boolean>; opted_out?: Maybe<boolean>;
	joined_at: Instant; active: Maybe<boolean>; roles: Maybe<readonly string[]>;
}
/** A row of `messages`. */
export interface MessageRow {
	id: string; guild_id: string; channel_id: string; author_id: string; content: Maybe<string>;
	created_at: Instant; edited_at: Instant; attachments: Maybe<readonly string[]>; referenced_message_id: Maybe<string>; active: Maybe<boolean>;
}

/** An item: one JSON line in a spool file. */
export type AnimusItem = Readonly<Record<string, string | number | null>>;

const text = (value: Maybe<string>): string | null => (typeof value === "string" && value !== "" ? value : null);
const flag = (value: Maybe<boolean>): string | null => (value === null || value === undefined ? null : value ? "true" : "false");
const count = (value: Maybe<number>): number | null => (typeof value === "number" && Number.isFinite(value) ? value : null);

/** An ISO instant, or null when the row has none or it is not a time. */
export function isoInstantOrNull(value: Instant): string | null {
	if (value === null || value === undefined) return null;
	const at = value instanceof Date ? value : new Date(value);
	return Number.isNaN(at.getTime()) ? null : at.toISOString();
}

/** Kind `guild`. */
export function buildGuildItem(row: GuildRow): AnimusItem {
	return { id: row.id, name: text(row.name), member_count: count(row.member_count), active: flag(row.active) };
}

/** Kind `channel`. A Discord thread is a channel with a parent. */
export function buildChannelItem(row: ChannelRow): AnimusItem {
	return { id: row.id, guild: row.guild_id, name: text(row.name), type: count(row.type), parent: text(row.parent_id), nsfw: flag(row.nsfw), active: flag(row.active) };
}

/** Kind `member`, keyed by user id alone: one user in two guilds is one member. `opted_out` is "true" only for a member who opted out. */
export function buildMemberItem(row: MemberRow): AnimusItem {
	return {
		user_id: row.user_id, username: text(row.username), display_name: text(row.display_name), global_name: text(row.global_name), nick: text(row.nick),
		bot: flag(row.bot), opted_out: row.opted_out === true ? "true" : null,
	};
}

/** Kind `membership`, keyed `<guild id>:<user id>`, so a purge of the user takes it with them. */
export function buildMembershipItem(row: MemberRow): AnimusItem {
	const roles = row.roles?.filter(role => role !== "") ?? [];
	return {
		id: `${row.guild_id}:${row.user_id}`, guild: row.guild_id, member: row.user_id, nick: text(row.nick),
		joined_at: isoInstantOrNull(row.joined_at), active: flag(row.active), roles: roles.length > 0 ? roles.join(",") : null,
	};
}

/**
 * Kind `message`. A message with no text, or one the bot marked inactive (deleted), has no `content`, so the words it had are taken out of
 * the Home. `embeds` are not sent.
 */
export function buildMessageItem(row: MessageRow): AnimusItem {
	const hasText = row.active !== false && typeof row.content === "string" && row.content.trim() !== "";
	return {
		id: row.id, guild: row.guild_id, channel: row.channel_id, author: row.author_id,
		created_at: isoInstantOrNull(row.created_at), edited_at: isoInstantOrNull(row.edited_at), reply_to: text(row.referenced_message_id),
		attachments: row.attachments?.length ?? 0, content: hasText ? row.content! : null,
	};
}
