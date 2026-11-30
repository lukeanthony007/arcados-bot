import { spawn } from "node:child_process";
import type { MediaTrack } from "../types.js";
import type { User } from "discord.js";

/**
 * Execute yt-dlp command safely using spawn with array arguments
 * This prevents shell injection attacks
 */
function abortError(): Error {
	const error = new Error("The operation was aborted");
	error.name = "AbortError";
	return error;
}

function throwIfAborted(signal?: AbortSignal): void {
	if (signal?.aborted) {
		throw abortError();
	}
}

function waitForRetry(delayMs: number, signal?: AbortSignal): Promise<void> {
	if (signal?.aborted) throw abortError();
	// Promise.withResolvers is unavailable on the supported Node 18 runtime.
	return new Promise<void>((resolve, reject) => {
		if (!signal) {
			setTimeout(resolve, delayMs);
			return;
		}

		const timeout = setTimeout(() => {
			signal.removeEventListener("abort", onAbort);
			resolve();
		}, delayMs);
		const onAbort = () => {
			clearTimeout(timeout);
			signal.removeEventListener("abort", onAbort);
			reject(abortError());
		};
		signal.addEventListener("abort", onAbort, { once: true });
		if (signal.aborted) onAbort();
	});
}

/**
 * Execute yt-dlp command safely using spawn with array arguments
 * This prevents shell injection attacks
 */
function execYtDlp(args: string[], signal?: AbortSignal): Promise<string> {
	throwIfAborted(signal);
	return new Promise<string>((resolve, reject) => {
		const process = spawn("yt-dlp", args);
		let stdout = "";
		let stderr = "";
		let settled = false;
		const timeout = setTimeout(() => {
			process.kill("SIGKILL");
			finish(() => reject(new Error("yt-dlp command timed out after 30 seconds")));
		}, 30000);
		const onStdout = (data: Buffer) => {
			stdout += data.toString();
		};
		const onStderr = (data: Buffer) => {
			stderr += data.toString();
		};
		const cleanup = () => {
			clearTimeout(timeout);
			signal?.removeEventListener("abort", onAbort);
			process.stdout.removeListener("data", onStdout);
			process.stderr.removeListener("data", onStderr);
		};
		const finish = (action: () => void) => {
			if (settled) return;
			settled = true;
			cleanup();
			action();
		};
		const onAbort = () => {
			process.kill("SIGKILL");
			finish(() => reject(abortError()));
		};
		const onError = (error: Error) => {
			finish(() => reject(new Error(`Failed to spawn yt-dlp: ${error.message}`)));
		};

		process.stdout.on("data", onStdout);
		process.stderr.on("data", onStderr);
		// Aborting can settle the lookup before a pending spawn error arrives.
		// Keep its handler until close, which follows the child error/exit events.
		process.on("error", onError);
		process.once("close", (code) => {
			process.removeListener("error", onError);
			if (code === 0) {
				finish(() => resolve(stdout));
			} else {
				finish(() =>
					reject(
						new Error(`yt-dlp exited with code ${code}: ${stderr || "Unknown error"}`),
					),
				);
			}
		});

		signal?.addEventListener("abort", onAbort, { once: true });
		if (signal?.aborted) onAbort();
	});
}

type LookupOptions = { signal?: AbortSignal };


/**
 * Service for searching YouTube and extracting audio URLs
 */
export class YouTubeService {
	private static instance: YouTubeService;
	private readonly maxRetries = 3;
	private readonly retryDelayMs = 1000;

	private constructor() {}

	public static getInstance(): YouTubeService {
		if (!YouTubeService.instance) {
			YouTubeService.instance = new YouTubeService();
		}
		return YouTubeService.instance;
	}

	/**
	 * Retry helper with exponential backoff
	 */
	private async retry<T>(
		operation: () => Promise<T>,
		operationName: string,
		signal?: AbortSignal,
	): Promise<T> {
		let lastError: Error | null = null;

		for (let attempt = 1; attempt <= this.maxRetries; attempt++) {
			if (signal?.aborted) throw abortError();
			try {
				return await operation();
			} catch (error) {
				if (signal?.aborted || (error instanceof Error && error.name === "AbortError")) {
					throw abortError();
				}
				lastError = error as Error;

				if (attempt === this.maxRetries) {
					break;
				}

				const delayMs = this.retryDelayMs * Math.pow(2, attempt - 1);
				console.warn(
					`[YouTubeService] ${operationName} failed (attempt ${attempt}/${this.maxRetries}), retrying in ${delayMs}ms...`,
				);
				await waitForRetry(delayMs, signal);
			}
		}

		throw lastError;
	}

