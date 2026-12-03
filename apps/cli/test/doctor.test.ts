import { protectPrivatePath } from "../src/secrets/permissions.js";
import { makePublic, writePrivateFile } from "./nativePermissions.js";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { homedir, tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { AuthStore, type StoredAuth } from "../src/direct/authStore.js";
import { defaultTokenFile, runDoctor as realRunDoctor, type DoctorOpts } from "../src/doctor.js";
import type { GraphifyOpts } from "../src/repos/graphify.js";
import { lockHash } from "../src/components/lock.js";
import { fakeComponent, writeLock } from "./components/fixtures.js";

/** What the doctor says about a private file: the mode on POSIX, the DACL on Windows. */
const privateWording = process.platform === "win32" ? "ACL" : "0600";

let root: string;
let server: Server | undefined;
/** Every check gets a fake graphify, so no test runs the real one. */
let fake: GraphifyOpts;
/** Every check gets a temp agent home, so no test reads the real ~/.claude or ~/.codex. */
/** Every check gets a missing github-mcp-server by default, so no test runs a real one. */
const runDoctor = (opts: DoctorOpts) =>
  realRunDoctor({ graphify: fake, agentHome: join(root, "agent-home"), githubMcpServerBin: join(root, "missing-github-mcp-server"), ...opts });
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "nema-doctor-test-"));
  fake = { bin: join(root, "missing-graphify") };
});
afterEach(async () => {
  rmSync(root, { recursive: true, force: true });
  await new Promise<void>((r) => (server ? server.close(() => r()) : r()));
  server = undefined;
});

const byName = (rs: { name: string; ok: boolean; detail: string }[], part: string) => {
  const r = rs.find((x) => x.name.toLowerCase().includes(part));
  if (!r) throw new Error(`no check named ~${part}`);
  return r;
};

describe("runDoctor", () => {
  test("missing codex binary does not fail; a missing Codex login file does when authMode is compat", async () => {
    const empty = join(root, "empty");
    mkdirSync(empty);
    const rs = await runDoctor({
      codexBin: join(root, "no-such-codex"),
      userCodexHome: empty,
      hubUrl: "http://127.0.0.1:1",
      tokenFile: join(root, "daemon-token"),
      nemaHome: join(root, "nema"),
      adapter: "codex-direct",
      authMode: "compat",
    });
    expect(byName(rs, "codex available").ok).toBe(true);
    expect(byName(rs, "codex login").ok).toBe(false);
    expect(byName(rs, "hub").ok).toBe(false);
    expect(byName(rs, "daemon token").ok).toBe(false);
  });

  test("everything present passes", async () => {
    const codex = join(root, "codex");
    writeFileSync(codex, '#!/usr/bin/env node\nconsole.log("codex-cli 9.9.9");\n');
    chmodSync(codex, 0o755);
    const home = join(root, "home");
    mkdirSync(home);
    writeFileSync(join(home, "auth.json"), "{}");
    new AuthStore(join(root, "nema"), async () => ({ access_token: "x" })).save({
      version: 1, mode: "siwc", clientId: "c", tokens: { access_token: "a.b.c", refresh_token: "rt" }, lastRefresh: "2026-10-22T00:00:00.000Z",
    });
    const tokenFile = join(root, "daemon-token");
    writeFileSync(tokenFile, "tok");
    server = createServer((req, res) => {
      res.setHeader("content-type", "application/json");
      res.end(req.url === "/api/daemon/status" ? '{"connected":false}' : "{}");
    });
    await new Promise<void>((r) => server!.listen(0, "127.0.0.1", r));
    const hubUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const rs = await runDoctor({ codexBin: codex, userCodexHome: home, hubUrl, tokenFile, nemaHome: join(root, "nema"), adapter: "codex-direct", authMode: "siwc" });
    expect(rs.every((r) => r.ok), JSON.stringify(rs)).toBe(true);
    expect(byName(rs, "codex available").detail).toContain("9.9.9");
    expect(byName(rs, "graphify").ok).toBe(true);
    // Every check row, including the informational ones (the two OpenCode rows are the newest).
    expect(byName(rs, "opencode available").detail).toContain("only needed for adapter=opencode");
    expect(byName(rs, "opencode sign-in").detail).toContain("only needed for adapter=opencode");
    expect(rs.length).toBe(18);
  });
});

