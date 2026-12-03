import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AgentReadinessResponse, RuntimeReadiness } from "@nema/shared";
import {
  alternative,
  guideUrl,
  hasFirstReadyMark,
  isDismissed,
  nextSteps,
  overall,
  rememberDismissal,
  writeFirstReadyMark,
  type NextStep,
  type NextStepContext,
  type ReadinessRow,
} from "@/lib/agentReadiness";

const load = (locale: string) => JSON.parse(readFileSync(resolve(__dirname, `../messages/${locale}.json`), "utf8")) as Record<string, string>;
const en = load("en");
const zh = load("zh");
const ja = load("ja");

const daemon = { id: "d_1", connectionId: "c_1", label: null };

function full(current: RuntimeReadiness["runtime"], runtimes: RuntimeReadiness[]): AgentReadinessResponse {
  return { access: "full", current, runtimes, checkedAt: "2026-11-28T00:00:00.000Z", daemon };
}

const codex = (state: RuntimeReadiness["state"], extra: Partial<RuntimeReadiness> = {}): RuntimeReadiness => ({ runtime: "codex-direct", state, ...extra });
const claude = (state: RuntimeReadiness["state"], extra: Partial<RuntimeReadiness> = {}): RuntimeReadiness => ({ runtime: "claude-code", state, ...extra });

const FULL_WEB: NextStepContext = { access: "full", localHubMode: false, settingsAvailable: false };
const FULL_DESKTOP: NextStepContext = { access: "full", localHubMode: true, settingsAvailable: true };

const kinds = (steps: NextStep[]) => steps.map((step) => step.kind);
const commands = (steps: NextStep[]) => steps.flatMap((step) => (step.kind === "command" ? [step.command] : []));

describe("overall", () => {
  it("is ready only when the current runtime is configured", () => {
    expect(overall(full("codex-direct", [codex("configured"), claude("not_installed")]), true)).toBe("ready");
    // The other runtime never decides: configured Claude does not make a missing Codex login ready.
    expect(overall(full("codex-direct", [codex("not_signed_in"), claude("configured")]), true)).toBe("needs_setup");
  });

  it.each(["not_installed", "not_signed_in", "credential_unusable", "needs_model"] as const)("is needs_setup for %s", (state) => {
    expect(overall(full("claude-code", [codex("configured"), claude(state)]), true)).toBe("needs_setup");
  });

  it("is unknown offline, for every failure, for a current unknown row, and without the current row", () => {
    const ready = full("codex-direct", [codex("configured")]);
    expect(overall(ready, false)).toBe("unknown");
    expect(overall(null, true)).toBe("unknown");
    for (const kind of ["offline", "stale", "unsupported", "error"] as const) expect(overall({ kind }, true)).toBe("unknown");
    expect(overall(full("codex-direct", [codex("unknown", { reason: "inspect_failed" })]), true)).toBe("unknown");
    expect(overall(full("claude-code", [codex("configured")]), true)).toBe("unknown");
  });

  it("reads a trimmed reply the same way", () => {
    const trimmed: AgentReadinessResponse = { access: "non_owner", current: "codex-direct", checkedAt: "x", daemon, runtimes: [{ runtime: "codex-direct", state: "not_signed_in" }] };
    expect(overall(trimmed, true)).toBe("needs_setup");
  });
});

describe("alternative", () => {
  it("offers the other runtime only when the current one needs setup and the other is configured", () => {
    expect(alternative(full("codex-direct", [codex("not_signed_in"), claude("configured")]))).toEqual({ runtime: "claude-code" });
    expect(alternative(full("codex-direct", [codex("configured"), claude("configured")]))).toBeNull();
    expect(alternative(full("codex-direct", [codex("not_signed_in"), claude("not_installed")]))).toBeNull();
    expect(alternative(full("codex-direct", [codex("unknown"), claude("configured")]))).toBeNull();
    expect(alternative(null)).toBeNull();
  });
});

