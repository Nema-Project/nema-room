// A cancel that lands while the default self-check is creating its temporary home must not start
// the launcher (#367). execFile and mkdtemp are wrapped in pass-through spies so the test can tell
// whether a command started at all and which home was created. rm is wrapped the same way, to stand in
// for the errors Windows gives while a killed command still uses the directory (#378).
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { beforeEach, describe, expect, test, vi } from "vitest";

vi.mock("node:child_process", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:child_process")>();
  return { ...actual, execFile: vi.fn(actual.execFile) };
});

vi.mock("node:fs/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs/promises")>();
  return { ...actual, mkdtemp: vi.fn(actual.mkdtemp), rm: vi.fn(actual.rm) };
});

const { execFile } = await import("node:child_process");
const { mkdtemp, rm } = await import("node:fs/promises");
const { defaultSelfCheck } = await import("../../src/components/install.js");
const { removeCheckDir } = await import("../../src/components/graphContract.js");

beforeEach(() => {
  vi.mocked(execFile).mockClear();
  vi.mocked(mkdtemp).mockClear();
  vi.mocked(rm).mockClear();
});

describe("defaultSelfCheck cancel during setup", () => {
  test("a cancel while the temporary home is being created does not start the launcher", async () => {
    const controller = new AbortController();
    // The entry check passes; mkdtemp cannot resolve before this synchronous abort.
    const checking = defaultSelfCheck("/nonexistent/nema-graphify-launcher", controller.signal);
    controller.abort();
    await expect(checking).rejects.toMatchObject({ name: "AbortError" });
    expect(execFile).not.toHaveBeenCalled();
    // The home was created and is removed again.
    expect(mkdtemp).toHaveBeenCalledTimes(1);
    const home = await vi.mocked(mkdtemp).mock.results[0]!.value;
    expect(existsSync(home)).toBe(false);
  });
});

describe("removeCheckDir", () => {
  const failing = (code: string) => () => Promise.reject(Object.assign(new Error(code), { code }));

  test("retries while the directory is in use, then removes it", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "nema-check-dir-"));
    vi.mocked(rm).mockImplementationOnce(failing("EBUSY")).mockImplementationOnce(failing("EPERM"));
    await removeCheckDir(dir);
    expect(rm).toHaveBeenCalledTimes(3);
    expect(existsSync(dir)).toBe(false);
  });

  test("stops retrying once the directory belongs to someone else", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "nema-check-dir-"));
    try {
      let owned = true;
      vi.mocked(rm).mockImplementationOnce(() => {
        owned = false; // Another installer takes over between two attempts.
        return failing("EBUSY")();
      });
      await removeCheckDir(dir, undefined, () => owned);
      expect(rm).toHaveBeenCalledTimes(1);
      expect(existsSync(dir)).toBe(true);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("gives up at its limit, and at once on any other error, and only logs it", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "nema-check-dir-"));
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      vi.mocked(rm).mockImplementationOnce(failing("EACCES"));
      await removeCheckDir(dir);
      expect(rm).toHaveBeenCalledTimes(1);
      vi.mocked(rm).mockImplementationOnce(failing("EBUSY"));
      await removeCheckDir(dir, 0);
      expect(rm).toHaveBeenCalledTimes(2);
      expect(logged.mock.calls.map(([, error]) => (error as NodeJS.ErrnoException).code)).toEqual(["EACCES", "EBUSY"]);
      // The self-check still reports its own error when its directory cannot be removed.
      vi.mocked(rm).mockImplementationOnce(failing("EACCES"));
      await expect(defaultSelfCheck("/nonexistent/nema-graphify-launcher")).rejects.toMatchObject({ reason: "self-check" });
      expect(logged).toHaveBeenCalledTimes(3);
      rmSync(await vi.mocked(mkdtemp).mock.results[0]!.value, { recursive: true, force: true });
    } finally {
      logged.mockRestore();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
