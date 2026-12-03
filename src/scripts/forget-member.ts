/**
 * Forgets one member in the bot's Postgres, and says what to type to forget them in the bot's Animus Home (plan step B8, section 2.7).
 *
 *   bun run src/scripts/forget-member.ts <user_id> --home <home-folder> [--confirm]
 *
 * Without `--confirm` it only counts, in one READ ONLY transaction: for each table, the rows it would delete or change and the array elements it
 * would remove, then every column that holds the id today. With `--confirm` it does the same in one transaction that commits only when it ends,
 * counts what is left, and sends the blanked member rows to the Home's spool so its `out` field drops their words. Only counts are printed,
 * except the commands for the Home, which hold the id because Luke types them.
 *
 * The Home's own forgetting is the engine's purge, which asks a person at the terminal for the confirm (`/animus purge <set> confirm`). This script does
 * not run it or pass it: it prints the four lines to type in a session started in the Home's folder, in the order the plan gives (opt-out first,
 * which this script sets; then the purge). Run by Luke only: a member asks Luke after `/privacy optout`.
 *
 * Exit status: 0 done (or counted), 2 wrong arguments or no such member, 3 the scan found the id somewhere the forget does not leave it, 4 done in Postgres but the Home's spool refused the rows.
 */
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { animusAddressOf, openAnimusPort } from "../features/animus/context-shadow";
import { ANIMUS_SPOOL_SOURCE, buildMemberItem, buildMembershipItem, type MemberRow } from "../features/animus/items";
import { readOnlyPostgres, readPostgresUrl } from "../features/animus/history-port";
import { writeSpoolItems } from "../features/animus/spool";
import {
	countMemberRows, homePurgeCommands, NO_SUCH_MEMBER, parseForgetArguments, planForgetSteps, readPublicSchema, runForgetSteps, scanForUserResidue, unexpectedResidue,
	type ForgetSql, type ForgetStepResult, type ResidueRow,
} from "../features/privacy/forget-member";

const parsed = parseForgetArguments(process.argv.slice(2));
if (typeof parsed === "string") {
	console.error(`${parsed}\nUsage: bun run src/scripts/forget-member.ts <user_id> --home <home-folder> [--confirm]`);
	process.exit(2);
}
const { userId, confirm } = parsed;
const home = resolve(parsed.home);
if (!existsSync(resolve(home, ".agents"))) {
	console.error(`${home} has no .agents folder: not an agency's Home. Nothing was read or written.`);
	process.exit(2);
}

function printSteps(title: string, results: readonly ForgetStepResult[]): void {
	console.log(`\n${title}`);
	for (const one of results) console.log(`  ${one.table.padEnd(26)} ${String(one.rows).padStart(7)} rows ${String(one.elements).padStart(6)} elements  ${one.what}`);
}

function printResidue(title: string, residue: readonly ResidueRow[]): void {
	console.log(`\n${title}: ${residue.length === 0 ? "none" : `${residue.reduce((sum, one) => sum + one.rows, 0)} rows in ${residue.length} columns`}`);
	for (const one of residue) console.log(`  ${one.table}.${one.column}: ${one.rows}`);
}

/** The blanked member rows, as the bot's shadow writes send them (a member item and a membership item for each row). */
async function spoolBlankedMembers(tx: ForgetSql): Promise<number> {
	const rows = (await tx.unsafe("SELECT * FROM members WHERE user_id = $1::text", [userId])) as MemberRow[];
	if (rows.length === 0) return 0;
	writeSpoolItems(home, ANIMUS_SPOOL_SOURCE.member, rows.map(buildMemberItem));
	writeSpoolItems(home, ANIMUS_SPOOL_SOURCE.membership, rows.map(buildMembershipItem));
	return rows.length;
}

/** Whether the Home's domain store holds the member's entity, read through the port (read-only); words only, never the entity. */
function homeHoldsMember(): string {
	try {
		const address = animusAddressOf(home);
		if (address === undefined) return "unknown (the Home is outside your home folder, so its address is not known)";
		return openAnimusPort(home).entity(`${address}:member:${userId}`) === undefined ? "no" : "yes";
	} catch {
		return "unknown (the Home could not be opened read-only)";
	}
}

const url = readPostgresUrl(home);

/** `--confirm` needs the column that keeps the blanked member row opted out; the bot creates it when it starts with this version. */
const SWITCH_MISSING = "members.opted_out does not exist yet: start the bot with this version once (it adds the column), then run this again. Nothing was changed.";

if (!confirm) {
	await readOnlyPostgres(url, async tx => {
		if ((await countMemberRows(tx, userId)) === 0) {
			console.error(NO_SUCH_MEMBER);
			process.exit(2);
		}
		const schema = await readPublicSchema(tx);
		if (schema.get("members")?.has("opted_out") !== true) console.log(`Note: ${SWITCH_MISSING}`);
		printSteps("Dry run: what --confirm would do (counts only; nothing is changed)", await runForgetSteps(tx, planForgetSteps(schema), userId, false));
		printResidue("Columns that hold the id today", await scanForUserResidue(tx, schema, userId));
	});
	console.log(`\nThe Home holds the member: ${homeHoldsMember()}`);
	console.log("\nRun again with --confirm to do it. Then, in a session started in the Home's folder, type (the engine asks a person to confirm):");
	for (const line of homePurgeCommands(userId)) console.log(`  ${line}`);
	process.exit(0);
}

const sql = new Bun.SQL(url);
let leftover: ResidueRow[] = [];
let spooled = 0;
let spoolFailure: string | undefined;
try {
	await sql.begin(async (tx: Bun.SQL) => {
		if ((await countMemberRows(tx, userId)) === 0) {
			console.error(NO_SUCH_MEMBER);
			process.exit(2);
		}
		const schema = await readPublicSchema(tx);
		if (schema.get("members")?.has("opted_out") !== true) {
			console.error(SWITCH_MISSING);
			process.exit(2);
		}
		printSteps("Forgotten in Postgres", await runForgetSteps(tx, planForgetSteps(schema), userId, true));
		leftover = await scanForUserResidue(tx, schema, userId);
	});
	// After the commit: a Home that cannot take the rows must not undo a forget that already happened.
	try {
		spooled = await spoolBlankedMembers(sql);
	} catch (error) {
		spoolFailure = (error as { code?: unknown } | null)?.code?.toString() ?? "UNCODED";
	}
} finally {
	await sql.close();
}
printResidue("Columns that still hold the id", leftover);
const unexpected = unexpectedResidue(leftover);
console.log(`\nBlanked member rows kept, so the bot stores none of their messages again: ${spooled > 0 ? `${spooled}, sent to the Home's spool` : spoolFailure === undefined ? "none held" : `not sent to the Home's spool (${spoolFailure}); the committed forget stands`}.`);
console.log("\nNow forget them in the Home. In a session started in the Home's folder, type (the engine asks a person to confirm):");
for (const line of homePurgeCommands(userId)) console.log(`  ${line}`);
console.log("\nWhat neither can reach: text already sent to a model, backups of the database, and the engine's own list of what a purge cannot remove (shown by `show`).");
if (spoolFailure !== undefined) process.exitCode = 4;
if (unexpected.length > 0) {
	console.error(`\nThe id is still held by ${unexpected.length} columns that the forget does not leave it in (listed above). Postgres was changed; look at them.`);
	process.exit(3);
}