describe("browser marks", () => {
  beforeEach(() => localStorage.clear());
  afterEach(() => vi.restoreAllMocks());

  it("keys the first-run mark by hub and user, so nobody else inherits it", () => {
    writeFirstReadyMark("http://hub-a", "usr_1");
    expect(hasFirstReadyMark("http://hub-a", "usr_1")).toBe(true);
    expect(hasFirstReadyMark("http://hub-a", "usr_2")).toBe(false);
    expect(hasFirstReadyMark("http://hub-b", "usr_1")).toBe(false);
  });

  it("remembers a dismissal by (runtime, state, reason) only", () => {
    const row: ReadinessRow = { runtime: "claude-code", state: "not_installed" };
    rememberDismissal("h", "u", row);
    expect(isDismissed("h", "u", row)).toBe(true);
    // Extra fields do not count; any of the three changing does, including a reason appearing.
    expect(isDismissed("h", "u", { ...row, cli: { command: "claude", version: null, installUrl: "x" } })).toBe(true);
    expect(isDismissed("h", "u", { runtime: "claude-code", state: "not_signed_in" })).toBe(false);
    expect(isDismissed("h", "u", { runtime: "codex-direct", state: "not_installed" })).toBe(false);
    expect(isDismissed("h", "u", { ...row, reason: "no_enabled_account" })).toBe(false);
    expect(isDismissed("h", "other", row)).toBe(false);
  });

  it("does not throw when storage throws", () => {
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => { throw new Error("denied"); });
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => { throw new Error("denied"); });
    expect(() => writeFirstReadyMark("h", "u")).not.toThrow();
    expect(hasFirstReadyMark("h", "u")).toBe(false);
    expect(() => rememberDismissal("h", "u", { runtime: "codex-direct", state: "not_signed_in" })).not.toThrow();
    expect(isDismissed("h", "u", { runtime: "codex-direct", state: "not_signed_in" })).toBe(false);
  });

  it("ignores a corrupt dismissal", () => {
    localStorage.setItem("nema.agentReadiness.dismissed:h|u", "{not json");
    expect(isDismissed("h", "u", { runtime: "codex-direct", state: "not_signed_in" })).toBe(false);
  });
});