describe("Direct login check", () => {
  const b64u = (x: string) => Buffer.from(x).toString("base64url");
  const jwt = (p: Record<string, unknown>) => `${b64u('{"alg":"none"}')}.${b64u(JSON.stringify(p))}.sig`;
  const EXP = Math.floor(Date.UTC(2030, 0, 2, 3, 4, 5) / 1000);
  const stored = (tokens: { access_token: string; refresh_token: string }): StoredAuth => ({
    version: 1,
    mode: "siwc",
    clientId: "oaiapp_x",
    tokens,
    lastRefresh: "2026-10-22T00:00:00.000Z",
  });
  const run = () =>
    runDoctor({ codexBin: join(root, "none"), userCodexHome: join(root, "none"), hubUrl: "http://127.0.0.1:1", tokenFile: join(root, "t"), nemaHome: join(root, "nema"), adapter: "codex-direct" });
  const save = (a: StoredAuth) => new AuthStore(join(root, "nema"), async () => ({ access_token: "x" })).save(a);

  test("logged in: ok with mode and expiry, never any token", async () => {
    save(stored({ access_token: jwt({ exp: EXP }), refresh_token: "SECRET-RT" }));
    const c = byName(await run(), "direct login");
    expect(c.ok).toBe(true);
    expect(c.detail).toContain("Logged in (siwc, ");
    expect(c.detail).toContain(new Date(EXP * 1000).toISOString());
    expect(JSON.stringify(c)).not.toContain("SECRET-RT");
  });

  test("invalidated login fails the direct check", async () => {
    save(stored({ access_token: "", refresh_token: "" }));
    expect(byName(await run(), "direct login")).toMatchObject({ ok: false, detail: "Expired; run nema auth login" });
  });

  test("an untrusted credential file reads as unusable, not as Not logged in", async () => {
    save(stored({ access_token: jwt({ exp: EXP }), refresh_token: "rt" }));
    makePublic(join(root, "nema", "auth.json"));
    expect(byName(await run(), "direct login")).toMatchObject({ ok: false, detail: "The credential file is unusable (permissions, symlink, or corrupt). Run `nema auth login` again" });
  });

  test("not logged in fails the direct check", async () => {
    expect(byName(await run(), "direct login")).toMatchObject({ ok: false, detail: "Not logged in" });
  });
});

describe("codex rows are informational unless compat needs the login file", () => {
  test("siwc + no codex binary + valid direct login -> everything passes", async () => {
    const opts = {
      codexBin: join(root, "no-such-codex"),
      userCodexHome: join(root, "no-codex-home"),
      hubUrl: "",
      tokenFile: join(root, "daemon-token"),
      nemaHome: join(root, "nema"),
      adapter: "codex-direct" as const,
    };
    writeFileSync(join(root, "daemon-token"), "tok");
    server = createServer((_req, res) => {
      res.setHeader("content-type", "application/json");
      res.end('{"connected":true}');
    });
    await new Promise<void>((r) => server!.listen(0, "127.0.0.1", r));
    const hubUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    new AuthStore(join(root, "nema"), async () => ({ access_token: "x" })).save({
      version: 1, mode: "siwc", clientId: "c", tokens: { access_token: "a.b.c", refresh_token: "rt" }, lastRefresh: "2026-10-22T00:00:00.000Z",
    });
    const rs = await runDoctor({ ...opts, hubUrl });
    expect(rs.every((r) => r.ok), JSON.stringify(rs)).toBe(true);
    expect(byName(rs, "codex available").detail).toContain("the CLI is not started");
    expect(byName(rs, "codex login").detail).toContain("only needed for authMode=compat");
  });
});

