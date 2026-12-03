/**
 * Shadow reads of the Animus port (plan step B7): with `ARIYA_CONTEXT=shadow`, each reply turn also asks the Home's `port.context` for the speaker
 * and the people the turn names, off the reply's path, and logs only how long it took and how many characters each part of the answer had.
 * The answer is never used: the reply is built from Postgres as before. `ARIYA_CONTEXT` unset or `postgres` does nothing and does not load the port.
 *
 * Nothing here logs a text, a name or an id: a line holds part names, character counts, milliseconds and the process's resident memory, and an
 * error line only its code. Never throws into a handler. The port is opened once per process, over the Home named by `ARIYA_ANIMUS_HOME`
 * (read-only use: `context` opens the stores read-only for each call).
 */
import { realpathSync } from "node:fs";
import { homedir } from "node:os";
import { relative, resolve, sep } from "node:path";
import { ANIMUS_PORT_BUNDLE } from "./spool";

/** The turns whose times the rolling p95 holds. */
export const CONTEXT_SHADOW_WINDOW_TURNS = 1000;
/** The longest the log stays quiet between two p95 lines, and between two error lines. */
export const CONTEXT_SHADOW_P95_INTERVAL_MS = 3_600_000;
export const CONTEXT_SHADOW_ERROR_INTERVAL_MS = 60_000;
/** The speaker and at most two others, inside the engine's four subjects. */
export const CONTEXT_SHADOW_SUBJECTS_MAX = 3;

export type ContextMode = "postgres" | "shadow";

/** `ARIYA_CONTEXT`: `shadow` reads the port beside Postgres; anything else (unset, `postgres`) leaves the bot as it was. */
export function contextModeFrom(value: string | undefined): ContextMode {
	return value?.trim().toLowerCase() === "shadow" ? "shadow" : "postgres";
}

/** What a turn names, as the bot has it without a database read: who spoke, who they mentioned, who they replied to. */
export interface ContextTurn {
	readonly speakerId: string;
	readonly content: string;
	readonly replyToAuthorId?: string | undefined;
}

/** The ids of the people in a turn, speaker first, at most `CONTEXT_SHADOW_SUBJECTS_MAX`. */
export function subjectIdsOfTurn(turn: ContextTurn): string[] {
	const found: string[] = [];
	const add = (id: string | undefined) => {
		if (id && /^\d{1,25}$/.test(id) && !found.includes(id)) found.push(id);
	};
	add(turn.speakerId);
	for (const mention of turn.content.matchAll(/<@!?(\d+)>/g)) add(mention[1]);
	add(turn.replyToAuthorId);
	return found.slice(0, CONTEXT_SHADOW_SUBJECTS_MAX);
}

/**
 * The agency address the engine gives a Home folder: its path under the person's home folder (`$HOME`, as the engine reads it), lower-case, joined with `/`
 * (`<home>/Source/study/x` is `source/study/x`). Undefined for a folder outside the home folder.
 */
export function animusAddressOf(agencyDir: string, home: string = process.env.HOME || homedir()): string | undefined {
	const real = (path: string): string => {
		try {
			return realpathSync(resolve(path));
		} catch {
			return resolve(path);
		}
	};
	const inside = relative(real(home), real(agencyDir));
	if (inside === "" || inside.startsWith("..") || resolve(inside) === inside) return undefined;
	return inside.split(sep).map(part => part.toLowerCase()).join("/");
}

/** What the port returns for `context`, as far as the bot reads it. */
export interface ContextAnswer {
	readonly parts: readonly { readonly subject: string; readonly part: string; readonly chars: number }[];
	readonly cut: boolean;
}
export interface ContextPort {
	context(request: { readonly subjects: readonly string[]; readonly chars?: number }): ContextAnswer;
}

/** The reads of the engine's port the bot uses: `context` for a reply, `entity` to see whether a Home holds someone. */
export interface AnimusReadPort extends ContextPort {
	entity(id: string): unknown;
}

/**
 * Opens the port of a Home. The bundle is loaded here, on first use, so a bot that is not shadowing never reads its 2 MB; it is pinned to the
 * same commit as the spool (`ANIMUS_PORT_BUNDLE`).
 */
export function openAnimusPort(home: string): AnimusReadPort {
	const { openPort } = require(`${ANIMUS_PORT_BUNDLE}/port.js`) as { openPort: (agencyDir: string) => AnimusReadPort };
	return openPort(home);
}

export interface ContextShadowDeps {
	readonly mode: () => ContextMode;
	/** The Home's folder, or undefined when the port is off. */
	readonly home: () => string | undefined;
	/** Opens the port of a Home; called once per process while it succeeds. */
	readonly openPort: (home: string) => ContextPort;
	/** The address of a Home folder (see `animusAddressOf`). */
	readonly addressOf: (home: string) => string | undefined;
	/** Runs the read after the caller has returned. */
	readonly defer: (work: () => void) => void;
	readonly now: () => number;
	readonly wallClock: () => number;
	readonly rssBytes: () => number;
	readonly log: (line: string) => void;
}

export interface ContextShadowStats {
	/** Turns read, turns whose read failed, and the times kept for the p95. */
	readonly turns: number;
	readonly failures: number;
}

export interface ContextShadow {
	/** Schedules the shadow read for a reply turn; returns at once and never throws. */
	observe(turn: ContextTurn): void;
	stats(): ContextShadowStats;
}

