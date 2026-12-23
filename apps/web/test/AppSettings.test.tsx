import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AppSettings } from "@/components/AppSettings";
import { resetAppReleaseForTests } from "@/components/AppRelease";
import { I18nProvider } from "@/lib/i18n";
import * as hub from "@/lib/hub";
import { recheckAgentReadiness } from "@/lib/useAgentReadiness";
import { useState } from "react";

vi.mock("@/lib/useAgentReadiness", () => ({ recheckAgentReadiness: vi.fn() }));

vi.mock("@/lib/hub", () => ({
  listExtensions: vi.fn(async () => []),
  discoverExtensions: vi.fn(async () => ({ locations: [], skills: [], truncated: false })),
  getMe: vi.fn(async () => ({ userId: "usr_local", displayName: null })),
  updateMe: vi.fn(async (displayName: string | null) => ({ userId: "usr_local", displayName })),
  getComponents: vi.fn(async () => ({ components: [] })),
  getAgentClis: vi.fn(async () => ({ agents: [] })),
}));

const offer = { version: "0.2.0", url: "https://github.com/Nema-Project/nema-room/releases/tag/v0.2.0" };

function json(body: unknown, ok = true) {
  return Promise.resolve({ ok, json: async () => body } as Response);
}

function renderSettings(onClose = vi.fn()) {
  render(
    <I18nProvider>
      <AppSettings onClose={onClose} />
    </I18nProvider>,
  );
  return onClose;
}

beforeEach(() => {
  localStorage.clear();
  delete window.nemaLoginItem;
  vi.stubGlobal("fetch", vi.fn(async () => new Response("{}", { status: 404 })));
});

afterEach(() => {
  resetAppReleaseForTests();
  delete window.nemaLoginItem;
  vi.unstubAllGlobals();
});

