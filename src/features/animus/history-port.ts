/**
 * What the two history scripts (`animus-backfill`, `animus-compare`) share: the Home they are pointed at, the bot's own Postgres read, the
 * writes into the Home's spool through the bot's pinned writer, and the drain. Impure by design; the pure part is `history-digest.ts`.
 *
 * Nothing here prints a text, a name or a key. The scripts take the Home as an argument and have no default, so a run can never land in a
 * Home by accident (plan risk R2).
 */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { historyRowsSql } from "./history-digest";
import {
	ANIMUS_SPOOL_SOURCE, buildChannelItem, buildGuildItem, buildMembershipItem, buildMemberItem, buildMessageItem,
	type AnimusItem, type AnimusKindName, type ChannelRow, type GuildRow, type MemberRow, type MessageRow,
} from "./items";
import { writeSpoolItems } from "./spool";

/** Items a spool batch holds, as the plan's step B5 sets. */
export const HISTORY_BATCH_ITEMS = 5000;
/** A spool file may not pass 1 MB; a batch is cut into files below this. */
const SPOOL_FILE_BYTES = 900_000;
const DRAIN_ATTEMPTS = 12;
const DRAIN_PAUSE_MS = 2000;

/** The Home folder named on the command line, or an exit: the scripts have no default. */
export function homeFromArguments(argv: readonly string[], script: string): string {
	const named = argv.find(one => !one.startsWith("--"));
	if (named === undefined) {
		console.error(`Usage: bun run src/scripts/${script} <home-folder>${script.includes("compare") ? " [--no-repair]" : ""}\nThe Home folder has no default: name the agency folder whose .agents/memory holds the domain store.`);
		process.exit(2);
	}
	const home = resolve(named);
	if (!existsSync(join(home, ".agents", "memory", "domain.sqlite"))) {
		console.error(`${home} holds no .agents/memory/domain.sqlite: not a Home with a domain store. Nothing was read or written.`);
		process.exit(2);
	}
	return home;
}

export const homeDomainPath = (home: string): string => join(home, ".agents", "memory", "domain.sqlite");