	/**
	 * Search YouTube for a query and return the first result
	 */
	async search(query: string, options: LookupOptions = {}): Promise<MediaTrack | null> {
		const { signal } = options;
		if (signal?.aborted) throw abortError();
		try {
			return await this.retry(async () => {
				const searchQuery = `ytsearch1:${query}`;
				const stdout = await execYtDlp(
					[searchQuery, "--dump-json", "--no-playlist", "--default-search", "ytsearch"],
					signal,
				);
				if (signal?.aborted) throw abortError();
				const videoInfo = JSON.parse(stdout);
				if (!videoInfo || !videoInfo.id) return null;
				await this.getAudioUrlInternal(videoInfo.id, signal);
				if (signal?.aborted) throw abortError();
				return {
					id: videoInfo.id,
					title: videoInfo.title || "Unknown Title",
					url: `https://www.youtube.com/watch?v=${videoInfo.id}`,
					thumbnail:
						videoInfo.thumbnail ||
						`https://img.youtube.com/vi/${videoInfo.id}/maxresdefault.jpg`,
					duration: videoInfo.duration || 0,
					durationFormatted: this.formatDuration(videoInfo.duration || 0),
					channel: videoInfo.channel || videoInfo.uploader || "Unknown Channel",
					queuedBy: null as unknown as User,
					queuedAt: new Date(),
				};
			}, `Search for "${query}"`, signal);
		} catch (error) {
			if (signal?.aborted || (error instanceof Error && error.name === "AbortError")) {
				throw abortError();
			}
			console.error("[YouTubeService] Search error after retries:", error);
			return null;
		}
	}

	/**
	 * Get audio stream URL for a YouTube video ID (with retry)
	 * Returns a URL that can be used with createAudioResource
	 */
	async getAudioUrl(videoId: string, options: LookupOptions = {}): Promise<string> {
		const { signal } = options;
		if (signal?.aborted) throw abortError();
		try {
			return await this.retry(
				() => this.getAudioUrlInternal(videoId, signal),
				`Get audio URL for ${videoId}`,
				signal,
			);
		} catch (error) {
			if (signal?.aborted || (error instanceof Error && error.name === "AbortError")) {
				throw abortError();
			}
			console.error("[YouTubeService] Get audio URL error after retries:", error);
			throw new Error(`Failed to get audio URL for video ${videoId}`);
		}
	}

	/**
	 * Internal method to get audio URL (without retry)
	 */
	private async getAudioUrlInternal(videoId: string, signal?: AbortSignal): Promise<string> {
		const videoUrl = `https://www.youtube.com/watch?v=${videoId}`;
		const stdout = await execYtDlp(
			[
				"-f",
				"bestaudio[ext=webm][acodec=opus]/bestaudio[ext=webm]/bestaudio[ext=m4a]/bestaudio",
				"-g",
				videoUrl,
			],
			signal,
		);
		return stdout.trim();
	}

	/**
	 * Get video info from URL or ID
	 */
	async getVideoInfo(
		urlOrId: string,
		options: LookupOptions = {},
	): Promise<MediaTrack | null> {
		const { signal } = options;
		if (signal?.aborted) throw abortError();
		try {
			let videoUrl = urlOrId;
			if (!urlOrId.includes("youtube.com") && !urlOrId.includes("youtu.be")) {
				videoUrl = `https://www.youtube.com/watch?v=${urlOrId}`;
			}

			const stdout = await execYtDlp(
				[videoUrl, "--dump-json", "--no-playlist"],
				signal,
			);
			if (signal?.aborted) throw abortError();
			const videoInfo = JSON.parse(stdout);
			if (!videoInfo || !videoInfo.id) return null;

			await this.getAudioUrl(videoInfo.id, options);
			if (signal?.aborted) throw abortError();
			return {
				id: videoInfo.id,
				title: videoInfo.title || "Unknown Title",
				url: videoUrl,
				thumbnail:
					videoInfo.thumbnail ||
					`https://img.youtube.com/vi/${videoInfo.id}/maxresdefault.jpg`,
				duration: videoInfo.duration || 0,
				durationFormatted: this.formatDuration(videoInfo.duration || 0),
				channel: videoInfo.channel || videoInfo.uploader || "Unknown Channel",
				queuedBy: null as unknown as User,
				queuedAt: new Date(),
			};
		} catch (error) {
			if (signal?.aborted || (error instanceof Error && error.name === "AbortError")) {
				throw abortError();
			}
			console.error("[YouTubeService] Get video info error:", error);
			return null;
		}
	}

	/**
	 * Format duration in seconds to MM:SS or HH:MM:SS
	 */
	private formatDuration(seconds: number): string {
		const hours = Math.floor(seconds / 3600);
		const minutes = Math.floor((seconds % 3600) / 60);
		const secs = Math.floor(seconds % 60);

		if (hours > 0) {
			return `${hours}:${minutes.toString().padStart(2, "0")}:${secs
				.toString()
				.padStart(2, "0")}`;
		}

		return `${minutes}:${secs.toString().padStart(2, "0")}`;
	}
}