describe("compat login check", () => {
  const b64u = (x: string) => Buffer.from(x).toString("base64url");
  const jwt = (p: Record<string, unknown>) => `${b64u('{"alg":"none"}')}.${b64u(JSON.stringify(p))}.sig`;

  test("codex-direct + compat reads the Codex file and fails when it is missing", async () => {
    const codexHome = join(root, "codex");
    mkdirSync(codexHome);
    const exp = Math.floor(Date.now() / 1000) + 3600;
    const access = jwt({ exp, "https://api.openai.com/auth": { chatgpt_account_id: "acct-4242" } });
    writePrivateFile(join(codexHome, "auth.json"), JSON.stringify({ tokens: { access_token: access, refresh_token: "SECRET-RT" } }));
    const base = {
      codexBin: join(root, "no-such-codex"),
      userCodexHome: codexHome,
      hubUrl: "http://127.0.0.1:1",
      tokenFile: join(root, "t"),
      nemaHome: join(root, "nema"),
      adapter: "codex-direct" as const,
      authMode: "compat" as const,
    };
    const ok = byName(await runDoctor(base), "direct login");
    expect(ok.ok).toBe(true);
    expect(ok.detail).toContain("compat");
    expect(ok.detail).toContain("4242");
    expect(JSON.stringify(ok)).not.toContain("SECRET-RT");
    const missing = byName(await runDoctor({ ...base, userCodexHome: join(root, "empty-codex") }), "direct login");
    expect(missing.ok).toBe(false);
  });
});

describe("BYOK check", () => {
  const run = (authMode: "siwc" | "byok", model?: string) =>
    runDoctor({
      codexBin: join(root, "none"),
      userCodexHome: join(root, "none"),
      hubUrl: "http://127.0.0.1:1",
      tokenFile: join(root, "t"),
      nemaHome: join(root, "nema"),
      adapter: "codex-direct",
      authMode,
      model,
    });

  test("byok fails when the key and model are missing", async () => {
    expect(byName(await run("byok"), "byok").ok).toBe(false);
  });

  test("byok rejects a key file whose mode is not 0600 without revealing its contents", async () => {
    mkdirSync(join(root, "nema"));
    writeFileSync(join(root, "nema", "byok-key"), "sekret-key", { mode: 0o644 });
    makePublic(join(root, "nema", "byok-key"));

    const check = byName(await run("byok", "gpt-example"), "byok");

    expect(check.ok).toBe(false);
    expect(check.detail).toContain(privateWording);
    expect(check.detail).not.toContain("sekret-key");
  });

  test("byok passes with a 0600 key and configured model without revealing the key", async () => {
    mkdirSync(join(root, "nema"));
    writePrivateFile(join(root, "nema", "byok-key"), "sekret-key");
    protectPrivatePath(join(root, "nema", "byok-key"));

    const check = byName(await run("byok", "gpt-example"), "byok");

    expect(check.ok).toBe(true);
    expect(check.detail).not.toContain("sekret-key");
  });

  test("siwc does not require a BYOK key", async () => {
    const check = byName(await run("siwc"), "byok");
    expect(check.ok).toBe(true);
    expect(check.detail).toContain("only needed for authMode=byok");
  });
});

