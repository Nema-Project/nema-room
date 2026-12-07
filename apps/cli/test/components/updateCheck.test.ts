// The update check (#280 §3): 24-hour cache, lazy refresh, silent failures, configured source binding
// and the four update states. The PyPI response is always a fake; nothing here touches the network.
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import {
  checkForUpdate,
  createUpdateService,
  DEFAULT_PYPI_BASE,
  isUpdateCheckStale,
  pypiProjectUrl,
  readUpdateCheck,
  sameMetadataSource,
  updateCachePath,
  updateInfo,
  writeUpdateCheck,
  UPDATE_TTL_MS,
  type FetchJson,
  type UpdateCheckRecord,
} from "../../src/components/updateCheck.js";

let root: string;

beforeEach(() => {
  root = mkdtempSync(path.join(tmpdir(), "nema-update-check-"));
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

const record = (overrides: Partial<UpdateCheckRecord> = {}): UpdateCheckRecord => ({
  latestVersion: "0.9.118",
  checkedAt: "2026-12-04T00:00:00.000Z",
  source: pypiProjectUrl(null),
  ...overrides,
});

describe("the check's source and cache", () => {
  test("derives the project URL from the configured base, defaulting to pypi.org", () => {
    expect(pypiProjectUrl(null)).toBe("https://pypi.org/pypi/graphifyy/json");
    expect(pypiProjectUrl("https://mirror.example/")).toBe("https://mirror.example/pypi/graphifyy/json");
    expect(DEFAULT_PYPI_BASE).toBe("https://pypi.org");
  });

  test("round-trips the cache and treats a malformed file as absent", async () => {
    expect(readUpdateCheck(root)).toBeNull();
    await writeUpdateCheck(root, record());
    expect(readUpdateCheck(root)).toEqual(record());
    writeFileSync(updateCachePath(root), "{");
    expect(readUpdateCheck(root)).toBeNull();
    writeFileSync(updateCachePath(root), JSON.stringify({ latestVersion: "1.0.0", checkedAt: "nope", source: "https://x" }));
    expect(readUpdateCheck(root)).toBeNull();
  });

  test("is stale after the TTL, or when the cached source is not the configured one", () => {
    const at = Date.parse(record().checkedAt);
    expect(isUpdateCheckStale(null, at)).toBe(true);
    expect(isUpdateCheckStale(record(), at + UPDATE_TTL_MS - 1)).toBe(false);
    expect(isUpdateCheckStale(record(), at + UPDATE_TTL_MS)).toBe(true);
  });

  test("source identity is the whole configured URL, not just the origin", () => {
    expect(sameMetadataSource("https://mirror.example/team-a/pypi/graphifyy/json", "https://mirror.example/team-a/pypi/graphifyy/json")).toBe(true);
    expect(sameMetadataSource("https://mirror.example/team-a/pypi/graphifyy/json", "https://mirror.example/team-b/pypi/graphifyy/json")).toBe(false);
    expect(sameMetadataSource("https://mirror.example/pypi/graphifyy/json", "https://other.example/pypi/graphifyy/json")).toBe(false);
    expect(sameMetadataSource("http://mirror.example/pypi/graphifyy/json", "http://mirror.example/pypi/graphifyy/json")).toBe(false);
  });

  test("records the exact source and version, and rejects a malformed answer", async () => {
    const fetchJson: FetchJson = async () => ({ info: { version: "0.9.118" } });
    const found = await checkForUpdate({ pypiBase: "https://mirror.example", fetchJson, now: () => new Date("2026-12-04T00:00:00.000Z") });
    expect(found).toEqual({ latestVersion: "0.9.118", checkedAt: "2026-12-04T00:00:00.000Z", source: "https://mirror.example/pypi/graphifyy/json" });
    await expect(checkForUpdate({ pypiBase: null, fetchJson: async () => ({}) })).rejects.toThrow(/no graphifyy version/);
    await expect(checkForUpdate({ pypiBase: null, fetchJson: async () => ({ info: { version: "not-a-version" } }) })).rejects.toThrow(/unparseable/);
  });
});

describe("the update block", () => {
  const base = { bundledVersion: "0.9.95", installedVersion: "0.9.95", upgraded: false, offline: false, checking: false };

  test("disabled when offline, unknown without a successful check", () => {
    expect(updateInfo({ ...base, offline: true, record: record() })).toMatchObject({ state: "disabled", latestVersion: "0.9.118" });
    expect(updateInfo({ ...base, record: null })).toMatchObject({ state: "unknown", latestVersion: null, checkedAt: null });
  });

  test("up-to-date when the check is not newer, available when it is", () => {
    expect(updateInfo({ ...base, installedVersion: "0.9.118", record: record() }).state).toBe("up-to-date");
    expect(updateInfo({ ...base, record: record() })).toMatchObject({ state: "available", latestVersion: "0.9.118", installedVersion: "0.9.95" });
  });

  test("does not offer a pre-release of the same release over a stable install", () => {
    const info = updateInfo({ ...base, record: record({ latestVersion: "0.9.95rc1" }) });
    expect(info.state).toBe("up-to-date");
    // The check's answer is still reported: the guard only suppresses the offer.
    expect(info.latestVersion).toBe("0.9.95rc1");
  });

  test("reports the active version and the bundled pin for the upgraded label", () => {
    expect(updateInfo({ ...base, installedVersion: "0.9.118", upgraded: true, record: record({ latestVersion: "0.9.120" }) })).toMatchObject({
      state: "available",
      installedVersion: "0.9.118",
      bundledVersion: "0.9.95",
      upgraded: true,
    });
  });
});

describe("the daemon's check service", () => {
  const service = (o: {
    fetchJson?: FetchJson;
    now?: () => number;
    offline?: () => boolean;
    pypiBase?: () => string | null;
    root?: string;
  } = {}) =>
    createUpdateService({
      root: o.root ?? root,
      pypiBase: o.pypiBase ?? (() => null),
      offline: o.offline ?? (() => false),
      fetchJson: o.fetchJson,
      now: o.now,
    });

  test("serves the on-disk cache inside the TTL without contacting PyPI", async () => {
    const fetchJson = vi.fn<FetchJson>();
    await writeUpdateCheck(root, record({ checkedAt: "2026-12-04T12:00:00.000Z" }));
    const checks = service({ fetchJson, now: () => Date.parse("2026-12-04T20:00:00.000Z") });
    expect(checks.current()).toEqual(record({ checkedAt: "2026-12-04T12:00:00.000Z" }));
    checks.refreshIfStale();
    await Promise.resolve();
    expect(fetchJson).not.toHaveBeenCalled();
  });

  test("refreshes lazily after the TTL and publishes the result to the next snapshot", async () => {
    await writeUpdateCheck(root, record({ checkedAt: "2026-12-01T00:00:00.000Z" }));
    const fetchJson = vi.fn<FetchJson>(async () => ({ info: { version: "0.9.120" } }));
    const checks = service({ fetchJson, now: () => Date.parse("2026-12-04T00:00:00.000Z") });
    checks.refreshIfStale();
    // The snapshot that triggered the refresh returns immediately; the result arrives later.
    expect(checks.checking()).toBe(true);
    await vi.waitFor(() => expect(checks.checking()).toBe(false));
    expect(fetchJson).toHaveBeenCalledTimes(1);
    expect(checks.current()).toMatchObject({ latestVersion: "0.9.120", source: "https://pypi.org/pypi/graphifyy/json" });
  });

  test("joins a running refresh instead of starting another", async () => {
    let release!: (value: unknown) => void;
    const fetchJson = vi.fn<FetchJson>(() => new Promise((resolve) => (release = resolve)));
    const checks = service({ fetchJson });
    checks.refreshIfStale();
    checks.refreshIfStale();
    await Promise.resolve();
    expect(fetchJson).toHaveBeenCalledTimes(1);
    release({ info: { version: "0.9.118" } });
    await vi.waitFor(() => expect(checks.checking()).toBe(false));
  });

  test("a failure is silent, records nothing and backs off for one TTL; check-now bypasses it", async () => {
    const fetchJson = vi.fn<FetchJson>(async () => {
      throw new Error("offline");
    });
    const checks = service({ fetchJson, now: () => 1_000 });
    checks.refreshIfStale();
    await vi.waitFor(() => expect(checks.checking()).toBe(false));
    expect(checks.current()).toBeNull();
    fetchJson.mockClear();
    checks.refreshIfStale();
    await Promise.resolve();
    expect(fetchJson).not.toHaveBeenCalled();
    await checks.checkNow();
    expect(fetchJson).toHaveBeenCalledTimes(1);
  });

  test("offline disables both the lazy refresh and check-now", async () => {
    const fetchJson = vi.fn<FetchJson>();
    const checks = service({ fetchJson, offline: () => true });
    checks.refreshIfStale();
    expect(await checks.checkNow()).toBeNull();
    await Promise.resolve();
    expect(fetchJson).not.toHaveBeenCalled();
  });

  test("a changed pypiBase makes the cached answer stale and re-checks the new source", async () => {
    await writeUpdateCheck(root, record({ source: "https://old.example/pypi/graphifyy/json" }));
    const fetchJson = vi.fn<FetchJson>(async () => ({ info: { version: "0.9.118" } }));
    const checks = service({ fetchJson, pypiBase: () => "https://new.example" });
    checks.refreshIfStale();
    await vi.waitFor(() => expect(checks.checking()).toBe(false));
    expect(fetchJson).toHaveBeenCalledWith("https://new.example/pypi/graphifyy/json", expect.anything());
    expect(checks.current()?.source).toBe("https://new.example/pypi/graphifyy/json");
  });

  test("a pypiBase that changes only its path on the same origin is a different source", async () => {
    await writeUpdateCheck(root, record({ source: "https://mirror.example/team-a/pypi/graphifyy/json" }));
    const fetchJson = vi.fn<FetchJson>(async () => ({ info: { version: "0.9.118" } }));
    // One hour after the cached check: inside the TTL, so only the source change can trigger this.
    const checks = service({ fetchJson, pypiBase: () => "https://mirror.example/team-b", now: () => Date.parse("2026-12-04T01:00:00.000Z") });
    checks.refreshIfStale();
    await vi.waitFor(() => expect(checks.checking()).toBe(false));
    expect(fetchJson).toHaveBeenCalledWith("https://mirror.example/team-b/pypi/graphifyy/json", expect.anything());
    expect(checks.current()?.source).toBe("https://mirror.example/team-b/pypi/graphifyy/json");
  });
});
