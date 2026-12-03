/**
 * Loads the bot's whole history from Postgres into its Animus Home (plan step B5): guilds, channels, members, memberships, then messages in id
 * order, 5,000 items a batch, through the bot's own items and its pinned spool writer, draining the Home between batches.
 *
 *   bun run src/scripts/animus-backfill.ts <home-folder>
 *
 * The Home has no default. Postgres is read in one REPEATABLE READ, READ ONLY transaction, SELECT only. Prints counts, sizes and times, never a
 * text, a name or a key. A row a live edit changed after this read is put right by `animus-compare` (plan risk R4).
 */
import { HISTORY_KINDS } from "../features/animus/history-digest";
import { homeFromArguments, readKindItems, readOnlyPostgres, readPostgresUrl, spoolKindItems } from "../features/animus/history-port";

const seconds = (ms: number) => `${(ms / 1000).toFixed(2)} s`;
const millis = (ms: number) => `${ms.toFixed(ms < 100 ? 1 : 0)} ms`;

const home = homeFromArguments(process.argv.slice(2), "animus-backfill.ts");
const url = readPostgresUrl(home);

const readStarted = performance.now();
const history = await readOnlyPostgres(url, async tx => {
	const read = {} as Record<(typeof HISTORY_KINDS)[number], Awaited<ReturnType<typeof readKindItems>>>;
	for (const kind of HISTORY_KINDS) read[kind] = await readKindItems(tx, kind);
	return read;
});
console.log(`Read from Postgres in ${seconds(performance.now() - readStarted)} (REPEATABLE READ, READ ONLY): ${HISTORY_KINDS.map(kind => `${history[kind].length} ${kind}`).join(", ")}.`);

let longestDrain = 0;
let drains = 0;
let drainTotal = 0;
let spoolTotal = 0;
for (const kind of HISTORY_KINDS) {
	const batches = await spoolKindItems(home, kind, history[kind]);
	batches.forEach((batch, at) => {
		drains += 1;
		drainTotal += batch.drainMs;
		spoolTotal += batch.spoolMs;
		longestDrain = Math.max(longestDrain, batch.drainMs);
		if (kind === "message" || batches.length > 1) console.log(`  ${kind} batch ${at + 1}/${batches.length}: spool ${millis(batch.spoolMs)}, drain ${seconds(batch.drainMs)}`);
	});
	if (kind !== "message") console.log(`${kind}: ${history[kind].length} items spooled in ${batches.length} batch(es), spool ${millis(batches.reduce((n, one) => n + one.spoolMs, 0))}, drain ${seconds(batches.reduce((n, one) => n + one.drainMs, 0))}.`);
}
console.log(`Done: ${drains} drains, together ${seconds(drainTotal)} (longest ${seconds(longestDrain)}); spool writes together ${seconds(spoolTotal)}.`);