describe("Claude Code checks", () => {
  let savedPath: string | undefined;
  beforeEach(() => {
    savedPath = process.env.PATH;
  });
  afterEach(() => {
    if (savedPath === undefined) delete process.env.PATH;
    else process.env.PATH = savedPath;
  });

  const run = (adapter: "codex-direct" | "claude-code") =>
    runDoctor({
      codexBin: join(root, "none"),
      userCodexHome: join(root, "none"),
      hubUrl: "http://127.0.0.1:1",
      tokenFile: join(root, "t"),
      nemaHome: join(root, "nema"),
      adapter,
    });

  test("claude-code fails when PATH has no claude binary and the token file is missing", async () => {
    process.env.PATH = root;
    const rs = await run("claude-code");
    expect(byName(rs, "claude available")).toMatchObject({ ok: false });
    expect(byName(rs, "claude code token")).toMatchObject({ ok: false });
  });

  test("any other adapter passes both checks and says only claude-code needs them", async () => {
    process.env.PATH = root;
    const rs = await run("codex-direct");
    for (const part of ["claude available", "claude code token"]) {
      const check = byName(rs, part);
      expect(check.ok).toBe(true);
      expect(check.detail).toContain("only needed for adapter=claude-code");
    }
  });

  test("a 0600 token file passes and a 0644 file fails, and no detail includes the token", async () => {
    const binDir = join(root, "bin");
    mkdirSync(binDir);
    writeFileSync(join(binDir, "claude"), '#!/usr/bin/env node\nconsole.log("claude 2.0.0");\n');
    chmodSync(join(binDir, "claude"), 0o755);
    // The shebang finds node through PATH. Replacing PATH hides node on Linux and macOS.
    process.env.PATH = savedPath ? `${binDir}${delimiter}${savedPath}` : binDir;
    const nemaHome = join(root, "nema");
    mkdirSync(nemaHome);
    writePrivateFile(join(nemaHome, "claude-code-token"), "sekret-token");
    protectPrivatePath(join(nemaHome, "claude-code-token"));


    const ready = await run("claude-code");
    expect(byName(ready, "claude available")).toMatchObject({ ok: true });
    expect(byName(ready, "claude available").detail).toContain("2.0.0");
    expect(byName(ready, "claude code token").ok).toBe(true);
    expect(JSON.stringify(ready)).not.toContain("sekret-token");

    makePublic(join(nemaHome, "claude-code-token"));
    const loose = await run("claude-code");
    expect(byName(loose, "claude code token").ok).toBe(false);
    expect(JSON.stringify(loose)).not.toContain("sekret-token");
  });
});

describe("stranded retirement claims", () => {
  const opts = () => ({
    codexBin: join(root, "none"),
    userCodexHome: join(root, "none"),
    hubUrl: "http://127.0.0.1:1",
    tokenFile: join(root, "t"),
    nemaHome: join(root, "nema"),
    adapter: "codex-direct" as const,
  });

  test("a claim left by an interrupted retirement is reported by name, never by content", async () => {
    const nemaHome = join(root, "nema");
    mkdirSync(nemaHome);
    writePrivateFile(join(nemaHome, "auth.json.retire-123-abc"), '{"fake":"credential-value"}');

    const check = byName(await runDoctor(opts()), "migration leftovers");

    // Informational: a leftover never fails the doctor, and the row names the file so the user can look.
    expect(check.ok).toBe(true);
    expect(check.detail).toContain("auth.json.retire-123-abc");
    expect(check.detail).toContain("credential copies");
    // It must not promise the account already holds the same credential: a claim file left behind by a
    // failed restore can be the newer copy, so the row asks the user to compare before deleting.
    expect(check.detail).not.toContain("the account already holds");
    expect(check.detail).toContain("compare");
    expect(check.detail).not.toContain("credential-value");
  });

  test("no leftover is a plain 'none'", async () => {
    mkdirSync(join(root, "nema"));
    expect(byName(await runDoctor(opts()), "migration leftovers")).toMatchObject({ ok: true, detail: "None" });
  });
});