/** The bot's own `POSTGRES_URL`: the environment's, else the Home folder's `.env`. Never printed. */
export function readPostgresUrl(home: string): string {
	const fromEnvironment = process.env.POSTGRES_URL;
	if (fromEnvironment) return fromEnvironment;
	const file = join(home, ".env");
	const url = existsSync(file) ? /^POSTGRES_URL=(.*)$/mu.exec(readFileSync(file, "utf8"))?.[1]?.trim().replace(/^["']|["']$/gu, "") : undefined;
	if (!url) throw new Error("No POSTGRES_URL in the environment or in the Home folder's .env.");
	return url;
}

/** Runs `work` in one REPEATABLE READ, READ ONLY transaction and checks Postgres says so before anything is read. */
export async function readOnlyPostgres<T>(url: string, work: (tx: Bun.SQL) => Promise<T>): Promise<T> {
	const sql = new Bun.SQL(url);
	try {
		return await sql.begin("ISOLATION LEVEL REPEATABLE READ", async (tx: Bun.SQL) => {
			await tx.unsafe("SET TRANSACTION READ ONLY");
			const readOnly = String((await tx.unsafe("SHOW transaction_read_only"))[0].transaction_read_only);
			const isolation = String((await tx.unsafe("SHOW transaction_isolation"))[0].transaction_isolation);
			if (readOnly !== "on" || isolation !== "repeatable read") throw new Error(`The read is not READ ONLY REPEATABLE READ (${isolation}, read only ${readOnly}).`);
			return await work(tx);
		});
	} finally {
		await sql.close();
	}
}

type RowOf = { guild: GuildRow; channel: ChannelRow; member: MemberRow; membership: MemberRow; message: MessageRow };
const BUILD_ITEM: { [K in AnimusKindName]: (row: RowOf[K]) => AnimusItem } = {
	guild: buildGuildItem, channel: buildChannelItem, member: buildMemberItem, membership: buildMembershipItem, message: buildMessageItem,
};

/** A kind's rows from Postgres as items, in the order the history is spooled in; all of them, or only those with these keys. */
export async function readKindItems(tx: Bun.SQL, kind: AnimusKindName, keys?: readonly string[]): Promise<AnimusItem[]> {
	if (keys !== undefined && keys.length === 0) return [];
	const rows = (await (keys === undefined ? tx.unsafe(historyRowsSql(kind)) : tx.unsafe(historyRowsSql(kind, keys.length), [...keys]))) as RowOf[typeof kind][];
	const build = BUILD_ITEM[kind] as (row: RowOf[typeof kind]) => AnimusItem;
	return rows.map(build);
}

/** Writes items as spool files of `source`, each under 1 MB; returns the milliseconds it took. */
export function writeSpoolFiles(home: string, source: string, items: readonly AnimusItem[]): number {
	const started = performance.now();
	let from = 0;
	while (from < items.length) {
		let to = from;
		let bytes = 0;
		while (to < items.length) {
			const size = Buffer.byteLength(JSON.stringify(items[to])) + 1;
			if (to > from && bytes + size > SPOOL_FILE_BYTES) break;
			bytes += size;
			to += 1;
		}
		writeSpoolItems(home, source, items.slice(from, to));
		from = to;
	}
	return performance.now() - started;
}

/** The files waiting in the Home's inbox, over every source. */
export function inboxFilesWaiting(home: string): number {
	const inbox = join(home, ".agents", "memory", "inbox");
	if (!existsSync(inbox)) return 0;
	return readdirSync(inbox, { withFileTypes: true }).reduce((n, entry) => n + (entry.isDirectory() ? readdirSync(join(inbox, entry.name)).length : 1), 0);
}

export interface DrainResult { readonly ms: number; readonly attempts: number }

/**
 * Runs `animus source run <home> --waiting` and waits until the inbox is empty. The Home's own lock serializes this with the timer's drain; a run
 * that finds the Home held leaves the files, so it is run again. A failing run, a run that refused or could not read rows, or an inbox that never empties is an error naming only counts.
 */
export async function drainHomeInbox(home: string): Promise<DrainResult> {
	const started = performance.now();
	for (let attempt = 1; attempt <= DRAIN_ATTEMPTS; attempt += 1) {
		const run = Bun.spawnSync(["animus", "source", "run", home, "--waiting"], { stdout: "pipe", stderr: "pipe" });
		const output = `${new TextDecoder().decode(run.stdout)}${new TextDecoder().decode(run.stderr)}`;
		const waiting = inboxFilesWaiting(home);
		const turned = [...output.matchAll(/\b(refused|unread) (\d+)/gu)].filter(one => Number(one[2]) > 0).map(one => `${one[1]} ${one[2]}`);
		if (turned.length > 0) throw new Error(`A drain reported ${turned.join(", ")}; stopped (the output has only counts).`);
		const busy = /HOME_BUSY/u.test(output);
		if (run.exitCode !== 0 && !busy) throw new Error(`animus source run --waiting exited ${run.exitCode} (${output.length} bytes of output, ${waiting} files waiting).`);
		if (waiting === 0) return { ms: performance.now() - started, attempts: attempt };
		await Bun.sleep(DRAIN_PAUSE_MS);
	}
	throw new Error(`The inbox still holds ${inboxFilesWaiting(home)} files after ${DRAIN_ATTEMPTS} drains.`);
}

/** Spools `items` of a kind in batches of 5,000, draining after each batch; returns the per-batch times. */
export async function spoolKindItems(home: string, kind: AnimusKindName, items: readonly AnimusItem[]): Promise<{ spoolMs: number; drainMs: number }[]> {
	const batches: { spoolMs: number; drainMs: number }[] = [];
	for (let at = 0; at < items.length; at += HISTORY_BATCH_ITEMS) {
		const spoolMs = writeSpoolFiles(home, ANIMUS_SPOOL_SOURCE[kind], items.slice(at, at + HISTORY_BATCH_ITEMS));
		batches.push({ spoolMs, drainMs: (await drainHomeInbox(home)).ms });
	}
	return batches;
}