describe("AppSettings", () => {
  it("switches tabs from the keyboard and shows each section", async () => {
    renderSettings();
    const tabs = screen.getByRole("tablist", { name: "Settings sections" });
    expect(tabs.getAttribute("aria-orientation")).toBe("vertical");
    const model = screen.getByRole("tab", { name: "Model" });
    expect(model.getAttribute("aria-selected")).toBe("true");
    expect(model.tabIndex).toBe(0);
    expect(document.activeElement).toBe(model);
    expect(screen.getAllByRole("tabpanel")).toHaveLength(1);
    const modelPanel = screen.getByRole("tabpanel", { name: "Model" });
    expect(modelPanel.querySelector(".model-settings.embedded")).toBeTruthy();
    // The web build has no `/_nema/settings`: the page says so instead of showing a service error (#404).
    expect(await within(modelPanel).findByText(/desktop app only/)).toBeTruthy();
    expect(modelPanel.querySelector(".model-settings")?.getAttribute("role")).toBeNull();
    expect(screen.queryByRole("dialog", { name: "Model settings" })).toBeNull();
    expect(screen.queryByRole("heading", { name: "Model settings" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Close" })).toBeNull();
    for (const [id, name] of [["model", "Model"], ["plugins", "Plugins"], ["components", "Components"], ["general", "General"], ["about", "About"]] as const) {
      expect(document.getElementById(`app-settings-panel-${id}`)).toBeTruthy();
      expect(screen.getByRole("tab", { name }).getAttribute("aria-controls")).toBe(`app-settings-panel-${id}`);
      expect(document.getElementById(`app-settings-panel-${id}`)?.hidden).toBe(id !== "model");
      expect(document.getElementById(`app-settings-panel-${id}`)?.tabIndex).toBe(id === "model" ? 0 : -1);
    }
    await waitFor(() => expect(hub.listExtensions).toHaveBeenCalledTimes(1));
    expect(model.getAttribute("aria-selected")).toBe("true");

    await userEvent.keyboard("{ArrowDown}");
    const plugins = screen.getByRole("tab", { name: "Plugins" });
    expect(plugins.getAttribute("aria-selected")).toBe("true");
    expect(document.activeElement).toBe(plugins);
    expect(plugins.tabIndex).toBe(0);
    expect(model.tabIndex).toBe(-1);
    expect(await screen.findByRole("heading", { name: "Extensions" })).toBeTruthy();
    expect(hub.listExtensions).toHaveBeenCalledTimes(1);
    // The component status is asked only when its tab opens, never with the settings page itself.
    expect(hub.getComponents).not.toHaveBeenCalled();

    await userEvent.keyboard("{ArrowDown}");
    expect(screen.getByRole("tab", { name: "Components" }).getAttribute("aria-selected")).toBe("true");
    expect(await screen.findByRole("heading", { name: "Components", level: 2 })).toBeTruthy();
    await waitFor(() => expect(hub.getComponents).toHaveBeenCalled());
    await waitFor(() => expect(hub.getAgentClis).toHaveBeenCalledTimes(1));

    await userEvent.keyboard("{ArrowDown}");
    expect(screen.getByRole("tab", { name: "General" }).getAttribute("aria-selected")).toBe("true");
    const login = screen.getByRole("checkbox", { name: "Open at login" });
    expect((login as HTMLInputElement).disabled).toBe(true);
    expect(await screen.findByText("Open at login is available in the desktop app. This browser session cannot change it.")).toBeTruthy();

    await userEvent.keyboard("{End}");
    expect(screen.getByRole("tab", { name: "About" }).getAttribute("aria-selected")).toBe("true");
    expect(await screen.findByText("Version details are not available in this session.")).toBeTruthy();
    await userEvent.keyboard("{Home}");
    expect(model.getAttribute("aria-selected")).toBe("true");
    await userEvent.click(screen.getByRole("tab", { name: "About" }));
    expect(screen.getByRole("tab", { name: "About" }).getAttribute("aria-selected")).toBe("true");
  });

  it("closes from Escape only while focus is inside, and from the back button", async () => {
    const onClose = vi.fn();
    render(
      <I18nProvider>
        <button type="button">Outside</button>
        <AppSettings onClose={onClose} />
      </I18nProvider>,
    );
    await userEvent.click(screen.getByRole("button", { name: "Outside" }));
    await userEvent.keyboard("{Escape}");
    expect(onClose).not.toHaveBeenCalled();
    screen.getByRole("tab", { name: "Model" }).focus();
    await userEvent.keyboard("{Escape}");
    expect(onClose).toHaveBeenCalledTimes(1);
    await userEvent.click(screen.getByRole("button", { name: "Back to conversation" }));
    expect(onClose).toHaveBeenCalledTimes(2);
  });

  it("reads and saves open at login when the desktop bridge is present", async () => {
    const get = vi.fn(async () => ({ openAtLogin: true }));
    const set = vi.fn(async (openAtLogin: boolean) => ({ openAtLogin }));
    window.nemaLoginItem = { get, set };
    renderSettings();
    await userEvent.click(screen.getByRole("tab", { name: "General" }));
    const box = screen.getByRole("checkbox", { name: "Open at login" });
    await waitFor(() => expect((box as HTMLInputElement).checked).toBe(true));
    expect((box as HTMLInputElement).disabled).toBe(false);
    expect(screen.getByText("Open Nema Room when you sign in on this computer.")).toBeTruthy();
    await userEvent.click(box);
    await waitFor(() => expect(set).toHaveBeenCalledWith(false));
    expect((box as HTMLInputElement).checked).toBe(false);
  });

  it("stores the send key in this browser, without the desktop app (#405)", async () => {
    renderSettings();
    const group = within(document.getElementById("app-settings-panel-general")!);
    expect((group.getByLabelText("Shift+Enter sends, Enter adds a line") as HTMLInputElement).checked).toBe(true);
    await userEvent.click(group.getByLabelText("Enter sends, Shift+Enter adds a line"));
    expect((group.getByLabelText("Enter sends, Shift+Enter adds a line") as HTMLInputElement).checked).toBe(true);
    expect(localStorage.getItem("nema.sendKey")).toBe("enter");
  });

  it("reverts open at login and explains a failed save", async () => {
    window.nemaLoginItem = {
      get: vi.fn(async () => ({ openAtLogin: false })),
      set: vi.fn(async () => { throw new Error("rejected"); }),
    };
    renderSettings();
    await userEvent.click(screen.getByRole("tab", { name: "General" }));
    const box = screen.getByRole("checkbox", { name: "Open at login" });
    await waitFor(() => expect((box as HTMLInputElement).disabled).toBe(false));
    await userEvent.click(box);
    expect(await screen.findByRole("alert")).toHaveProperty("textContent", "The login setting could not be saved.");
    expect((box as HTMLInputElement).checked).toBe(false);
  });

  it("keeps the version, the update check, and the release link on About", async () => {
    vi.stubGlobal("fetch", vi.fn((input: RequestInfo | URL) => {
      const url = String(input);
      if (url === "/_nema/version") return json({ version: "0.1.5", commit: "4bdf89c" });
      if (url.startsWith("/_nema/update")) return json({ enabled: true, state: "newer", offer });
      return json({
        config: { adapter: "codex-direct", authMode: "siwc", reasoningEffort: "medium" },
        auth: { mode: "siwc", credential: "siwc", state: "missing", adapter: "codex-direct" },
        tools: { claude: { available: false, tokenSaved: false }, github: { available: false, tokenSaved: false } },
      });
    }));
    renderSettings();
    await userEvent.click(screen.getByRole("tab", { name: "About" }));
    expect(await screen.findByText("Version 0.1.5 (4bdf89c)")).toBeTruthy();
    const link = await screen.findByRole("link", { name: "Update available: 0.2.0" });
    expect(link.getAttribute("href")).toBe(offer.url);
    expect(screen.getByRole("button", { name: "Check for updates" })).toBeTruthy();
    expect((screen.getByRole("checkbox", { name: "Check for updates automatically" }) as HTMLInputElement).checked).toBe(true);
  });

  it("keeps an unsaved model change when another tab is shown", async () => {
    vi.stubGlobal("fetch", vi.fn((input: RequestInfo | URL) => {
      const url = String(input);
      if (url === "/_nema/auth/status") return json({ state: "idle", error: null });
      if (url === "/_nema/version" || url.startsWith("/_nema/update")) return json({}, false);
      return json({
        config: { adapter: "codex-direct", authMode: "siwc", reasoningEffort: "medium" },
        auth: { mode: "siwc", credential: "siwc", state: "missing", adapter: "codex-direct" },
        tools: { claude: { available: false, tokenSaved: false }, github: { available: false, tokenSaved: false } },
      });
    }));
    renderSettings();
    const effort = await screen.findByLabelText("Reasoning effort") as HTMLSelectElement;
    await userEvent.selectOptions(effort, "high");
    await userEvent.click(screen.getByRole("tab", { name: "General" }));
    expect(screen.queryByRole("combobox", { name: "Reasoning effort" })).toBeNull();
    expect(document.getElementById("app-settings-panel-model")?.hidden).toBe(true);
    expect((document.getElementById("app-settings-panel-model")?.querySelector("[aria-label='Reasoning effort']") as HTMLSelectElement).value).toBe("high");
    await userEvent.click(screen.getByRole("tab", { name: "Model" }));
    expect((screen.getByRole("combobox", { name: "Reasoning effort" }) as HTMLSelectElement).value).toBe("high");
  });

  describe("display name (#163)", () => {
    async function openGeneral() {
      renderSettings();
      await userEvent.click(screen.getByRole("tab", { name: "General" }));
      const input = await screen.findByRole("textbox", { name: "Display name" }) as HTMLInputElement;
      await waitFor(() => expect(input.disabled).toBe(false));
      return input;
    }

    it("saves a trimmed name through PATCH /api/me and clears it back to null", async () => {
      const input = await openGeneral();
      expect(input.value).toBe("");
      await userEvent.type(input, "  张三  ");
      await userEvent.click(screen.getByRole("button", { name: "Save name" }));
      await waitFor(() => expect(hub.updateMe).toHaveBeenLastCalledWith("张三"));
      expect(await screen.findByText("Display name saved.")).toBeTruthy();
      expect(input.value).toBe("张三");
      await userEvent.clear(input);
      await userEvent.click(screen.getByRole("button", { name: "Save name" }));
      await waitFor(() => expect(hub.updateMe).toHaveBeenLastCalledWith(null));
    });

    it("refuses a name longer than 64 characters without calling the hub", async () => {
      vi.mocked(hub.updateMe).mockClear();
      const input = await openGeneral();
      fireEvent.change(input, { target: { value: "x".repeat(65) } });
      await userEvent.click(screen.getByRole("button", { name: "Save name" }));
      expect((await screen.findByRole("alert")).textContent).toBe("A display name can be at most 64 characters.");
      expect(hub.updateMe).not.toHaveBeenCalled();
    });
  });

  describe("readiness deep link and rechecks (#302 task 8)", () => {
    const modelSettings = {
      config: { adapter: "codex-direct", authMode: "siwc", reasoningEffort: "medium" },
      auth: { mode: "siwc", credential: "siwc", state: "missing", adapter: "codex-direct" },
      tools: { claude: { available: false, tokenSaved: false }, github: { available: false, tokenSaved: false } },
    };

    /** The desktop gateway's settings routes, enough for the Model tab to load, save and report a sign-in job. */
    function stubGateway(job: unknown = { state: "idle", error: null, kind: null, id: null }) {
      vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const path = typeof input === "string" ? input : input instanceof URL ? input.pathname : input.url;
        const ok = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });
        if (path === "/_nema/settings" && init?.method === "PATCH") return ok({ config: { ...modelSettings.config, adapter: "claude-code" } });
        if (path === "/_nema/settings") return ok(modelSettings);
        if (path === "/_nema/auth/status") return ok(job);
        if (path === "/_nema/models") return ok({ models: [] });
        return new Response("{}", { status: 404 });
      }));
    }

    function Closable({ initialTab }: { initialTab?: "model" | "components" }) {
      const [open, setOpen] = useState(true);
      return open ? <AppSettings onClose={() => setOpen(false)} initialTab={initialTab} /> : <p>closed</p>;
    }

    beforeEach(() => vi.mocked(recheckAgentReadiness).mockClear());

    it("opens on the tab it is given, focused, and mounts that tab's content", async () => {
      render(<I18nProvider><AppSettings onClose={vi.fn()} initialTab="components" /></I18nProvider>);
      const components = screen.getByRole("tab", { name: "Components" });
      expect(components.getAttribute("aria-selected")).toBe("true");
      expect(document.activeElement).toBe(components);
      expect(screen.getByRole("tab", { name: "Model" }).getAttribute("aria-selected")).toBe("false");
      expect(document.getElementById("app-settings-panel-components")?.hidden).toBe(false);
      expect(document.getElementById("app-settings-panel-model")?.hidden).toBe(true);
      await waitFor(() => expect(hub.getAgentClis).toHaveBeenCalled());
    });

    it("rechecks once after a save, once more when closed after it, and not on a close without a save", async () => {
      stubGateway();
      const { unmount } = render(<I18nProvider><Closable /></I18nProvider>);
      await screen.findByLabelText("Model provider");
      expect(recheckAgentReadiness).not.toHaveBeenCalled();
      await userEvent.selectOptions(screen.getByLabelText("Model provider"), "claude");
      await waitFor(() => expect(recheckAgentReadiness).toHaveBeenCalledTimes(1));
      await userEvent.click(screen.getByRole("button", { name: "Back to conversation" }));
      expect(await screen.findByText("closed")).toBeTruthy();
      expect(recheckAgentReadiness).toHaveBeenCalledTimes(2);
      unmount();

      vi.mocked(recheckAgentReadiness).mockClear();
      const quiet = render(<I18nProvider><Closable /></I18nProvider>);
      await screen.findByLabelText("Model provider");
      await userEvent.click(screen.getByRole("button", { name: "Back to conversation" }));
      expect(await screen.findByText("closed")).toBeTruthy();
      quiet.unmount();
      expect(recheckAgentReadiness).not.toHaveBeenCalled();
    });

    it("rechecks once for a desktop sign-in seen to succeed, and a close after it is not a save", async () => {
      stubGateway({ state: "succeeded", error: null, kind: "login", id: "job_app_settings" });
      render(<I18nProvider><Closable /></I18nProvider>);
      await screen.findByLabelText("Model provider");
      await waitFor(() => expect(recheckAgentReadiness).toHaveBeenCalledTimes(1));
      await userEvent.click(screen.getByRole("button", { name: "Back to conversation" }));
      expect(await screen.findByText("closed")).toBeTruthy();
      expect(recheckAgentReadiness).toHaveBeenCalledTimes(1);
    });
  });
});