describe("graphify check", () => {
  const opts = () => ({
    codexBin: join(root, "none"),
    userCodexHome: join(root, "none"),
    hubUrl: "http://127.0.0.1:1",
    tokenFile: join(root, "t"),
    nemaHome: join(root, "nema"),
    adapter: "codex-direct" as const,
  });

  test("reports graphify version or the install hint without failing", async () => {
    const missing = byName(await runDoctor(opts()), "graphify");
    expect(missing).toMatchObject({ name: "graphify available", ok: true });
    expect(missing.detail).toMatch(/^not installed: .*nema components install graphify/);

    const bin = join(root, "graphify");
    writeFileSync(bin, '#!/usr/bin/env node\nconsole.log("graphify 9.9.9");\n');
    chmodSync(bin, 0o755);
    fake.bin = bin;
    const present = byName(await runDoctor(opts()), "graphify");
    expect(present).toMatchObject({ name: "graphify available", ok: true, detail: "graphify 9.9.9" });
  });

  test.each([[3, "The name is ambiguous"], [4, "No match found"]])("renders Graphify version exit %i in English", async (exitCode, detail) => {
    const bin = join(root, "graphify");
    writeFileSync(bin, `#!/usr/bin/env node\nprocess.exit(${exitCode});\n`);
    chmodSync(bin, 0o755);
    const check = byName(await runDoctor({ ...opts(), graphify: { bin } }), "graphify");
    expect(check).toMatchObject({ ok: true, detail });
  });

  test("tells not installed, installed for another lock and installed apart", async () => {
    const savedBin = process.env.NEMA_GRAPHIFY_BIN;
    const savedPayload = process.env.NEMA_PAYLOAD_ROOT;
    delete process.env.NEMA_GRAPHIFY_BIN;
    process.env.NEMA_PAYLOAD_ROOT = join(root, "slim-payload");
    try {
      const machine = { platform: process.platform, arch: process.arch, musl: false };
      const installed = fakeComponent("/dev/null", "installed");
      const shippedNew = fakeComponent("/dev/null", "new");
      const runtimeRoot = join(root, "runtime");
      const store = (lock: typeof installed) => ({ runtimeRoot, lockPath: writeLock(join(root, `lock-${lockHash(lock.target)}.json`), lock), platform: machine });

      fake = { components: store(installed) };
      expect(byName(await runDoctor(opts()), "graphify").detail).toMatch(/^not installed: /);

      const hash = lockHash(installed.target);
      mkdirSync(join(runtimeRoot, "graphify", hash), { recursive: true });
      const launcher = join(runtimeRoot, "graphify", hash, process.platform === "win32" ? "graphify.exe" : "graphify");
      writeFileSync(launcher, '#!/usr/bin/env node\nconsole.log("graphify component 1.0");\n');
      chmodSync(launcher, 0o755);
      writeFileSync(join(runtimeRoot, "graphify", "current.json"), JSON.stringify({ active: hash, previous: null }));

      fake = { components: store(shippedNew) };
      const mismatch = byName(await runDoctor(opts()), "graphify");
      expect(mismatch).toMatchObject({ ok: true, detail: expect.stringMatching(/^version mismatch \(disabled\): /) });

      if (process.platform !== "win32") {
        fake = { components: store(installed) };
        expect(byName(await runDoctor(opts()), "graphify")).toMatchObject({ ok: true, detail: "graphify component 1.0" });
      }
    } finally {
      if (savedBin === undefined) delete process.env.NEMA_GRAPHIFY_BIN;
      else process.env.NEMA_GRAPHIFY_BIN = savedBin;
      if (savedPayload === undefined) delete process.env.NEMA_PAYLOAD_ROOT;
      else process.env.NEMA_PAYLOAD_ROOT = savedPayload;
    }
  });
});

