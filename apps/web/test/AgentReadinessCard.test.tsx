import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AgentReadinessResponse, DaemonStatusSnapshot, RuntimeReadiness } from "@nema/shared";
import { AgentReadinessCard, daemonStartCommand, type CardReadiness } from "@/components/AgentReadinessCard";
import { I18nProvider } from "@/lib/i18n";
import { overall } from "@/lib/agentReadiness";

/**
 * The first-run checklist on the empty home page (#302 task 9; spec D-2 point 1, D-6, D-8). The card is fed by
 * `useAgentReadiness`; these tests give it the hook's state directly.
 */

const CONNECTED: DaemonStatusSnapshot = { connected: true, daemonId: "dmn_1", connectionId: "c1" };
const OFFLINE: DaemonStatusSnapshot = { connected: false, daemonId: null, connectionId: null };

function reply(row: Partial<RuntimeReadiness> & Pick<RuntimeReadiness, "state">, access: AgentReadinessResponse["access"] = "full"): AgentReadinessResponse {
  const current = { runtime: "codex-direct" as const, ...row };
  const other = { runtime: "claude-code" as const, state: "not_installed" as const };
  const daemon = { id: "dmn_1", connectionId: "c1", label: null };
  const checkedAt = "2026-11-29T01:02:03.000Z";
  if (access === "full") return { current: "codex-direct", runtimes: [current, other], checkedAt, daemon, access };
  return { current: "codex-direct", runtimes: [{ runtime: current.runtime, state: current.state }, other], checkedAt, daemon, access };
}

const NOT_SIGNED_IN = reply({ state: "not_signed_in", account: { id: "acct_x", implicit: true, authMode: "siwc" } });
const READY = reply({ state: "configured", cli: undefined, account: { id: "acct_x", implicit: true, authMode: "siwc" } });
const UNKNOWN = reply({ state: "unknown", reason: "inspect_failed" });

function state(over: Partial<CardReadiness> & { reply?: AgentReadinessResponse | null; connected?: boolean } = {}): CardReadiness {
  const replyValue = over.reply ?? null;
  const failure = over.failure ?? null;
  return {
    overall: over.overall ?? overall(replyValue ?? failure, over.connected ?? true),
    reply: replyValue,
    failure,
    checking: over.checking ?? false,
    firstReadyDone: over.firstReadyDone ?? false,
    recheck: over.recheck ?? vi.fn(),
    dismissForever: over.dismissForever ?? vi.fn(),
  };
}

const mount = (props: Partial<Parameters<typeof AgentReadinessCard>[0]> = {}) =>
  render(
    <I18nProvider>
      <AgentReadinessCard
        status={CONNECTED}
        readiness={state()}
        startCommand="npx @nema-project/nema@0.3.4 daemon --hub http://127.0.0.1:4400"
        localHubMode={false}
        onOpenSettings={vi.fn()}
        {...props}
      />
    </I18nProvider>,
  );

const card = () => screen.getByRole("region", { name: "Agents on the machine running the daemon" });

beforeEach(() => {
  localStorage.setItem("nema.locale", "en");
});

describe("daemonStartCommand", () => {
  it("writes the versioned npx form with the hub this page talks to (D-8)", () => {
    expect(daemonStartCommand("0.3.4", "http://127.0.0.1:4400")).toBe("npx @nema-project/nema@0.3.4 daemon --hub http://127.0.0.1:4400");
  });
  it("never writes an unversioned npx form: without a hub version it names the installed command", () => {
    expect(daemonStartCommand(null, "https://hub.example.lan")).toBe("nema daemon --hub https://hub.example.lan");
  });
  it("gives no command on the desktop, whose app runs the daemon itself", () => {
    expect(daemonStartCommand("0.3.4", "")).toBeNull();
  });
});

