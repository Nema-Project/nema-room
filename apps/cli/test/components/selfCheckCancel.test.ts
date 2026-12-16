// A cancel that lands while the default self-check is creating its temporary home must not start
// the launcher (#367). execFile and mkdtemp are wrapped in pass-through spies so the test can tell
// whether a command started at all and which home was created, on a simulated Windows and on POSIX.
import { existsSync } from "node:fs";
import { beforeEach, describe, expect, test, vi } from "vitest";

vi.mock("node:child_process", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:child_process")>();
  return { ...actual, execFile: vi.fn(actual.execFile) };
});

vi.mock("node:fs/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs/promises")>();
  return { ...actual, mkdtemp: vi.fn(actual.mkdtemp) };
});

const { execFile } = await import("node:child_process");
const { mkdtemp } = await import("node:fs/promises");
const { defaultSelfCheck } = await import("../../src/components/install.js");

beforeEach(() => {
  vi.mocked(execFile).mockClear();
  vi.mocked(mkdtemp).mockClear();
});

describe("defaultSelfCheck cancel during setup", () => {
  test.each(["win32", "linux"] as const)("a cancel while the temporary home is being created does not start the launcher (%s)", async (platform) => {
    const controller = new AbortController();
    // The entry check passes; mkdtemp cannot resolve before this synchronous abort.
    const checking = defaultSelfCheck("/nonexistent/nema-graphify-launcher", controller.signal, platform);
    controller.abort();
    await expect(checking).rejects.toMatchObject({ name: "AbortError" });
    expect(execFile).not.toHaveBeenCalled();
    // The home was created and is removed again.
    expect(mkdtemp).toHaveBeenCalledTimes(1);
    const home = await vi.mocked(mkdtemp).mock.results[0]!.value;
    expect(existsSync(home)).toBe(false);
  });
});