describe("report hook and token checks", () => {
  const opts = () => ({
    codexBin: join(root, "none"),
    userCodexHome: join(root, "none"),
    hubUrl: "http://127.0.0.1:1",
    tokenFile: join(root, "t"),
    nemaHome: join(root, "nema"),
    adapter: "codex-direct" as const,
  });

  test("doctor reports hook and token presence without failing", async () => {
    const before = await runDoctor(opts());
    expect(byName(before, "report hook: claude")).toMatchObject({ ok: true, detail: "Not installed" });
    expect(byName(before, "report hook: codex")).toMatchObject({ ok: true, detail: "Not installed" });
    expect(byName(before, "report token")).toMatchObject({ ok: true, detail: "Not present" });

    const home = join(root, "agent-home");
    mkdirSync(join(home, ".claude"), { recursive: true });
    writeFileSync(
      join(home, ".claude", "settings.json"),
      JSON.stringify({ hooks: { Stop: [{ hooks: [{ type: "command", command: "/n/node /n/index.js report hook --agent claude" }] }] } }),
    );
    mkdirSync(join(root, "nema"));
    writeFileSync(join(root, "nema", "report-token"), "a".repeat(64), { mode: 0o600 });
    const after = await runDoctor(opts());
    expect(byName(after, "report hook: claude")).toMatchObject({ ok: true, detail: "Installed" });
    expect(byName(after, "report hook: codex")).toMatchObject({ ok: true, detail: "Not installed" });
    expect(byName(after, "report token")).toMatchObject({ ok: true, detail: "Present" });
    expect(JSON.stringify(after)).not.toContain("a".repeat(64));
  });

  test("an unparseable settings file reads as not installed, never a failure", async () => {
    mkdirSync(join(root, "agent-home", ".claude"), { recursive: true });
    writeFileSync(join(root, "agent-home", ".claude", "settings.json"), "{ nope");
    expect(byName(await runDoctor(opts()), "report hook: claude")).toMatchObject({ ok: true, detail: "Not installed" });
  });
});

describe("GitHub checks", () => {
  const opts = () => ({
    codexBin: join(root, "none"),
    userCodexHome: join(root, "none"),
    hubUrl: "http://127.0.0.1:1",
    tokenFile: join(root, "t"),
    nemaHome: join(root, "nema"),
    adapter: "codex-direct" as const,
  });

  test("doctor reports github-mcp-server and the token without printing it", async () => {
    const before = await runDoctor(opts());
    expect(byName(before, "github-mcp-server")).toMatchObject({ ok: true });
    expect(byName(before, "github-mcp-server").detail).toContain("Not installed");
    expect(byName(before, "github-mcp-server").detail).toContain("https://github.com/github/github-mcp-server/releases");
    expect(byName(before, "github token")).toMatchObject({ ok: true });
    expect(byName(before, "github token").detail).toContain("Not present");

    const bin = join(root, "github-mcp-server");
    writeFileSync(bin, '#!/usr/bin/env node\nconsole.log("Version: 0.9.9"); console.log("Commit: abc");\n');
    chmodSync(bin, 0o755);
    mkdirSync(join(root, "nema"));
    writeFileSync(join(root, "nema", "github-token"), "ghp_sekret", { mode: 0o600 });
    protectPrivatePath(join(root, "nema", "github-token"));

    const after = await runDoctor({ ...opts(), githubMcpServerBin: bin });
    expect(byName(after, "github-mcp-server")).toMatchObject({ ok: true, detail: "Available: Version: 0.9.9" });
    expect(byName(after, "github token")).toMatchObject({ ok: true });
    expect(byName(after, "github token").detail).toContain(privateWording);
    expect(JSON.stringify(after)).not.toContain("ghp_sekret");

    makePublic(join(root, "nema", "github-token"));
    const loose = await runDoctor({ ...opts(), githubMcpServerBin: bin });
    expect(byName(loose, "github token").ok).toBe(true);
    expect(byName(loose, "github token").detail).toContain(privateWording);
    expect(JSON.stringify(loose)).not.toContain("ghp_sekret");
  });
});

describe("defaultTokenFile", () => {
  test("derives from NEMA_DATA_DIR, expanding ~", () => {
    expect(defaultTokenFile({ NEMA_DATA_DIR: "/data/x" })).toBe(join("/data/x", "daemon-token"));
    expect(defaultTokenFile({ NEMA_DATA_DIR: "~/nd" })).toBe(join(homedir(), "nd", "daemon-token"));
    expect(defaultTokenFile({})).toBe(join(homedir(), ".nema", "data", "daemon-token"));
  });
});