describe("AgentReadinessCard", () => {
  it("needs_setup: shows step 0 connected, the runtime row, what was and was not checked, and the next steps", async () => {
    const recheck = vi.fn();
    mount({ readiness: state({ reply: NOT_SIGNED_IN, recheck }) });
    const c = within(card());
    expect(c.getByText("Daemon connected")).toBeTruthy();
    expect(c.getByText(/codex-direct/)).toBeTruthy();
    expect(c.getByText(/Not signed in/)).toBeTruthy();
    expect(c.getByText(/Checked at/)).toBeTruthy();
    expect(c.getByText(/Configured is not verified/)).toBeTruthy();
    // Task 7's next steps for a synthesized SIWC account outside the desktop app.
    expect(c.getByText("nema auth login")).toBeTruthy();
    await userEvent.click(c.getByRole("button", { name: "Check again" }));
    expect(recheck).toHaveBeenCalledTimes(1);
  });

  it("unknown: says the check could not conclude and gives no install link", () => {
    mount({ readiness: state({ reply: UNKNOWN }) });
    const c = within(card());
    expect(c.getByText(/Unknown/)).toBeTruthy();
    expect(c.getByText(/could not be read/)).toBeTruthy();
    expect(c.queryByRole("link", { name: /install/i })).toBeNull();
    expect(c.getByRole("button", { name: "Check again" })).toBeTruthy();
  });

  it("not_installed: the check-scope line describes what is looked at and never asserts it passed (B-1)", () => {
    mount({ readiness: state({ reply: reply({ state: "not_installed", cli: { command: "codex", version: null, installUrl: "https://developers.openai.com/codex/cli" } }) }) });
    const text = card().textContent ?? "";
    expect(text).toMatch(/Not found on the PATH/);
    expect(text).toContain("whether the command answers --version");
    // An affirmative claim ("the command answers --version", "the credential file exists") would contradict the row.
    expect(text).not.toMatch(/(?<!whether )the command answers --version/);
    expect(text).not.toMatch(/(?<!whether )the account's credential file exists/);
  });

  it("a failed check reads unknown, with the reason and a recheck", () => {
    mount({ readiness: state({ failure: { kind: "unsupported" } }) });
    const c = within(card());
    expect(c.getByText(/cannot report readiness/)).toBeTruthy();
    expect(c.getByRole("button", { name: "Check again" })).toBeTruthy();
  });

  it("offline: the runtime is unknown (daemon not connected), with the versioned start command and the guide", () => {
    mount({ status: OFFLINE, readiness: state({ connected: false }) });
    const c = within(card());
    expect(c.getByText("Daemon not connected")).toBeTruthy();
    expect(c.getByText("Agent runtime: unknown (daemon not connected)")).toBeTruthy();
    expect(c.getByText("npx @nema-project/nema@0.3.4 daemon --hub http://127.0.0.1:4400")).toBeTruthy();
    expect(c.getByRole("link", { name: "Read the guide" }).getAttribute("href")).toContain("guide.en.md#source-installation");
  });

  it("offline on the desktop: no command, only the desktop guide", () => {
    mount({ status: OFFLINE, readiness: state({ connected: false }), startCommand: null, localHubMode: true });
    const c = within(card());
    expect(c.queryByText(/npx|nema daemon/)).toBeNull();
    expect(c.getByRole("link", { name: "Read the guide" }).getAttribute("href")).toContain("guide.en.md#desktop");
  });

  it("an unconfirmed daemon identity shows 'connection status unknown' and no readiness conclusion (D-6)", () => {
    for (const status of [null, { connected: true, daemonId: null, connectionId: null }] as const) {
      const { unmount } = mount({ status, readiness: state({ connected: true }) });
      const c = within(card());
      expect(c.getByText(/Connection status unknown/)).toBeTruthy();
      expect(c.queryByText("Daemon connected")).toBeNull();
      expect(c.queryByText(/Configured|Not signed in/)).toBeNull();
      expect(c.queryByText(/npx|nema auth/)).toBeNull();
      unmount();
    }
  });

  it("ready: shows only the status, with no advice or actions", () => {
    mount({ readiness: state({ reply: READY }) });
    const c = within(card());
    expect(c.getByText(/Configured \(not verified\)/)).toBeTruthy();
    expect(c.queryByRole("button")).toBeNull();
    expect(c.queryByRole("link")).toBeNull();
    expect(c.queryByText(/nema auth/)).toBeNull();
  });

  it("'Don't show again' writes the permanent mark", async () => {
    const dismissForever = vi.fn();
    mount({ readiness: state({ reply: NOT_SIGNED_IN, dismissForever }) });
    await userEvent.click(within(card()).getByRole("button", { name: "Don't show again" }));
    expect(dismissForever).toHaveBeenCalledTimes(1);
  });

  it("after the mark (ready once, or 'don't show again'), a degraded state still gets no advice", () => {
    for (const readiness of [state({ reply: NOT_SIGNED_IN, firstReadyDone: true }), state({ reply: UNKNOWN, firstReadyDone: true })]) {
      const { unmount } = mount({ readiness });
      const c = within(card());
      expect(c.getByText(/codex-direct/)).toBeTruthy();
      expect(c.queryByRole("button")).toBeNull();
      expect(c.queryByRole("link")).toBeNull();
      expect(c.queryByText(/nema auth/)).toBeNull();
      unmount();
    }
    mount({ status: OFFLINE, readiness: state({ connected: false, firstReadyDone: true }) });
    expect(within(card()).getByText("Daemon not connected")).toBeTruthy();
    expect(within(card()).queryByText(/npx/)).toBeNull();
    expect(within(card()).queryByRole("button")).toBeNull();
  });

  it("a trimmed reply only says whom to ask, with no command or settings link", () => {
    mount({ readiness: state({ reply: reply({ state: "not_signed_in" }, "non_owner") }) });
    const c = within(card());
    expect(c.getByText(/Ask the owner of the daemon/)).toBeTruthy();
    expect(c.queryByText(/nema auth/)).toBeNull();
    expect(c.queryByRole("button", { name: /Open/ })).toBeNull();
  });

  it("on the desktop a settings step opens the matching settings tab", async () => {
    const onOpenSettings = vi.fn();
    mount({ localHubMode: true, onOpenSettings, readiness: state({ reply: reply({ state: "not_installed", cli: { command: "claude", version: null, installUrl: "https://code.claude.com/docs/en/setup" } }) }) });
    const c = within(card());
    expect(c.getByRole("link", { name: /install/i }).getAttribute("href")).toBe("https://code.claude.com/docs/en/setup");
    await userEvent.click(c.getByRole("button", { name: "Open Components to see the command check" }));
    expect(onOpenSettings).toHaveBeenCalledWith("components");
  });
});
