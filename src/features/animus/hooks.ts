/**
 * Shadow-write hooks: after the bot's own Postgres write succeeded, the row as Postgres holds it goes to the Animus spool. Each function takes a
 * row (`RETURNING *`), builds items with `items.ts` and hands them to `spool.ts`; none awaits, none throws into a handler, and with
 * `ARIYA_ANIMUS_HOME` unset (the live service) each does nothing. A member item is always built from the `members` row (plan risk R3).
 *
 * An edit is the message row again (the same id, one passage changes). A delete is the same row with `active = false`, whose item has no
 * `content`, so the one passage it was is taken out of the Home.
 */
import { animusSpool, type AnimusSpool } from "./spool";
import {
	ANIMUS_SPOOL_SOURCE,
	buildChannelItem, buildGuildItem, buildMemberItem, buildMembershipItem, buildMessageItem,
	type AnimusItem, type ChannelRow, type GuildRow, type MemberRow, type MessageRow,
} from "./items";

/** The most items in one spool file; a departed-members sweep of a big guild is cut into files of this size, well under the 1 MB a file may hold. */
export const ANIMUS_HOOK_FILE_ITEMS = 200;

const hookTarget = { spool: animusSpool as AnimusSpool };

/** Replace the spool the hooks write to (tests only). */
export function setAnimusHookSpool(spool: AnimusSpool): void {
	hookTarget.spool = spool;
}

function spoolRows<R>(source: string, rows: readonly (R | null | undefined)[], build: (row: R) => AnimusItem[]): void {
	try {
		const items: AnimusItem[] = [];
		for (const row of rows) if (row) items.push(...build(row));
		for (let at = 0; at < items.length; at += ANIMUS_HOOK_FILE_ITEMS) hookTarget.spool.writeItems(source, items.slice(at, at + ANIMUS_HOOK_FILE_ITEMS));
	} catch {
		// A row the builders cannot read is no reason to throw into a handler.
	}
}

/** After a guild row is written. */
export function shadowWriteGuild(row: GuildRow | null | undefined): void {
	spoolRows(ANIMUS_SPOOL_SOURCE.guild, [row], r => [buildGuildItem(r)]);
}

/** After a channel row is written. */
export function shadowWriteChannel(row: ChannelRow | null | undefined): void {
	spoolRows(ANIMUS_SPOOL_SOURCE.channel, [row], r => [buildChannelItem(r)]);
}

/** After member rows are written: the member (keyed by user) and the membership (keyed guild:user), both from the `members` row. */
export function shadowWriteMembers(rows: readonly (MemberRow | null | undefined)[] | null | undefined): void {
	if (!rows) return;
	spoolRows(ANIMUS_SPOOL_SOURCE.member, rows, r => [buildMemberItem(r)]);
	spoolRows(ANIMUS_SPOOL_SOURCE.membership, rows, r => [buildMembershipItem(r)]);
}

/** After message rows are written, edited or marked inactive. */
export function shadowWriteMessages(rows: readonly (MessageRow | null | undefined)[] | null | undefined): void {
	if (!rows) return;
	spoolRows(ANIMUS_SPOOL_SOURCE.message, rows, r => [buildMessageItem(r)]);
}
