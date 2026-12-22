import { randomUUID } from "node:crypto";
import { readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";

/**
 * The model each codex-direct account would have picked from its own catalog the last time that catalog was
 * read: the first id of its last successful, non-empty model list, keyed by account id.
 *
 * Only model ids live here, so it is not a secret and stays out of `auth.json` and the `secrets/` tree. It is a
 * cache: a missing, unreadable or malformed file means "nothing cached", and a failed write is dropped.
 */
const FILE = "model-cache.json";

function cachePath(nemaHome: string): string {
  return path.join(nemaHome, FILE);
}

function readAll(nemaHome: string): Record<string, string> {
  try {
    const parsed: unknown = JSON.parse(readFileSync(cachePath(nemaHome), "utf8"));
    const accounts = (parsed as { version?: unknown; accounts?: unknown } | null)?.accounts;
    if ((parsed as { version?: unknown }).version !== 1 || !accounts || typeof accounts !== "object" || Array.isArray(accounts)) return {};
    return Object.fromEntries(Object.entries(accounts).filter((e): e is [string, string] => typeof e[1] === "string" && e[1] !== ""));
  } catch {
    return {};
  }
}

/** The first model of this account's last good list, if there ever was one. */
export function cachedModel(nemaHome: string, accountId: string): string | undefined {
  const accounts = readAll(nemaHome);
  return Object.hasOwn(accounts, accountId) ? accounts[accountId] : undefined;
}

/** Records the first model of a successful, non-empty list. Written to a temp file and renamed into place. */
export function rememberModel(nemaHome: string, accountId: string, model: string): void {
  const accounts = readAll(nemaHome);
  if (accounts[accountId] === model) return;
  const target = cachePath(nemaHome);
  const temp = `${target}.${process.pid}.${randomUUID()}.tmp`;
  try {
    writeFileSync(temp, JSON.stringify({ version: 1, accounts: { ...accounts, [accountId]: model } }) + "\n", { mode: 0o600 });
    renameSync(temp, target);
  } catch {
    // A cache that cannot be written only means the next unavailable list has less to fall back on.
    rmSync(temp, { force: true });
  }
}
