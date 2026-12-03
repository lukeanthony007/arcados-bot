/**
 * The bot's write side of the Animus port: items go to the spool of the Home named by `ARIYA_ANIMUS_HOME` as files, and a drain outside the
 * bot (a systemd path unit running `animus source run <home> --waiting`) takes them into the Home.
 *
 * Never throws into a handler: a failed write is counted by error code (a Home that is gone, a `.gitignore` that cannot be completed:
 * PORT_GITIGNORE_INCOMPLETE, a file over 1 MB) and logged as one line a minute at most, with counts and codes and never any text.
 * `ARIYA_ANIMUS_HOME` unset means the port is off and nothing is counted. The Home is read from that variable on every call and never
 * derived from the working directory (plan risk R2).
 */
import type { AnimusItem } from "./items";

// The one line that names the engine's spool writer: the pinned bundle built by the engine's scripts/build-port.ts at one commit (3 modules,
// none of the engine's own). A newer engine reaches the bot only when this folder is changed and the bot restarted (plan risk R6). Loaded with
// `require` because the bundle is outside this project and has no types of its own.
export const ANIMUS_PORT_BUNDLE = "/home/luke/.local/share/animus/port/9dee3492f6d8c5dcb1bcb8e8ea6304408d2a8ba7";
export const { writeSpoolItems } = require(`${ANIMUS_PORT_BUNDLE}/spool.js`) as {
	writeSpoolItems: (agencyDir: string, source: string, items: readonly unknown[]) => string;
};
/** The longest the log stays quiet between two lines about failures. */
export const ANIMUS_SPOOL_LOG_INTERVAL_MS = 60_000;

export interface AnimusSpoolDeps {
	/** The Home's folder, or undefined when the port is off. */
	readonly home: () => string | undefined;
	readonly write: (home: string, source: string, items: readonly AnimusItem[]) => unknown;
	readonly now: () => number;
	readonly log: (line: string) => void;
}

export interface AnimusSpoolStats {
	/** Items handed to the spool successfully, and the files that made. */
	readonly itemsWritten: number;
	readonly filesWritten: number;
	/** Writes that failed, in all, and by error code (`UNCODED` for an error with none). */
	readonly failures: number;
	readonly failuresByCode: Readonly<Record<string, number>>;
}

export interface AnimusSpool {
	/** Writes `items` as one spool file of `source`; true when written, false when the port is off, `items` is empty, or the write failed. */
	writeItems(source: string, items: readonly AnimusItem[]): boolean;
	stats(): AnimusSpoolStats;
}

const defaultDeps: AnimusSpoolDeps = {
	home: () => process.env.ARIYA_ANIMUS_HOME || undefined,
	write: (home, source, items) => writeSpoolItems(home, source, items),
	now: () => Date.now(),
	log: line => console.warn(line),
};

const codeOf = (error: unknown): string => {
	const code = (error as { code?: unknown } | null)?.code;
	return typeof code === "string" && /^[A-Z][A-Z0-9_]{2,60}$/.test(code) ? code : "UNCODED";
};

/** Make a spool over its edges (the Home variable, the writer, the clock, the log); the bot uses `animusSpool`. */
export function createAnimusSpool(overrides: Partial<AnimusSpoolDeps> = {}): AnimusSpool {
	const deps = { ...defaultDeps, ...overrides };
	let itemsWritten = 0;
	let filesWritten = 0;
	let failures = 0;
	const byCode: Record<string, number> = {};
	let loggedAt = Number.NEGATIVE_INFINITY;
	let loggedFailures = 0;

	return {
		writeItems(source, items) {
			const home = deps.home();
			if (home === undefined || items.length === 0) return false;
			try {
				deps.write(home, source, items);
				itemsWritten += items.length;
				filesWritten += 1;
				return true;
			} catch (error) {
				failures += 1;
				const code = codeOf(error);
				byCode[code] = (byCode[code] ?? 0) + 1;
				try {
					const now = deps.now();
					if (now - loggedAt >= ANIMUS_SPOOL_LOG_INTERVAL_MS) {
						const codes = Object.entries(byCode).map(([name, n]) => `${name}=${n}`).join(" ");
						deps.log(`[animus] spool: ${failures - loggedFailures} write failure(s) since the last line, ${failures} in all (${codes}); ${itemsWritten} items written`);
						loggedAt = now;
						loggedFailures = failures;
					}
				} catch {
					// A log that fails is no reason to throw into a handler.
				}
				return false;
			}
		},
		stats: () => ({ itemsWritten, filesWritten, failures, failuresByCode: { ...byCode } }),
	};
}

/** The bot's spool, over `ARIYA_ANIMUS_HOME`. */
export const animusSpool: AnimusSpool = createAnimusSpool();
