/**
 * Times the bot's shadow read against a Home (plan proof P7, lite): `port.context` for a sampled member and two others, as a reply turn asks it.
 *
 *   bun run src/scripts/animus-context-bench.ts <home-folder> [--turns 1000]
 *
 * The members are drawn at random from the Home's own `member` entities, read from `domain.sqlite` opened read-only; the port opens the stores
 * read-only for each call, so nothing is written. Prints counts, milliseconds, part names and the process's memory, never a key, a name or a text.
 * The Home folder has no default.
 */
import { Database } from "bun:sqlite";
import { animusAddressOf, openAnimusPort, p95Of, subjectIdsOfTurn } from "../features/animus/context-shadow";
import { homeDomainPath, homeFromArguments } from "../features/animus/history-port";

const argv = process.argv.slice(2);
const turnsAt = argv.indexOf("--turns");
const TURNS = turnsAt >= 0 ? Number(argv[turnsAt + 1]) : 1000;
const home = homeFromArguments(argv.filter((one, at) => one !== "--turns" && argv[at - 1] !== "--turns"), "animus-context-bench.ts");
const address = animusAddressOf(home);
if (address === undefined) {
	console.error("The Home is outside your home folder, so its address is not known. Nothing was read.");
	process.exit(2);
}

const domain = new Database(homeDomainPath(home), { readonly: true });
const keys = domain.query<{ key: string }, []>("SELECT e.key AS key FROM entity e JOIN kind k ON k.kind_id = e.kind_id WHERE k.name = 'member'").all().map(row => row.key);
domain.close();
if (keys.length < 3) {
	console.error(`The Home holds ${keys.length} members: too few to sample.`);
	process.exit(2);
}

const pick = (): string => keys[Math.floor(Math.random() * keys.length)]!;
const rssBefore = process.memoryUsage.rss();
const port = openAnimusPort(home);
const times: number[] = [];
const partTotals: Record<string, number> = {};
let withWords = 0;
let characters = 0;
for (let at = 0; at < TURNS; at += 1) {
	const speaker = pick();
	const turn = { speakerId: speaker, content: `<@${pick()}> <@${pick()}>` };
	const subjects = subjectIdsOfTurn(turn).map(id => `${address}:member:${id}`);
	const started = performance.now();
	const answer = port.context({ subjects });
	times.push(performance.now() - started);
	for (const part of answer.parts) {
		partTotals[part.part] = (partTotals[part.part] ?? 0) + 1;
		characters += part.chars;
	}
	if (answer.parts.some(part => part.part === "words")) withWords += 1;
}
const sorted = [...times].sort((a, b) => a - b);
const mb = (bytes: number) => Math.round(bytes / 1_048_576);
console.log(`${TURNS} turns over ${keys.length} members in the Home`);
console.log(`ms: median ${sorted[Math.floor(sorted.length / 2)]!.toFixed(2)}, p95 ${p95Of(times).toFixed(2)}, p99 ${sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.99))]!.toFixed(2)}, max ${sorted.at(-1)!.toFixed(2)}`);
console.log(`parts returned (turns holding each): ${Object.entries(partTotals).map(([name, n]) => `${name}=${n}`).join(" ")}; ${withWords} turns had words; ${Math.round(characters / TURNS)} characters a turn on average`);
console.log(`rss: ${mb(rssBefore)} MB before the port bundle is loaded, ${mb(process.memoryUsage.rss())} MB after the turns`);
