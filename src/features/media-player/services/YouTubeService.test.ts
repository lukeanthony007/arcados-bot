import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { YouTubeService } from "./YouTubeService.js";

const service = YouTubeService.getInstance();
let fakeDir: string;
let logFile: string;
let originalPath: string | undefined;
let originalMode: string | undefined;
let originalLog: string | undefined;

beforeAll(() => {
  fakeDir = mkdtempSync(join(tmpdir(), "youtube-service-test-"));
  logFile = join(fakeDir, "calls.log");
  const fakeYtDlp = join(fakeDir, "yt-dlp");
  writeFileSync(
    fakeYtDlp,
    `#!/usr/bin/env bun\nimport { appendFileSync } from "node:fs";\nappendFileSync(process.env.FAKE_YTDLP_LOG!, "call\\n");\nconst args = process.argv.slice(2);\nif (process.env.FAKE_YTDLP_MODE === "hang") { setInterval(() => {}, 1000); }\nelse if (process.env.FAKE_YTDLP_MODE === "fail") { console.error("fake failure"); process.exit(1); }\nelse if (args.includes("-g")) console.log("https://media.invalid/audio");\nelse console.log(JSON.stringify({ id: "abc123", title: "Test video", duration: 83, channel: "Test channel" }));\n`,
  );
  chmodSync(fakeYtDlp, 0o755);
  originalPath = process.env.PATH;
  originalMode = process.env.FAKE_YTDLP_MODE;
  originalLog = process.env.FAKE_YTDLP_LOG;
  process.env.PATH = `${fakeDir}:${originalPath ?? ""}`;
  process.env.FAKE_YTDLP_LOG = logFile;
});

afterAll(() => {
  if (originalPath === undefined) delete process.env.PATH;
  else process.env.PATH = originalPath;
  if (originalMode === undefined) delete process.env.FAKE_YTDLP_MODE;
  else process.env.FAKE_YTDLP_MODE = originalMode;
  if (originalLog === undefined) delete process.env.FAKE_YTDLP_LOG;
  else process.env.FAKE_YTDLP_LOG = originalLog;
  rmSync(fakeDir, { recursive: true, force: true });
});

function useMode(mode: string): void {
  process.env.FAKE_YTDLP_MODE = mode;
  writeFileSync(logFile, "");
}

function callCount(): number {
  return readFileSync(logFile, "utf8").split("\n").filter(Boolean).length;
}

// These integration checks wait on an actual spawned fake process; a fake clock
// cannot signal when the OS has created the child or appended its log record.
async function waitForCallCount(expected: number): Promise<void> {
	const deadline = Date.now() + 2000;
	while (callCount() < expected && Date.now() < deadline) {
		await new Promise((resolve) => setTimeout(resolve, 10));
	}
	expect(callCount()).toBe(expected);
}

async function expectAbort(promise: Promise<unknown>): Promise<void> {
  await expect(promise).rejects.toMatchObject({ name: "AbortError" });
}

