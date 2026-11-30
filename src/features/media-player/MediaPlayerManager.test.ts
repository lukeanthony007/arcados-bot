import { afterAll, beforeEach, describe, expect, mock, test } from "bun:test";
import type { YouTubeService } from "./services/YouTubeService.js";
import type { MediaTrack } from "./types.js";

const sessions = new Map<string, any>();
const joined: string[] = [];
const searches: Array<{ query: string; signal?: AbortSignal; resolve: (track: any) => void; reject: (error: Error) => void }> = [];
const playbackInstances: any[] = [];
const embedWrites: any[] = [];
const embedDeletes: any[] = [];
const errors: any[] = [];
let embedWriteGate: { promise: Promise<any>; resolve: (message: any) => void } | undefined;


mock.module("@discordjs/voice", () => ({
  createAudioPlayer: () => ({ subscribe() {} }),
  AudioPlayerStatus: { Idle: "idle", Playing: "playing" },
  VoiceConnectionStatus: { Ready: "ready" },
  entersState: async () => undefined,
}));
mock.module("../../handlers/voice/tts/services/VoiceConnectionManager.js", () => ({
  VoiceConnectionManager: { getInstance: () => ({
    getSession: (guildId: string) => sessions.get(guildId),
    joinChannel: async (channel: any) => {
      joined.push(channel.guildId);
      sessions.set(channel.guildId, { connection: { subscribe() {} } });
    },
    leaveChannel: async (guildId: string) => { sessions.delete(guildId); },
  }) },
}));
mock.module("./PlaybackController.js", () => ({
  PlaybackController: class {
    tracks: Array<{ id: string }> = [];
    stopped = 0;
    callback?: () => void;
    constructor() { playbackInstances.push(this); }
    getPlayer() { return {}; }
    stop() { this.stopped++; }
    cleanup() {}
    play(track: { id: string }) { this.tracks.push(track); }
    setOnTrackEnd(callback: () => void) { this.callback = callback; }
    getPosition() { return 0; }
    pause() {}
    resume() {}
    seek() {}
    setVolume() {}
    getVolume() { return 1; }
  },
}));
mock.module("./EmbedController.js", () => ({
  EmbedController: class {
    async createOrUpdateEmbed(channel: any, state: any) {
      embedWrites.push({ channel, state: { ...state } });
      if (embedWriteGate) return embedWriteGate.promise;
      return { id: "embed" };
    }
    async deleteEmbed(...args: any[]) { embedDeletes.push(args); }
  },
}));

const { MediaPlayerManager } = await import("./MediaPlayerManager.js");
function search(query: string, options?: Parameters<YouTubeService["search"]>[1]) {
  return new Promise<any>((resolve, reject) => {
    searches.push({ query, signal: options?.signal, resolve, reject });
  });
}
const manager = MediaPlayerManager.getInstance();
const guildChannel = (guildId: string) => ({ id: `text-${guildId}`, guildId, send: mock() });
const voiceChannel = (guildId: string) => ({ guildId });
const user = { id: "user" } as any;
const makeTrack = (id: string): MediaTrack => ({ id, title: id, url: `https://example.invalid/${id}`, duration: 10, durationFormatted: "0:10", thumbnail: "", channel: "", queuedBy: user, queuedAt: new Date(0) });

function reset() {
  const internals = manager as any;
  embedWriteGate = undefined;
  internals.youtubeService = { search };
  for (const interval of internals.embedUpdateIntervals.values()) clearInterval(interval);
  internals.players.clear();
  internals.queues.clear();
  internals.states.clear();
  internals.searchControllers.clear();
  internals.requestGenerations.clear();
  internals.embedUpdateIntervals.clear();
  internals.client = undefined;
  sessions.clear();
  joined.length = 0;
  searches.length = 0;
  playbackInstances.length = 0;
  embedWrites.length = 0;
  embedDeletes.length = 0;
  errors.length = 0;
  console.error = (...args: any[]) => errors.push(args);
}

beforeEach(reset);
afterAll(() => { console.error = originalConsoleError; });
const originalConsoleError = console.error;