const defaultDeps: ContextShadowDeps = {
	mode: () => contextModeFrom(process.env.ARIYA_CONTEXT),
	home: () => process.env.ARIYA_ANIMUS_HOME || undefined,
	openPort: home => openAnimusPort(home),
	addressOf: home => animusAddressOf(home),
	defer: work => { setTimeout(work, 0); },
	now: () => performance.now(),
	wallClock: () => Date.now(),
	rssBytes: () => process.memoryUsage.rss(),
	log: line => console.log(line),
};

const codeOf = (error: unknown): string => {
	const code = (error as { code?: unknown } | null)?.code;
	return typeof code === "string" && /^[A-Z][A-Z0-9_]{2,60}$/.test(code) ? code : "UNCODED";
};
const oneDecimal = (n: number): string => n.toFixed(1);
const megabytes = (bytes: number): string => `${Math.round(bytes / 1_048_576)}MB`;

/** The p95 of `values` by the nearest-rank rule. */
export function p95Of(values: readonly number[]): number {
	if (values.length === 0) return 0;
	const sorted = [...values].sort((a, b) => a - b);
	return sorted[Math.min(sorted.length - 1, Math.ceil(0.95 * sorted.length) - 1)]!;
}

/** A store another process holds for a moment: asked again once before it counts as a failure. */
const isBusy = (error: unknown): boolean => /^SQLITE_BUSY/.test(String((error as { code?: unknown } | null)?.code ?? ""));

function askOnce(port: ContextPort, subjects: readonly string[]): ContextAnswer {
	try {
		return port.context({ subjects });
	} catch (error) {
		if (!isBusy(error)) throw error;
		return port.context({ subjects });
	}
}

/** Make a shadow reader over its edges (the mode, the Home, the port, the clock, the log); the bot uses `animusContextShadow`. */
export function createContextShadow(overrides: Partial<ContextShadowDeps> = {}): ContextShadow {
	const deps = { ...defaultDeps, ...overrides };
	let port: ContextPort | undefined;
	let portHome: string | undefined;
	let turns = 0;
	let failures = 0;
	const recent: number[] = [];
	let loggedP95At = Number.NEGATIVE_INFINITY;
	let loggedErrorAt = Number.NEGATIVE_INFINITY;
	let failuresSinceLine = 0;
	const byCode: Record<string, number> = {};

	const say = (line: string) => {
		try {
			deps.log(line);
		} catch {
			// A log that fails is no reason to throw into a handler.
		}
	};

	const fail = (error: unknown) => {
		failures += 1;
		failuresSinceLine += 1;
		const code = codeOf(error);
		byCode[code] = (byCode[code] ?? 0) + 1;
		const at = deps.wallClock();
		if (at - loggedErrorAt < CONTEXT_SHADOW_ERROR_INTERVAL_MS) return;
		loggedErrorAt = at;
		say(`[animus] context shadow: ${failuresSinceLine} failed read(s) since the last line, ${failures} in all (${Object.entries(byCode).map(([name, n]) => `${name}=${n}`).join(" ")}); ${turns} turns read`);
		failuresSinceLine = 0;
	};

	const read = (turn: ContextTurn) => {
		try {
			const home = deps.home();
			if (home === undefined || deps.mode() !== "shadow") return;
			const address = deps.addressOf(home);
			if (address === undefined) throw Object.assign(new Error("home outside the person's folder"), { code: "CONTEXT_HOME_ADDRESS" });
			const subjects = subjectIdsOfTurn(turn).map(id => `${address}:member:${id}`);
			if (subjects.length === 0) return;
			if (port === undefined || portHome !== home) {
				port = deps.openPort(home);
				portHome = home;
			}
			const started = deps.now();
			const answer = askOnce(port, subjects);
			const ms = deps.now() - started;

			turns += 1;
			recent.push(ms);
			if (recent.length > CONTEXT_SHADOW_WINDOW_TURNS) recent.shift();
			const bySubject = subjects.map(subject => answer.parts
				.filter(part => part.subject === subject)
				.map(part => `${part.part}:${part.chars}`).join(","));
			const total = answer.parts.reduce((sum, part) => sum + part.chars, 0);
			say(`[animus] context shadow: ${answer.parts.length} parts, ${total} chars (${bySubject.map((parts, at) => `s${at}[${parts}]`).join(" ")}), cut=${answer.cut}, ${oneDecimal(ms)} ms, rss ${megabytes(deps.rssBytes())}`);

			const at = deps.wallClock();
			// The first p95 line comes an hour after the first turn read, then one an hour.
			if (loggedP95At === Number.NEGATIVE_INFINITY) loggedP95At = at;
			else if (at - loggedP95At >= CONTEXT_SHADOW_P95_INTERVAL_MS) {
				loggedP95At = at;
				say(`[animus] context shadow p95: ${oneDecimal(p95Of(recent))} ms over the last ${recent.length} turns, max ${oneDecimal(Math.max(...recent))} ms, rss ${megabytes(deps.rssBytes())}`);
			}
		} catch (error) {
			fail(error);
		}
	};

	return {
		observe(turn) {
			try {
				if (deps.mode() !== "shadow" || deps.home() === undefined) return;
				deps.defer(() => read(turn));
			} catch {
				// Never into a handler.
			}
		},
		stats: () => ({ turns, failures }),
	};
}

/** The bot's shadow reader, over `ARIYA_CONTEXT` and `ARIYA_ANIMUS_HOME`. */
export const animusContextShadow: ContextShadow = createContextShadow();
