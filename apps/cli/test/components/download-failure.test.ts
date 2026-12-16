// Regression tests for the write side of a download: a write failure that surfaces after the
// response ends must reject and remove the partial file, never return a success; and a cancel
// that lands before the file stream has opened `dest` must not leave the file behind once the
// open completes (#367). The write side is faked through a node:fs mock (vi.hoisted state),
// because neither a real filesystem failure nor a slow open can be produced deterministically.
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

const state = vi.hoisted(() => ({
  failFlush: false,
  /** When set, the stream's open waits for this promise, then reports through `opened`. */
  holdOpen: null as Promise<void> | null,
  opened: null as Promise<void> | null,
}));

vi.mock("node:fs", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs")>();
  const realCreateWriteStream = actual.createWriteStream;
  return {
    ...actual,
    createWriteStream: (...args: Parameters<typeof realCreateWriteStream>) => {
      const hold = state.holdOpen;
      if (hold) {
        const [file, options] = args;
        let markOpened!: () => void;
        state.opened = new Promise<void>((resolve) => (markOpened = resolve));
        // A custom fs for this stream whose open only starts once the test releases it, so a
        // cancel lands while the open is still pending.
        const fs = {
          open: (...openArgs: unknown[]) => {
            const callback = openArgs.pop() as (error: Error | null, fd?: number) => void;
            void hold.then(() =>
              (actual.open as (...a: unknown[]) => void)(...openArgs, (error: Error | null, fd?: number) => {
                callback(error, fd);
                markOpened();
              }),
            );
          },
          write: actual.write,
          writev: actual.writev,
          close: actual.close,
        };
        return realCreateWriteStream(file, { ...(typeof options === "object" ? options : {}), fs } as Parameters<typeof realCreateWriteStream>[1]);
      }
      const stream = realCreateWriteStream(...args);
      if (state.failFlush) {
        const originalEnd = stream.end.bind(stream) as (...args: unknown[]) => unknown;
        // All parameters optional and returning the stream: the override must satisfy
        // every `end` overload.
        stream.end = ((...endArgs: unknown[]) => {
          originalEnd(...endArgs);
          // Fail the flush after the response has ended: the next microtask runs before
          // the stream finishes, so finished() observes the error, not a success.
          queueMicrotask(() =>
            stream.emit("error", Object.assign(new Error("No space left on device"), { code: "ENOSPC" })),
          );
          return stream;
        }) as typeof stream.end;
      }
      return stream;
    },
  };
});

import { downloadOnce, downloadWithRetry } from "../../src/components/download.js";

let root: string;
const servers: Server[] = [];

beforeEach(() => {
  root = mkdtempSync(path.join(tmpdir(), "nema-download-failure-"));
  state.failFlush = false;
  state.holdOpen = null;
  state.opened = null;
});

afterEach(async () => {
  for (const server of servers.splice(0)) {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
  rmSync(root, { recursive: true, force: true });
});

async function listen(server: Server): Promise<string> {
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

describe("late write failures", () => {
  test("a write failure after the response ends rejects the download and removes the partial file", async () => {
    const body = Buffer.from("graphify bytes");
    const base = await listen(createServer((_req, res) => res.end(body)));
    state.failFlush = true;
    const dest = path.join(root, "graphify.tar.gz");
    await expect(downloadOnce(`${base}/graphify.tar.gz`, dest, { env: {} })).rejects.toMatchObject({ code: "ENOSPC" });
    expect(() => readFileSync(dest)).toThrow(/ENOENT/);
  });

  test("the same download succeeds when the flush does not fail", async () => {
    const body = Buffer.from("graphify bytes");
    const base = await listen(createServer((_req, res) => res.end(body)));
    const dest = path.join(root, "graphify.tar.gz");
    const result = await downloadOnce(`${base}/graphify.tar.gz`, dest, { env: {} });
    expect(result.size).toBe(body.length);
    expect(readFileSync(dest)).toEqual(body);
  });
});

describe("cancel before the file is open", () => {
  test("a cancel before the write stream opens leaves no file behind after the open completes", async () => {
    const base = await listen(createServer((_req, res) => {
      res.writeHead(200);
      res.write("first bytes");
    }));
    let release!: () => void;
    state.holdOpen = new Promise<void>((resolve) => (release = resolve));
    const dest = path.join(root, "graphify.tar.gz");
    const controller = new AbortController();
    const pending = downloadWithRetry(`${base}/graphify.tar.gz`, dest, {
      env: {},
      signal: controller.signal,
      sleep: async () => {
        throw new Error("must not retry");
      },
      onBytes: () => {
        // Cancel while the open is held, then let the open complete shortly after.
        controller.abort();
        setTimeout(release, 20);
      },
    });
    const error = await pending.catch((e: unknown) => e);
    expect((error as Error).name).toBe("AbortError");
    // The open was requested and has completed; the file it created must be gone.
    expect(state.opened).not.toBeNull();
    await state.opened;
    await new Promise((resolve) => setImmediate(resolve));
    expect(() => readFileSync(dest)).toThrow(/ENOENT/);
  });
});