describe("YouTubeService cancellation", () => {
  test("preserves normal search, audio URL, and video-info results", async () => {
    useMode("success");
    const search = await service.search("test query");
    expect(search?.id).toBe("abc123");
    expect(search?.title).toBe("Test video");
    expect(await service.getAudioUrl("abc123")).toBe("https://media.invalid/audio");
    const info = await service.getVideoInfo("abc123");
    expect(info?.id).toBe("abc123");
    expect(info?.durationFormatted).toBe("1:23");
  });

  test("lookups and retries work without Promise.withResolvers", async () => {
    const descriptor = Object.getOwnPropertyDescriptor(Promise, "withResolvers");
    Object.defineProperty(Promise, "withResolvers", {
      value: undefined,
      configurable: true,
    });
    try {
      useMode("success");
      expect((await service.search("test"))?.id).toBe("abc123");
      expect(await service.getAudioUrl("abc123")).toBe("https://media.invalid/audio");
      expect((await service.getVideoInfo("abc123"))?.id).toBe("abc123");

      for (const signal of [undefined, new AbortController().signal]) {
        useMode("fail");
        await expect(service.getAudioUrl("abc123", { signal })).rejects.toThrow(
          "Failed to get audio URL for video abc123",
        );
        expect(callCount()).toBe(3);
      }
    } finally {
      if (descriptor) Object.defineProperty(Promise, "withResolvers", descriptor);
      else Reflect.deleteProperty(Promise, "withResolvers");
    }
  }, 10000);

  test("immediate abort during spawn failure does not crash the process", async () => {
    const serviceUrl = new URL("./YouTubeService.ts", import.meta.url).href;
    const child = Bun.spawn([Bun.which("bun")!, "-e", `
      const { YouTubeService } = await import(${JSON.stringify(serviceUrl)});
      const service = YouTubeService.getInstance();
      for (const method of ["search", "getAudioUrl", "getVideoInfo"]) {
        const controller = new AbortController();
        const lookup = service[method]("fixture-id", { signal: controller.signal });
        const result = lookup.then(
          () => { throw new Error("Lookup should reject"); },
          error => { if (error.name !== "AbortError") throw error; },
        );
        controller.abort();
        await result;
        await Bun.sleep(25);
      }
      if (await service.getVideoInfo("fixture-id") !== null) {
        throw new Error("Ordinary spawn failure should return null");
      }
      console.log("spawn-failure checks passed");
    `], {
      env: { ...process.env, PATH: join(fakeDir, "missing-bin") },
      stdout: "pipe",
      stderr: "pipe",
    });
    const [stdout, stderr, exitCode] = await Promise.all([
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
      child.exited,
    ]);
    expect({ exitCode, uncaught: stderr.includes("Unhandled") }).toEqual({
      exitCode: 0,
      uncaught: false,
    });
    expect(stdout).toContain("spawn-failure checks passed");
  });

  test("aborted signals reject before starting any subprocess", async () => {
    useMode("success");
    const controller = new AbortController();
    controller.abort();
    await expectAbort(service.search("test", { signal: controller.signal }));
    await expectAbort(service.getAudioUrl("abc123", { signal: controller.signal }));
    await expectAbort(service.getVideoInfo("abc123", { signal: controller.signal }));
    expect(callCount()).toBe(0);
  });

  test("cancelling a running child stops each lookup without further work", async () => {
    for (const lookupWithSignal of [
      (signal: AbortSignal) => service.search("test", { signal }),
      (signal: AbortSignal) => service.getAudioUrl("abc123", { signal }),
      (signal: AbortSignal) => service.getVideoInfo("abc123", { signal }),
    ]) {
      useMode("hang");
      const controller = new AbortController();
      const lookup = lookupWithSignal(controller.signal);
      await waitForCallCount(1);
      controller.abort();
      await expectAbort(lookup);
      expect(callCount()).toBe(1);
    }
  });

  test("cancelling during retry backoff prevents another attempt", async () => {
    useMode("fail");
    const controller = new AbortController();
    const lookup = service.getAudioUrl("abc123", { signal: controller.signal });
    await waitForCallCount(1);
    await new Promise((resolve) => setTimeout(resolve, 50));
    controller.abort();
    await expectAbort(lookup);
    expect(callCount()).toBe(1);
  });

  test("ordinary search failure returns null after the existing retries", async () => {
    useMode("fail");
    expect(await service.search("test")).toBeNull();
    expect(callCount()).toBe(3);
  });

  test("ordinary audio failure keeps the wrapped error and retry count", async () => {
    useMode("fail");
    await expect(service.getAudioUrl("abc123")).rejects.toThrow(
      "Failed to get audio URL for video abc123",
    );
    expect(callCount()).toBe(3);
  });

  test("ordinary video-info failure returns null", async () => {
    useMode("fail");
    expect(await service.getVideoInfo("abc123")).toBeNull();
    expect(callCount()).toBe(1);
  });
});
