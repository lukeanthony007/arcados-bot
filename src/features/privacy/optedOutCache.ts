/**
 * The set of users who opted out, cached for a short time so a message does not cost a query.
 *
 * Fails closed: when nothing is cached and the read fails the error is thrown, so a caller refuses to store or read rather than treat
 * everyone as opted in. A failed refresh keeps serving the last good answer. `invalidate` bumps a generation, and a read that started before
 * it can neither be cached nor returned: it is read again, so an opt-out made while a read was in flight is never lost.
 */
export interface OptedOutCache {
	/** The opted-out user ids; throws when there is no answer to give. */
	ids(): Promise<ReadonlySet<string>>;
	/** Forget the cached answer: the next `ids` reads again. */
	invalidate(): void;
}

const READ_ATTEMPTS = 3;

export function createOptedOutCache(read: () => Promise<ReadonlySet<string>>, ttlMs: number, now: () => number = Date.now): OptedOutCache {
	let cached: { at: number; ids: ReadonlySet<string> } | null = null;
	let generation = 0;
	return {
		invalidate() {
			generation += 1;
			if (cached) cached = { ...cached, at: Number.NEGATIVE_INFINITY };
		},
		async ids() {
			if (cached && now() - cached.at < ttlMs) return cached.ids;
			for (let attempt = 0; attempt < READ_ATTEMPTS; attempt += 1) {
				const started = generation;
				let fresh: ReadonlySet<string>;
				try {
					fresh = await read();
				} catch (error) {
					if (cached) return cached.ids;
					throw error;
				}
				if (generation !== started) continue;
				cached = { at: now(), ids: fresh };
				return fresh;
			}
			throw new Error("The opt-out list changed during every read.");
		},
	};
}
