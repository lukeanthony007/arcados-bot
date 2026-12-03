/**
 * Compares the bot's Animus Home with Postgres, kind by kind (plan step B6, proof P4), and sends again what differs.
 *
 *   bun run src/scripts/animus-compare.ts <home-folder> [--no-repair]
 *
 * Each side is reduced to one line per entity, `key|field|...` in key order (texts as md5, times as whole milliseconds; see
 * `history-digest.ts`), and the sha256 of the lines is the kind's digest. Postgres is read in one READ ONLY statement a kind; the Home is
 * `domain.sqlite` opened read-only. Where the digests differ the script prints only how many keys differ in each field. Unless `--no-repair`,
 * it then spools the differing rows again from Postgres, drains the Home and compares again, for at most 3 rounds. Never prints a key or a text.
 */
import { Database } from "bun:sqlite";
import {
	digestOfRows, digestRowOfLine, digestSql, diffDigestRows, HISTORY_KINDS, homeDigestValues, type DigestDifference, type DigestRow,
} from "../features/animus/history-digest";
import type { AnimusKindName } from "../features/animus/items";
import { homeDomainPath, homeFromArguments, HISTORY_BATCH_ITEMS, readKindItems, readOnlyPostgres, readPostgresUrl, spoolKindItems } from "../features/animus/history-port";

const REPAIR_ROUNDS = 3;
const home = homeFromArguments(process.argv.slice(2), "animus-compare.ts");
const repair = !process.argv.includes("--no-repair");
const url = readPostgresUrl(home);

/** Every entity of each kind in the Home, from one read transaction of `domain.sqlite`. */
function readHomeRows(): Record<AnimusKindName, DigestRow[]> {
	const domain = new Database(homeDomainPath(home), { readonly: true });
	domain.exec("PRAGMA busy_timeout = 5000");
	try {
		domain.exec("BEGIN");
		const rows = {} as Record<AnimusKindName, DigestRow[]>;
		const query = domain.query<{ key: string; fields: string }, [string]>("SELECT e.key AS key, e.fields AS fields FROM entity e JOIN kind k ON k.kind_id = e.kind_id WHERE k.name = ?");
		for (const kind of HISTORY_KINDS) rows[kind] = query.all(kind).map(one => ({ key: one.key, values: homeDigestValues(kind, JSON.parse(one.fields) as Record<string, unknown>) }));
		domain.exec("COMMIT");
		return rows;
	} finally {
		domain.close();
	}
}

/** Postgres's digest rows, one READ ONLY statement a kind. */
async function readPostgresRows(): Promise<Record<AnimusKindName, DigestRow[]>> {
	return readOnlyPostgres(url, async tx => {
		const rows = {} as Record<AnimusKindName, DigestRow[]>;
		for (const kind of HISTORY_KINDS) {
			const read = (await tx.unsafe(digestSql(kind))) as { key: string; rest: string }[];
			rows[kind] = read.map(one => digestRowOfLine(String(one.key), String(one.rest)));
		}
		return rows;
	});
}

/** Prints the table of one round and returns what differs. */
async function compareOnce(round: number): Promise<Partial<Record<AnimusKindName, DigestDifference>>> {
	const postgres = await readPostgresRows();
	const held = readHomeRows();
	const differing: Partial<Record<AnimusKindName, DigestDifference>> = {};
	console.log(`\nRound ${round}:`);
	for (const kind of HISTORY_KINDS) {
		const pgDigest = digestOfRows(postgres[kind]);
		const homeDigest = digestOfRows(held[kind]);
		const equal = pgDigest === homeDigest;
		console.log(`  ${kind.padEnd(10)} postgres ${String(postgres[kind].length).padStart(7)} ${pgDigest}\n  ${"".padEnd(10)} home     ${String(held[kind].length).padStart(7)} ${homeDigest}  ${equal ? "EQUAL" : "DIFFER"}`);
		if (equal) continue;
		const difference = diffDigestRows(kind, postgres[kind], held[kind]);
		differing[kind] = difference;
		const byField = Object.entries(difference.fields).map(([name, n]) => `${name}=${n}`).join(" ");
		console.log(`  ${"".padEnd(10)} keys missing from the Home ${difference.missing}, only in the Home ${difference.extra}, differing by field: ${byField || "none"}`);
	}
	return differing;
}

let differing = await compareOnce(1);
for (let round = 1; repair && round <= REPAIR_ROUNDS && Object.keys(differing).length > 0; round += 1) {
	const sent = await readOnlyPostgres(url, async tx => {
		const counts: string[] = [];
		for (const kind of HISTORY_KINDS) {
			const keys = differing[kind]?.toRespool ?? [];
			let respooled = 0;
			for (let at = 0; at < keys.length; at += HISTORY_BATCH_ITEMS) {
				const items = await readKindItems(tx, kind, keys.slice(at, at + HISTORY_BATCH_ITEMS));
				await spoolKindItems(home, kind, items);
				respooled += items.length;
			}
			if (keys.length > 0) counts.push(`${respooled} ${kind}`);
		}
		return counts;
	});
	console.log(`\nRepair ${round}: sent again from Postgres and drained: ${sent.join(", ") || "nothing"}.`);
	differing = await compareOnce(round + 1);
}

const left = Object.keys(differing);
console.log(left.length === 0 ? "\nAll five kinds equal: counts and digests." : `\nStill differing: ${left.join(", ")}.`);
process.exit(left.length === 0 ? 0 : 1);
