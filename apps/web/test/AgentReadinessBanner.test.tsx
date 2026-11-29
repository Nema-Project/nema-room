import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AgentReadinessResponse, RuntimeReadiness } from "@nema/shared";
import { AgentReadinessBanner, type BannerReadiness } from "@/components/AgentReadinessBanner";
import { I18nProvider } from "@/lib/i18n";
import { overall, type ReadinessFailure } from "@/lib/agentReadiness";

/** The dismissible in-workspace banner (#302 task 10; spec D-2 point 2, D-6). */

function reply(row: Partial<RuntimeReadiness> & Pick<RuntimeReadiness, "state">, access: AgentReadinessResponse["access"] = "full"): AgentReadinessResponse {
  const current = { runtime: "codex-direct" as const, ...row };
  const daemon = { id: "dmn_1", connectionId: "c1", label: null };
  if (access === "full") return { current: "codex-direct", runtimes: [current], checkedAt: "2026-11-29T00:00:00.000Z", daemon, access };
  return { current: "codex-direct", runtimes: [{ runtime: current.runtime, state: current.state }], checkedAt: "2026-11-29T00:00:00.000Z", daemon, access };
}

const SIWC = { id: "acct_x", implicit: true, authMode: "siwc" as const };

function state(over: Partial<BannerReadiness> & { reply?: AgentReadinessResponse | null; connected?: boolean; failure?: ReadinessFailure } = {}): BannerReadiness {
  const r = over.reply ?? null;
  return {
    overall: over.overall ?? overall(r ?? over.failure ?? null, over.connected ?? true),
    reply: r,
    firstReadyDone: "firstReadyDone" in over ? (over.firstReadyDone as boolean | null) : false,
    dismissed: over.dismissed ?? false,
    dismiss: over.dismiss ?? vi.fn(),
  };
}

const mount = (readiness: BannerReadiness, props: Partial<Parameters<typeof AgentReadinessBanner>[0]> = {}) =>
  render(<I18nProvider><AgentReadinessBanner readiness={readiness} localHubMode={false} onOpenSettings={vi.fn()} {...props} /></I18nProvider>);

const banner = () => screen.queryByRole("status", { name: "Agent readiness" });

beforeEach(() => {
  localStorage.setItem("nema.locale", "en");
});

describe("AgentReadinessBanner", () => {
  it("shows one line for needs_setup, linking to the Model tab on the desktop", async () => {
    const onOpenSettings = vi.fn();
    mount(state({ reply: reply({ state: "not_signed_in", account: SIWC }) }), { onOpenSettings, localHubMode: true });
    expect(banner()).toBeTruthy();
    expect(banner()!.textContent).toMatch(/codex-direct.*Not signed in/);
    await userEvent.click(screen.getByRole("button", { name: "Open settings" }));
    expect(onOpenSettings).toHaveBeenCalledWith("model");
  });

  it("outside the desktop, where the Model tab cannot act, links to the guide instead (D-5)", () => {
    mount(state({ reply: reply({ state: "not_signed_in", account: SIWC }) }));
    expect(screen.queryByRole("button", { name: "Open settings" })).toBeNull();
    expect(screen.getByRole("link", { name: "Read the guide" }).getAttribute("href")).toContain("guide.en.md#models");
  });

  it("a command that is not found links to the Components tab", async () => {
    const onOpenSettings = vi.fn();
    mount(state({ reply: reply({ state: "not_installed", cli: { command: "claude", version: null, installUrl: "https://x.example" } }) }), { onOpenSettings });
    await userEvent.click(screen.getByRole("button", { name: "Open settings" }));
    expect(onOpenSettings).toHaveBeenCalledWith("components");
  });

  it("a trimmed reply says whom to ask and links nowhere in settings", () => {
    mount(state({ reply: reply({ state: "not_signed_in" }, "non_owner") }));
    expect(banner()!.textContent).toMatch(/Ask the owner of the daemon/);
    expect(screen.queryByRole("button", { name: "Open settings" })).toBeNull();
  });

  it("is not shown for unknown, offline or ready", () => {
    for (const readiness of [
      state({ reply: reply({ state: "unknown", reason: "cli_error" }) }),
      state({ failure: { kind: "offline" } }),
      state({ reply: reply({ state: "not_signed_in", account: SIWC }), connected: false }),
      state({ reply: reply({ state: "configured", account: SIWC }) }),
    ]) {
      const { unmount } = mount(readiness);
      expect(banner()).toBeNull();
      unmount();
    }
  });

  it("is not shown once the first-run mark exists, or while the user is not yet known", () => {
    for (const firstReadyDone of [true, null]) {
      const { unmount } = mount(state({ reply: reply({ state: "not_signed_in", account: SIWC }), firstReadyDone }));
      expect(banner()).toBeNull();
      unmount();
    }
  });

  it("dismissing remembers the current triple only, and a dismissed triple stays hidden", async () => {
    const dismiss = vi.fn();
    const { unmount } = mount(state({ reply: reply({ state: "not_signed_in", account: SIWC }), dismiss }));
    await userEvent.click(screen.getByRole("button", { name: "Dismiss" }));
    expect(dismiss).toHaveBeenCalledTimes(1);
    unmount();
    mount(state({ reply: reply({ state: "not_signed_in", account: SIWC }), dismissed: true }));
    expect(banner()).toBeNull();
  });
});