describe("nextSteps", () => {
  const installUrl = "https://code.claude.com/docs/en/setup";
  const missingClaude = claude("not_installed", { cli: { command: "claude", version: null, installUrl } });

  it("gives nothing for a configured runtime, in any access level", () => {
    for (const access of ["full", "owner_unknown", "non_owner"] as const) {
      expect(nextSteps(codex("configured"), { ...FULL_WEB, access })).toEqual([]);
    }
  });

  it("gives a trimmed reply only who to ask and the general guide", () => {
    for (const state of ["not_installed", "not_signed_in", "credential_unusable", "needs_model"] as const) {
      const manager = nextSteps({ runtime: "claude-code", state }, { ...FULL_DESKTOP, access: "owner_unknown", alternative: { runtime: "codex-direct" } });
      expect(manager).toEqual([
        { kind: "contact-owner", who: "manager", key: "agentReadiness.step.contactManager" },
        { kind: "guide", topic: "models", key: "agentReadiness.step.guide" },
      ]);
      const owner = nextSteps({ runtime: "claude-code", state }, { ...FULL_DESKTOP, access: "non_owner", alternative: { runtime: "codex-direct" } });
      expect(kinds(owner)).toEqual(["contact-owner", "guide"]);
      expect(owner[0]).toMatchObject({ who: "owner" });
    }
    // No command (not even `nema doctor`), install link, settings link or switch for anyone but the owner.
    const unknown = nextSteps({ runtime: "codex-direct", state: "unknown" }, { ...FULL_WEB, access: "non_owner" });
    expect(kinds(unknown)).toEqual(["guide"]);
  });

  it("gives the official install link without an account, in every form", () => {
    const web = nextSteps(missingClaude, FULL_WEB);
    expect(web).toEqual([{ kind: "install-link", command: "claude", url: installUrl, key: "agentReadiness.step.install" }]);
    const desktop = nextSteps(missingClaude, FULL_DESKTOP);
    expect(desktop[0]).toEqual(web[0]);
    // The desktop app adds the PATH hint (D-10) and the Components tab, where the CLI check lives.
    expect(desktop).toContainEqual({ kind: "guide", topic: "desktop", key: "agentReadiness.step.guide", note: "agentReadiness.step.desktopPath" });
    expect(desktop).toContainEqual({ kind: "settings-link", tab: "components", key: "agentReadiness.step.openComponents" });
    // A desktop hub whose settings page is not available still gets the hint, but no link it cannot open.
    const noSettings = nextSteps(missingClaude, { ...FULL_DESKTOP, settingsAvailable: false });
    expect(kinds(noSettings)).toEqual(["install-link", "guide"]);
  });

  it("gives unknown only an explanation and the guide, and a broken shim no install link", () => {
    const broken = nextSteps(claude("unknown", { reason: "cli_broken", cli: { command: "claude", version: null, installUrl } }), FULL_DESKTOP);
    expect(broken).toEqual([{ kind: "guide", topic: "models", key: "agentReadiness.step.guide", note: "agentReadiness.step.unknown.cli_broken" }]);
    for (const reason of ["cli_timeout", "cli_error", "inspect_failed"] as const) {
      expect(nextSteps(claude("unknown", { reason }), FULL_WEB)).toEqual([{ kind: "guide", topic: "models", key: "agentReadiness.step.guide", note: `agentReadiness.step.unknown.${reason}` }]);
    }
    expect(nextSteps(codex("unknown"), FULL_WEB)[0]).toMatchObject({ note: "agentReadiness.step.unknown.generic" });
  });

  it("names the commands routing/messages.ts names for each synthesized mode outside the desktop app", () => {
    const implicit = (authMode?: "siwc" | "compat" | "byok") => ({ id: "implicit", implicit: true, ...(authMode ? { authMode } : {}) });
    expect(commands(nextSteps(codex("not_signed_in", { account: implicit("siwc") }), FULL_WEB))).toEqual(["nema auth login"]);
    expect(commands(nextSteps(codex("credential_unusable", { account: implicit("siwc") }), FULL_WEB))).toEqual(["nema auth login"]);
    const byok = nextSteps(codex("not_signed_in", { account: implicit("byok") }), FULL_WEB);
    expect(byok[0]).toEqual({ kind: "command", command: "nema auth byok", key: "agentReadiness.step.command.byokKey", stdin: true });
    expect(commands(nextSteps(codex("credential_unusable", { account: implicit("byok") }), FULL_WEB))).toEqual(["nema auth byok"]);
    expect(commands(nextSteps(codex("needs_model", { account: implicit("byok") }), FULL_WEB))).toEqual(["nema config set model <name>"]);
    expect(commands(nextSteps(codex("not_signed_in", { account: implicit("compat") }), FULL_WEB))).toEqual(["codex login", "nema auth login"]);
    expect(commands(nextSteps(codex("credential_unusable", { account: implicit("compat") }), FULL_WEB))).toEqual(["codex login"]);
    const token = nextSteps(claude("not_signed_in", { account: implicit() }), FULL_WEB);
    expect(commands(token)).toEqual(["claude setup-token", "nema auth claude"]);
    expect(token[1]).toMatchObject({ stdin: true });
    expect(commands(nextSteps(claude("credential_unusable", { account: implicit() }), FULL_WEB))).toEqual(["claude setup-token", "nema auth claude"]);
    // Every synthesized case ends with the guide, and none suggests `nema doctor` or an unversioned npx.
    for (const steps of [byok, token]) expect(steps.at(-1)).toEqual({ kind: "guide", topic: "models", key: "agentReadiness.step.guide" });
    expect([...commands(byok), ...commands(token)].some((command) => command.includes("npx") || command.includes("doctor"))).toBe(false);
  });

  it("prefers the Model page on the desktop app", () => {
    const account = { id: "implicit", implicit: true, authMode: "siwc" as const };
    expect(nextSteps(codex("not_signed_in", { account }), FULL_DESKTOP)).toEqual([{ kind: "settings-link", tab: "model", key: "agentReadiness.step.openModel.signIn" }]);
    expect(nextSteps(codex("credential_unusable", { account }), FULL_DESKTOP)[0]).toMatchObject({ key: "agentReadiness.step.openModel.credentialUnusable" });
    expect(nextSteps(codex("needs_model", { account: { ...account, authMode: "byok" } }), FULL_DESKTOP)[0]).toMatchObject({ key: "agentReadiness.step.openModel.needsModel" });
    // A desktop hub without its settings page falls back to the commands.
    expect(commands(nextSteps(codex("not_signed_in", { account }), { ...FULL_DESKTOP, settingsAvailable: false }))).toEqual(["nema auth login"]);
  });

  it("sends a stored account, or no enabled account, to account management, with doctor only as a limited check", () => {
    const stored = codex("not_signed_in", { account: { id: "acc_1", implicit: false, authMode: "byok" } });
    const none = codex("not_signed_in", { reason: "no_enabled_account" });
    for (const row of [stored, none, claude("needs_model", { account: { id: "acc_2", implicit: false } })]) {
      expect(nextSteps(row, FULL_DESKTOP)).toEqual([{ kind: "settings-link", tab: "model", key: "agentReadiness.step.openAccounts" }]);
      const web = nextSteps(row, FULL_WEB);
      expect(web).toEqual([
        { kind: "guide", topic: "accounts", key: "agentReadiness.step.guide", note: "agentReadiness.step.manageAccounts" },
        { kind: "command", command: "nema doctor", key: "agentReadiness.step.doctor" },
      ]);
      // No `auth` command: it would write the legacy path, not the stored account.
      expect(commands(web).some((command) => command.includes("auth"))).toBe(false);
    }
    expect(en["agentReadiness.step.doctor"]).toMatch(/cannot check stored accounts/);
  });

  it("uses OpenCode's own install page and sign-in command", () => {
    expect(nextSteps({ runtime: "opencode", state: "not_installed" }, FULL_WEB)).toEqual([
      { kind: "install-link", command: "opencode", url: "https://opencode.ai/docs/", key: "agentReadiness.step.install" },
    ]);
    const signedOut: ReadinessRow = { runtime: "opencode", state: "not_signed_in", account: { id: "i", implicit: true } };
    expect(nextSteps(signedOut, FULL_WEB)).toEqual([
      { kind: "command", command: "opencode auth login", key: "agentReadiness.step.command.opencodeAuth" },
      { kind: "guide", topic: "models", key: "agentReadiness.step.guide" },
    ]);
    expect(nextSteps(signedOut, FULL_DESKTOP)[0]).toEqual({ kind: "settings-link", tab: "model", key: "agentReadiness.step.openModel.signIn" });
  });

  it("still offers OpenCode's sign-in command for a stored account", () => {
    const stored: ReadinessRow = { runtime: "opencode", state: "not_signed_in", account: { id: "acc", implicit: false } };
    expect(nextSteps(stored, FULL_WEB)).toEqual([
      { kind: "command", command: "opencode auth login", key: "agentReadiness.step.command.opencodeAuth" },
      { kind: "guide", topic: "models", key: "agentReadiness.step.guide" },
    ]);
    expect(nextSteps(stored, FULL_DESKTOP)).toEqual([
      { kind: "settings-link", tab: "model", key: "agentReadiness.step.openAccounts" },
      { kind: "command", command: "opencode auth login", key: "agentReadiness.step.command.opencodeAuth" },
    ]);
    const noAccount: ReadinessRow = { runtime: "opencode", state: "not_signed_in", reason: "no_enabled_account" };
    // Signing in does not enable an account: the accounts guide stays after the sign-in command.
    expect(nextSteps(noAccount, FULL_WEB)).toEqual([
      { kind: "command", command: "opencode auth login", key: "agentReadiness.step.command.opencodeAuth" },
      { kind: "guide", topic: "accounts", key: "agentReadiness.step.guide", note: "agentReadiness.step.manageAccounts" },
      { kind: "guide", topic: "models", key: "agentReadiness.step.guide" },
    ]);
    // Already signed in, just model-less: no auth command.
    const needsModel: ReadinessRow = { runtime: "opencode", state: "needs_model", account: { id: "acc", implicit: false } };
    expect(commands(nextSteps(needsModel, FULL_WEB))).toEqual(["nema doctor"]);
  });

  it("offers the configured other runtime only with full access", () => {
    const row = codex("not_signed_in", { account: { id: "implicit", implicit: true, authMode: "siwc" } });
    const alt = { runtime: "claude-code" as const };
    expect(nextSteps(row, { ...FULL_WEB, alternative: alt }).at(-1)).toEqual({ kind: "switch-runtime", runtime: "claude-code", key: "agentReadiness.step.switchCommand", command: "nema config set adapter claude-code" });
    expect(nextSteps(row, { ...FULL_DESKTOP, alternative: alt }).at(-1)).toEqual({ kind: "switch-runtime", runtime: "claude-code", key: "agentReadiness.step.switchInSettings" });
    expect(kinds(nextSteps(row, { ...FULL_WEB, access: "owner_unknown", alternative: alt }))).not.toContain("switch-runtime");
    expect(kinds(nextSteps(codex("unknown"), { ...FULL_WEB, alternative: alt }))).not.toContain("switch-runtime");
  });

  it("has every step key and note in all three message files", () => {
    const rows: ReadinessRow[] = [
      missingClaude,
      claude("unknown", { reason: "cli_broken" }), claude("unknown", { reason: "cli_timeout" }), claude("unknown", { reason: "cli_error" }),
      codex("unknown", { reason: "inspect_failed" }), codex("unknown"),
      ...(["siwc", "compat", "byok"] as const).flatMap((authMode) => (["not_signed_in", "credential_unusable", "needs_model"] as const).map((state) => codex(state, { account: { id: "i", implicit: true, authMode } }))),
      claude("not_signed_in", { account: { id: "i", implicit: true } }),
      codex("not_signed_in", { reason: "no_enabled_account" }),
      { runtime: "opencode", state: "not_installed" },
      { runtime: "opencode", state: "not_signed_in", account: { id: "i", implicit: true } },
      { runtime: "opencode", state: "not_signed_in", reason: "no_enabled_account" },
    ];
    const keys = new Set<string>();
    for (const row of rows) {
      for (const ctx of [FULL_WEB, FULL_DESKTOP, { ...FULL_WEB, access: "owner_unknown" as const }, { ...FULL_WEB, access: "non_owner" as const }]) {
        for (const step of nextSteps(row, { ...ctx, alternative: { runtime: row.runtime === "codex-direct" ? "claude-code" : "codex-direct" } })) {
          keys.add(step.key);
          if (step.kind === "guide" && step.note) keys.add(step.note);
        }
      }
    }
    expect(keys.size).toBeGreaterThan(15);
    for (const messages of [en, zh, ja]) {
      for (const key of keys) expect(messages[key], key).toBeTruthy();
    }
  });
});

describe("guideUrl", () => {
  it("links the guide section in the reader's language, falling back to English", () => {
    expect(guideUrl("models", "ja")).toBe("https://github.com/Nema-Project/nema-room/blob/main/docs/guide.ja.md#models");
    expect(guideUrl("accounts", "zh")).toMatch(/guide\.zh\.md#accounts$/);
    expect(guideUrl("desktop", "fr")).toMatch(/guide\.en\.md#desktop$/);
  });
});