describe("MediaPlayerManager request cancellation", () => {
  test("stop cancels overlapping lookups and ignores late results without recreating guild state", async () => {
    const first = manager.play("g1", "first", user, guildChannel("g1") as any, voiceChannel("g1") as any);
    const second = manager.play("g1", "second", user, guildChannel("g1") as any, voiceChannel("g1") as any);
    await Promise.resolve();
    const controllers = (manager as any).searchControllers.get("g1");
    expect(controllers.size).toBe(2);
    await manager.stop("g1");
    expect(searches.every((search) => search.signal?.aborted)).toBe(true);
    searches[0]!.resolve(makeTrack("late-1"));
    searches[1]!.resolve(makeTrack("late-2"));
    await Promise.all([first, second]);
    expect(joined).toEqual([]);
    expect(manager.getQueue("g1").isEmpty()).toBe(true);
    expect((manager as any).states.get("g1").currentTrack).toBeNull();
    expect(embedWrites).toEqual([]);
    expect((manager as any).searchControllers.has("g1")).toBe(false);
    expect(errors).toEqual([]);
  });

  test("skip cancels old lookup and advances the existing queue once", async () => {
    const stale = manager.play("g1", "stale", user, guildChannel("g1") as any, voiceChannel("g1") as any);
    await Promise.resolve();
    const queue = manager.getQueue("g1");
    queue.add(makeTrack("current"));
    queue.add(makeTrack("next"));
    manager.getState("g1").currentTrack = makeTrack("current");
    const selected: string[] = [];
    const getNext = queue.getNext.bind(queue);
    queue.getNext = () => {
      const track = getNext();
      if (track) selected.push(track.id);
      return track;
    };
    await manager.skip("g1");
    searches[0]!.resolve(makeTrack("late"));
    await stale;
    const player = (manager as any).players.get("g1");
    expect(searches[0]!.signal?.aborted).toBe(true);
    expect(player.tracks.map((track: any) => track.id)).toEqual(selected);
    expect(selected).toHaveLength(1);
    expect(queue.getLength()).toBe(2);
    expect(joined).toEqual([]);
  });

  test("guild and global cleanup abort and release requests; later requests remain usable", async () => {
    const stale = manager.play("g1", "stale", user, guildChannel("g1") as any, voiceChannel("g1") as any);
    await Promise.resolve();
    await manager.cleanupGuild("g1");
    searches[0]!.resolve(makeTrack("late"));
    await stale;
    expect((manager as any).searchControllers.has("g1")).toBe(false);
    const fresh = manager.play("g2", "fresh", user, guildChannel("g2") as any, voiceChannel("g2") as any);
    await Promise.resolve();
    searches[1]!.resolve(makeTrack("fresh"));
    expect((await fresh)?.id).toBe("fresh");
    expect(joined).toEqual(["g2"]);
    expect((manager as any).players.get("g2").tracks.map((track: any) => track.id)).toEqual(["fresh"]);

    const another = manager.play("g3", "pending", user, guildChannel("g3") as any, voiceChannel("g3") as any);
    await Promise.resolve();
    await manager.cleanupAll();
    expect(searches[2]!.signal?.aborted).toBe(true);
    searches[2]!.resolve(makeTrack("too-late"));
    await another;
    expect((manager as any).searchControllers.size).toBe(0);
    expect((manager as any).players.size).toBe(0);
  });
  test("a delayed stop cannot delete or clear a replacement embed", async () => {
    let releaseFetch!: (channel: any) => void;
    manager.initialize({
      channels: {
        fetch: () => new Promise((resolve) => { releaseFetch = resolve; }),
      },
    } as any);
    const state = manager.getState("g1");
    state.embedChannelId = "text-g1";
    state.embedMessageId = "old-embed";
    const stopping = manager.stop("g1");
    await Promise.resolve();
    expect(state.embedMessageId).toBeNull();
    state.embedMessageId = "fresh-embed";
    state.embedChannelId = "text-g1";
    const oldChannel = { isTextBased: () => true };
    releaseFetch(oldChannel);
    await stopping;
    expect(embedDeletes).toEqual([[oldChannel, "old-embed"]]);
    expect(state.embedMessageId).toBe("fresh-embed");
    expect(state.embedChannelId).toBe("text-g1");
  });

  test("skip during the first embed write keeps the natural end callback for the replacement", async () => {
    let releaseEmbed!: (message: any) => void;
    embedWriteGate = {
      promise: new Promise((resolve) => { releaseEmbed = resolve; }),
      resolve: (message) => releaseEmbed(message),
    };
    const initial = manager.play("g1", "initial", user, guildChannel("g1") as any, voiceChannel("g1") as any);
    await Promise.resolve();
    searches[0]!.resolve(makeTrack("initial"));
    for (let i = 0; i < 6; i++) await Promise.resolve();
    const queue = manager.getQueue("g1");
    queue.add(makeTrack("queued-a"));
    queue.add(makeTrack("queued-b"));
    await manager.skip("g1");
    const player = (manager as any).players.get("g1");
    const afterSkip = player.tracks.length;
    player.callback();
    for (let i = 0; i < 6; i++) await Promise.resolve();
    expect(player.tracks).toHaveLength(afterSkip + 1);
    releaseEmbed({ id: "embed" });
    await initial;
  });


  test("ordinary results preserve queueing and playback; ordinary errors are logged", async () => {
    const first = manager.play("g1", "one", user, guildChannel("g1") as any, voiceChannel("g1") as any);
    await Promise.resolve();
    searches[0]!.resolve(makeTrack("one"));
    expect((await first)?.id).toBe("one");
    const second = manager.play("g1", "two", user, guildChannel("g1") as any);
    await Promise.resolve();
    searches[1]!.resolve(makeTrack("two"));
    expect((await second)?.id).toBe("two");
    expect(manager.getQueue("g1").getLength()).toBe(2);
    expect((manager as any).players.get("g1").tracks.map((track: any) => track.id)).toEqual(["one"]);

    const failed = manager.play("g2", "broken", user, guildChannel("g2") as any);
    await Promise.resolve();
    searches[2]!.reject(new Error("ordinary lookup failure"));
    expect(await failed).toBeNull();
    expect(errors.some((args) => String(args[0]).includes("Play error"))).toBe(true);
  });
});
