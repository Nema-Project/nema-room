import { act, createEvent, fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { forwardRef } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { WorkspaceShell } from "@/components/WorkspaceShell";
import * as hub from "@/lib/hub";
import { I18nProvider } from "@/lib/i18n";
import type { HubEvent, WorkspaceView } from "@/lib/types";

const hubHandlers: { onEvent?: (e: HubEvent) => void; onResync?: () => void } = {};
const { replace, scroll, showMessage, HubError, threadOpen, threadFocus, threadFold, threadCloseDocked, registerMainMessageHandler } = vi.hoisted(() => {
  class HubError extends Error {
    status: number;
    constructor(status: number, message: string) {
      super(message);
      this.status = status;
    }
  }
  const scroll = vi.fn();
  return { replace: vi.fn(), scroll, showMessage: vi.fn((message: { id: string }) => scroll(message.id)), HubError, threadOpen: vi.fn(), threadFocus: vi.fn(), threadFold: vi.fn(), threadCloseDocked: vi.fn(() => true), registerMainMessageHandler: vi.fn(() => () => {}) };
});

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn(), replace }) }));
vi.mock("@/lib/hub", () => ({
  listWorkspaces: vi.fn(),
  getDaemonStatus: vi.fn(),
  createWorkspace: vi.fn(),
  archiveWorkspace: vi.fn(),
  deleteWorkspace: vi.fn(),
  getMessage: vi.fn(),
  getAgentReadiness: vi.fn(),
  getMe: vi.fn(),
  getHubVersion: vi.fn(),
  nextAttention: vi.fn(async () => ({ threadId: "m_1" })),
  hubUrl: () => "http://hub.test",
  LOCAL_HUB_MODE: false,
  listExtensions: vi.fn(async () => []),
  discoverExtensions: vi.fn(async () => ({ locations: [], skills: [], truncated: false })),
  HubError,
}));
vi.mock("@/lib/useHubEvents", () => ({
  useHubEvents: (_id: string | null, onEvent: (e: HubEvent) => void, onResync: () => void) => {
    hubHandlers.onEvent = onEvent;
    hubHandlers.onResync = onResync;
  },
}));
vi.mock("@/components/ThreadWindowsProvider", () => ({ useThreadWindows: () => ({ open: threadOpen, focus: threadFocus, fold: threadFold, closeDocked: threadCloseDocked, registerMainMessageHandler }) }));
vi.mock("@/components/Chat", () => ({
  Chat: forwardRef(function Chat(_p: unknown, ref: React.Ref<unknown>) {
    if (typeof ref === "function") ref({ handleEvent: vi.fn(), resync: vi.fn(), scrollToMessage: scroll, showMessage });
    else if (ref) (ref as { current: unknown }).current = { handleEvent: vi.fn(), resync: vi.fn(), scrollToMessage: scroll, showMessage };
    return <div />;
  }),
}));
vi.mock("@/components/KnowledgePanel", () => ({
  KnowledgePanel: (p: { refreshKey?: number; onOpen: (id: string) => void }) => (
    <div>
      <span data-testid="panel-key">{p.refreshKey}</span>
      <button onClick={() => p.onOpen("R-1")}>open R-1</button>
    </div>
  ),
  groupOf: () => "pending",
}));
vi.mock("@/components/WorkspaceSettings", () => ({ WorkspaceSettings: () => <div>workspace settings</div> }));
vi.mock("@/components/EntryDetail", () => ({
  EntryDetail: (p: { refreshKey?: number; statusKey?: number; onJumpToMessage: (id: string) => void }) => (
    <div>
      <span data-testid="detail-key">{p.refreshKey}</span>
      <span data-testid="status-key">{p.statusKey}</span>
      <button onClick={() => p.onJumpToMessage("m_1")}>jump</button>
    </div>
  ),
}));

beforeEach(() => {
  window.history.replaceState(null, "", "/");
  localStorage.removeItem("nema.workspace");
  document.cookie = "nema_workspace=; Path=/; Max-Age=0";
  scroll.mockClear(); showMessage.mockClear();
  vi.mocked(hub.listWorkspaces).mockResolvedValue([
    { id: "w1", name: "Alpha", confidential: false, knowledgeLanguage: "follow", createdAt: "x", openQuestions: 0, archived: false },
  ]);
  vi.mocked(hub.getDaemonStatus).mockResolvedValue({ connected: true });
  vi.mocked(hub.getAgentReadiness).mockReset().mockRejectedValue(new HubError(503, "daemon offline"));
  vi.mocked(hub.getMe).mockResolvedValue({ userId: "usr_1" } as never);
  vi.mocked(hub.getHubVersion).mockResolvedValue({ version: "0.3.4" });
  for (const key of Object.keys(localStorage)) if (key.startsWith("nema.agentReadiness.")) localStorage.removeItem(key);
});

const mount = async (routeId = "w1") => {
  render(
    <I18nProvider>
      <WorkspaceShell routeId={routeId} />
    </I18nProvider>,
  );
  await act(async () => {});
};
const changed = (entryId: string) => act(async () => hubHandlers.onEvent!({ type: "knowledge.changed", entryId }));
const setMainTarget = (hash: string, path = "/w/ws_1") => {
  window.history.replaceState(null, "", `${path}#${hash}`);
  act(() => window.dispatchEvent(new HashChangeEvent("hashchange")));
};

describe("WorkspaceShell knowledge wiring", () => {
  it("refreshes the panel on knowledge.changed", async () => {
    await mount();
    expect(screen.getByTestId("panel-key").textContent).toBe("0");
    await changed("R-5");
    expect(screen.getByTestId("panel-key").textContent).toBe("1");
  });
  it("refreshes the detail only when the open entry changed", async () => {
    await mount();
    await userEvent.click(screen.getByText("open R-1"));
    expect(screen.getByTestId("detail-key").textContent).toBe("0");
    await changed("R-2");
    expect(screen.getByTestId("detail-key").textContent).toBe("0");
    await changed("R-1");
    expect(screen.getByTestId("detail-key").textContent).toBe("1");
  });
  it("tells the open entry about changes of other entries (#467)", async () => {
    await mount();
    await userEvent.click(screen.getByText("open R-1"));
    const before = Number((await screen.findByTestId("status-key")).textContent);
    await changed("R-2");
    expect(screen.getByTestId("status-key").textContent).toBe(String(before + 1));
    expect(screen.getByTestId("detail-key").textContent).toBe("0");
  });
  it("closes the entry, then the docked thread, with Escape, unless the user went elsewhere (#473)", async () => {
    await mount();
    threadCloseDocked.mockClear();
    await userEvent.click(screen.getByText("open R-1"));
    await screen.findByText("jump");
    const hold = () => fireEvent.keyDown(document.activeElement!, { key: "Escape", repeat: true }); // a held key closes nothing more
    hold(); await userEvent.keyboard("{Escape}");
    expect(document.activeElement).toBe(document.querySelector(".know"));
    expect(hold()).toBe(false); // used up, so no drawer or window around it closes either
    expect(threadCloseDocked).not.toHaveBeenCalled();
    await userEvent.keyboard("{Escape}"); hold();
    expect(threadCloseDocked).toHaveBeenCalledTimes(1);
    act(() => screen.getByText("open R-1").focus());
    act(() => document.querySelector<HTMLElement>(".know")!.focus());
    await userEvent.keyboard("{Escape}"); // only right after an entry closed
    expect(threadCloseDocked).toHaveBeenCalledTimes(1);
  });
  it("refreshes the panel when a task finishes, not while it runs, and never bumps the open entry", async () => {
    await mount();
    const task = (status: string) => act(async () => hubHandlers.onEvent!({ type: "task.updated", task: { id: "t1", status } } as never));
    await task("running");
    expect(screen.getByTestId("panel-key").textContent).toBe("0");
    await task("done");
    expect(screen.getByTestId("panel-key").textContent).toBe("1");
    await task("failed");
    expect(screen.getByTestId("panel-key").textContent).toBe("2");
    // knowledge.changed (not task.updated) is what refreshes an open entry; no false "changed" notice.
    await userEvent.click(screen.getByText("open R-1"));
    const before = screen.getByTestId("detail-key").textContent;
    await task("done");
    await task("failed");
    expect(screen.getByTestId("detail-key").textContent).toBe(before);
  });
  it("refreshes both on resync", async () => {
    await mount();
    await act(async () => hubHandlers.onResync!());
    expect(screen.getByTestId("panel-key").textContent).toBe("1");
    await userEvent.click(screen.getByText("open R-1"));
    const before = Number(screen.getByTestId("detail-key").textContent);
    await act(async () => hubHandlers.onResync!());
    expect(Number(screen.getByTestId("detail-key").textContent)).toBe(before + 1);
  });
  it("drags the knowledge panel wider", async () => {
    localStorage.setItem("nema.locale", "en");
    await mount();
    const frame = document.querySelector(".frame") as HTMLElement;
    const handle = screen.getByRole("separator", { name: "Resize knowledge panel" });
    const col = handle.parentElement as HTMLElement;
    vi.spyOn(frame, "getBoundingClientRect").mockReturnValue({ width: 1200, height: 800, x: 0, y: 0, top: 0, left: 0, right: 1200, bottom: 800, toJSON() { return {}; } });
    vi.spyOn(col, "getBoundingClientRect").mockReturnValue({ width: 380, height: 800, x: 820, y: 0, top: 0, left: 820, right: 1200, bottom: 800, toJSON() { return {}; } });
    fireEvent.pointerDown(handle, { button: 0, clientX: 820, pointerId: 1 });
    fireEvent.pointerMove(handle, { clientX: 740, pointerId: 1 });
    expect(frame.style.getPropertyValue("--know-width")).toBe("460px");
    expect(localStorage.getItem("nema.knowWidth")).toBe("460");
    // 1200 frame - 232 default sidebar - 280 chat minimum = 688
    expect([handle.getAttribute("aria-valuenow"), handle.getAttribute("aria-valuemin"), handle.getAttribute("aria-valuemax")]).toEqual(["460", "12", "688"]);
    const side = screen.getByRole("separator", { name: "Resize workspace list" });
    expect([side.getAttribute("aria-valuenow"), side.getAttribute("aria-valuemin"), side.getAttribute("aria-valuemax")]).toEqual(["232", "12", "460"]);
  });
  it("leaves the chat 360px when a column is resized below 1200px", async () => {
    localStorage.setItem("nema.locale", "en");
    await mount();
    const handle = screen.getByRole("separator", { name: "Resize knowledge panel" });
    const rect = (width: number) => ({ width, height: 800, x: 0, y: 0, top: 0, left: 0, right: width, bottom: 800, toJSON() { return {}; } });
    vi.spyOn(document.querySelector(".frame")!, "getBoundingClientRect").mockReturnValue(rect(1024));
    vi.spyOn(document.querySelector(".side-col")!, "getBoundingClientRect").mockReturnValue(rect(232));
    fireEvent.pointerDown(handle, { button: 0, clientX: 644, pointerId: 1 });
    fireEvent.pointerMove(handle, { clientX: 100, pointerId: 1 });
    expect((document.querySelector(".frame") as HTMLElement).style.getPropertyValue("--know-width")).toBe("432px");
    localStorage.removeItem("nema.knowWidth");
  });
  it("gives both column separators the ARIA value range", async () => {
    localStorage.setItem("nema.locale", "en");
    await mount();
    for (const name of ["Resize workspace list", "Resize knowledge panel"]) {
      const handle = screen.getByRole("separator", { name });
      for (const attr of ["aria-valuenow", "aria-valuemin", "aria-valuemax"]) expect(Number(handle.getAttribute(attr))).toBeGreaterThan(0);
      expect(Number(handle.getAttribute("aria-valuenow"))).toBeLessThanOrEqual(Number(handle.getAttribute("aria-valuemax")));
    }
  });
  it("collapses a column when its divider is dragged below 160px", async () => {
    localStorage.setItem("nema.locale", "en");
    await mount();
    const frame = document.querySelector(".frame") as HTMLElement;
    const box = { height: 800, x: 0, y: 0, top: 0, bottom: 800, toJSON() { return {}; } };
    vi.spyOn(frame, "getBoundingClientRect").mockReturnValue({ ...box, width: 1200, left: 0, right: 1200 });
    const know = screen.getByRole("separator", { name: "Resize knowledge panel" });
    vi.spyOn(know.parentElement!, "getBoundingClientRect").mockReturnValue({ ...box, width: 380, left: 820, right: 1200 });
    fireEvent.pointerDown(know, { button: 0, clientX: 820, pointerId: 1 });
    fireEvent.pointerMove(know, { clientX: 1070, pointerId: 1 });
    expect(frame.style.getPropertyValue("--know-width")).toBe("12px");
    expect(document.querySelector(".know-col")!.classList.contains("is-collapsed")).toBe(true);

    const side = screen.getByRole("separator", { name: "Resize workspace list" });
    vi.spyOn(side.parentElement!, "getBoundingClientRect").mockReturnValue({ ...box, width: 232, left: 0, right: 232 });
    fireEvent.pointerDown(side, { button: 0, clientX: 232, pointerId: 1 });
    fireEvent.pointerMove(side, { clientX: 80, pointerId: 1 });
    expect(frame.style.getPropertyValue("--side-width")).toBe("12px");
    expect(document.querySelector(".side-col")!.classList.contains("is-collapsed")).toBe(true);
  });
  it("collapses and expands a column from its button", async () => {
    localStorage.setItem("nema.locale", "en");
    localStorage.removeItem("nema.sideCollapsed");
    localStorage.removeItem("nema.knowCollapsed");
    await mount();
    const frame = document.querySelector(".frame") as HTMLElement;
    vi.spyOn(frame, "getBoundingClientRect").mockReturnValue({ width: 1200, height: 800, x: 0, y: 0, top: 0, left: 0, right: 1200, bottom: 800, toJSON() { return {}; } });
    await userEvent.click(screen.getByRole("button", { name: "Collapse workspace list" }));
    expect(document.querySelector(".side-col")!.classList.contains("is-collapsed")).toBe(true);
    await userEvent.click(screen.getByRole("button", { name: "Expand workspace list" }));
    expect(document.querySelector(".side-col")!.classList.contains("is-collapsed")).toBe(false);
    expect(screen.getByRole("button", { name: "Settings" }).querySelector("svg")).toBeTruthy();
  });
  it("widens the frame and jumps to a source message", async () => {
    await mount();
    await userEvent.click(screen.getByText("open R-1"));
    expect(document.querySelector(".frame")!.classList.contains("entry-open")).toBe(true);
    await userEvent.click(screen.getByText("jump"));
    expect(scroll).toHaveBeenCalledWith("m_1");
  });
  it("folds docked threads when an entry or the settings open in the column (#446)", async () => {
    await mount();
    threadFold.mockClear();
    fireEvent.click(screen.getByText("open R-1"));
    expect(threadFold).toHaveBeenCalledTimes(1);
    await changed("R-1");
    expect(threadFold).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole("button", { name: "Settings" }));
    expect(threadFold).toHaveBeenCalledTimes(2);
  });
  it("passes the source message id through when opening its thread", async () => {
    vi.mocked(hub.getMessage).mockResolvedValue({ id: "m_1", workspaceId: "w1", role: "user", content: "source", meta: null, taskId: null, createdAt: "x", editedAt: null, threadId: "t_1", seq: 9 } as never);
    await mount(); await userEvent.click(screen.getByText("open R-1")); await userEvent.click(screen.getByText("jump"));
    await vi.waitFor(() => expect(threadOpen).toHaveBeenCalledWith("w1", "t_1", "m_1"));
  });
  it("consumes same-path main-source hash changes and lets the newest in-flight target win", async () => {
    let resolveFirst!: (message: never) => void;
    let resolveSecond!: (message: never) => void;
    vi.mocked(hub.getMessage).mockImplementation((_workspaceId, id) => new Promise((resolve) => {
      if (id === "m_first") resolveFirst = resolve as (message: never) => void;
      if (id === "m_second") resolveSecond = resolve as (message: never) => void;
    }));
    vi.mocked(hub.listWorkspaces).mockResolvedValue([{ id: "ws_1", name: "Canonical Alpha", confidential: false, knowledgeLanguage: "follow", createdAt: "x", openQuestions: 0, archived: false }]);
    await mount("ws_1");
    setMainTarget("workspace=ws_1&message=m_first");
    setMainTarget("workspace=ws_1&message=m_second");
    expect(hub.getMessage).toHaveBeenCalledWith("ws_1", "m_first");
    expect(hub.getMessage).toHaveBeenCalledWith("ws_1", "m_second");

    await act(async () => resolveFirst({ id: "m_first", workspaceId: "ws_1", role: "user", content: "first", meta: null, taskId: null, createdAt: "x", editedAt: null, threadId: null, seq: 1 } as never));
    expect(window.location.hash).toBe("#workspace=ws_1&message=m_second");
    expect(scroll).not.toHaveBeenCalled();
    await act(async () => resolveSecond({ id: "m_second", workspaceId: "ws_1", role: "user", content: "second", meta: null, taskId: null, createdAt: "x", editedAt: null, threadId: null, seq: 2 } as never));
    expect(showMessage).toHaveBeenCalledWith(expect.objectContaining({ id: "m_second" }));
    expect(scroll).toHaveBeenCalledWith("m_second");
    expect(window.location.hash).toBe("");
  });
  it.each([
    ["workspace=ws_2&message=m_1", "/w/ws_1"],
    ["workspace=ws_1&workspace=ws_1&message=m_1", "/w/ws_1"],
    ["workspace=ws_1&message=m_1&extra=1", "/w/ws_1"],
    ["workspace=ws_1&message=invalid", "/w/ws_1"],
    ["workspace=ws_1&message=m_1", "/w/ws_2"],
  ])("ignores foreign or malformed main-source hash %s at %s", async (hash, path) => {
    vi.mocked(hub.listWorkspaces).mockResolvedValue([{ id: "ws_1", name: "Canonical Alpha", confidential: false, knowledgeLanguage: "follow", createdAt: "x", openQuestions: 0, archived: false }]);
    await mount("ws_1");
    setMainTarget(hash, path);
    expect(hub.getMessage).not.toHaveBeenCalled();
    expect(window.location.hash).toBe(`#${hash}`);
    expect(scroll).not.toHaveBeenCalled();
  });
  it("resolves a source even when its DOM node exists only in an inactive floating thread", async () => {
    vi.mocked(hub.getMessage).mockResolvedValue({ id: "m-floating", workspaceId: "w1", role: "user", content: "source", meta: null, taskId: null, createdAt: "x", editedAt: null, threadId: "t-floating", seq: 23 } as never);
    const floatingOnly = document.createElement("div"); floatingOnly.id = "msg-m-floating"; floatingOnly.className = "thread-floating"; document.body.append(floatingOnly);
    await mount(); await userEvent.click(screen.getByText("open R-1")); await userEvent.click(screen.getByText("jump"));
    await vi.waitFor(() => expect(threadOpen).toHaveBeenCalledWith("w1", "t-floating", "m-floating"));
    expect(scroll).not.toHaveBeenCalledWith("m-floating");
    floatingOnly.remove();
  });
  it("leaves an archived room for the next active workspace", async () => {
    replace.mockClear();
    vi.mocked(hub.listWorkspaces).mockResolvedValue([
      { id: "w-old", name: "Old", confidential: false, knowledgeLanguage: "follow", createdAt: "x", openQuestions: 0, archived: true },
      { id: "w2", name: "Next", confidential: false, knowledgeLanguage: "follow", createdAt: "y", openQuestions: 0, archived: false },
    ]);
    render(
      <I18nProvider>
        <WorkspaceShell routeId="w-old" />
      </I18nProvider>,
    );
    await act(async () => {});
    expect(replace).toHaveBeenCalledWith("/w/w2");
    expect(screen.queryByRole("heading", { name: "Old" })).toBeNull();
  });
  it("shows a room skeleton while the workspace list is still loading", async () => {
    localStorage.setItem("nema.locale", "en");
    let resolveList: (rows: WorkspaceView[]) => void = () => {};
    vi.mocked(hub.listWorkspaces).mockReturnValue(new Promise((resolve) => { resolveList = resolve; }));
    render(<I18nProvider><WorkspaceShell routeId={null} /></I18nProvider>);
    expect(await screen.findByRole("status", { name: "Loading…" })).toBeTruthy();
    expect(screen.queryByText("Loading…")).toBeNull();
    resolveList([]);
    // Said once, in the main column; the knowledge column only says what it will hold (#401).
    expect(await screen.findAllByText("No workspace yet. Create one in the sidebar to get started.")).toHaveLength(1);
    expect(within(document.querySelector(".know-col") as HTMLElement).getByText("Requirements, decisions and open questions from a workspace appear here.")).toBeTruthy();
  });

  it("opens a remembered workspace before the list returns", async () => {
    localStorage.setItem("nema.workspace", "ws_savedroom");
    let resolveList: (rows: WorkspaceView[]) => void = () => {};
    vi.mocked(hub.listWorkspaces).mockReturnValue(new Promise((resolve) => { resolveList = resolve; }));
    replace.mockClear();
    render(<I18nProvider><WorkspaceShell routeId={null} /></I18nProvider>);
    await act(async () => {});
    expect(replace).toHaveBeenCalledWith("/w/ws_savedroom");
    expect(document.cookie).toContain("nema_workspace=ws_savedroom");
    resolveList([]);
    await act(async () => {});
  });

  it("drops a remembered room that is gone and does not open it again", async () => {
    localStorage.setItem("nema.workspace", "ws_gone");
    document.cookie = "nema_workspace=ws_gone; Path=/";
    vi.mocked(hub.listWorkspaces).mockResolvedValue([]);
    replace.mockClear();
    render(<I18nProvider><WorkspaceShell routeId="ws_gone" /></I18nProvider>);
    await act(async () => {});
    expect(replace).toHaveBeenCalledWith("/");
    expect(localStorage.getItem("nema.workspace")).toBeNull();
    expect(document.cookie).not.toContain("nema_workspace=ws_gone");
    replace.mockClear();
    render(<I18nProvider><WorkspaceShell routeId={null} /></I18nProvider>);
    await act(async () => {});
    expect(replace).not.toHaveBeenCalledWith("/w/ws_gone");
  });

  it("opens model settings across the main area, not the knowledge column", async () => {
    vi.mocked(hub.listWorkspaces).mockResolvedValue([]);
    vi.stubGlobal("fetch", vi.fn<typeof fetch>().mockResolvedValue(new Response(JSON.stringify({
      config: { adapter: "codex-direct", authMode: "siwc", reasoningEffort: "medium" },
      auth: { mode: "siwc", credential: "siwc", state: "missing", adapter: "codex-direct" },
      tools: { claude: { available: false, tokenSaved: false }, github: { available: false, tokenSaved: false } },
    }), { status: 200, headers: { "content-type": "application/json" } })));
    localStorage.setItem("nema.locale", "en");
    render(<I18nProvider><WorkspaceShell routeId={null} /></I18nProvider>);
    const opener = await screen.findByRole("button", { name: "App settings" });
    await userEvent.click(opener);
    const panel = await screen.findByRole("tabpanel", { name: "Model" });
    expect(panel.closest(".app-settings")).toBeTruthy();
    expect(panel.closest(".know-col")).toBeNull();
    expect(panel.querySelector(".model-settings")?.getAttribute("role")).toBeNull();
    expect(screen.queryByRole("dialog", { name: "Model settings" })).toBeNull();
    for (const [id, name] of [["model", "Model"], ["plugins", "Plugins"], ["general", "General"], ["about", "About"]] as const) {
      expect(document.getElementById(`app-settings-panel-${id}`)).toBeTruthy();
      expect(screen.getByRole("tab", { name }).getAttribute("aria-controls")).toBe(`app-settings-panel-${id}`);
    }
    expect((screen.getByLabelText("Model provider") as HTMLSelectElement).value).toBe("chatgpt");
    const effort = screen.getByLabelText("Reasoning effort") as HTMLSelectElement;
    await userEvent.selectOptions(effort, "high");
    await userEvent.click(screen.getByRole("tab", { name: "Plugins" }));
    expect(screen.getAllByRole("tabpanel")).toHaveLength(1);
    expect(screen.queryByRole("combobox", { name: "Reasoning effort" })).toBeNull();
    expect((document.getElementById("app-settings-panel-model")?.querySelector("[aria-label='Reasoning effort']") as HTMLSelectElement).value).toBe("high");
    await userEvent.click(screen.getByRole("tab", { name: "Model" }));
    expect((screen.getByRole("combobox", { name: "Reasoning effort" }) as HTMLSelectElement).value).toBe("high");
    await userEvent.keyboard("{Escape}");
    expect(screen.queryByRole("tabpanel", { name: "Model" })).toBeNull();
    await vi.waitFor(() => expect(document.activeElement).toBe(opener));
  });
  it("refreshes the list when delete fails and shows the hub error", async () => {
    vi.mocked(hub.deleteWorkspace).mockRejectedValue(new HubError(500, "internal error"));
    await mount();
    const before = vi.mocked(hub.listWorkspaces).mock.calls.length;
    const alpha = screen.getByRole("button", { name: /Alpha/ });
    fireEvent(alpha, createEvent.contextMenu(alpha));
    await userEvent.click(screen.getByRole("menuitem", { name: "Delete" }));
    await userEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Delete" }));
    expect(vi.mocked(hub.listWorkspaces).mock.calls.length).toBeGreaterThan(before);
    expect(screen.getByRole("alert").textContent).toBe("internal error");
  });
  it("opens message search from the header icon", async () => {
    await mount();
    const search = screen.getByRole("button", { name: "Search messages" });
    expect(search.getAttribute("aria-expanded")).toBe("false");
    await userEvent.click(search);
    expect(search.getAttribute("aria-expanded")).toBe("true");
    await userEvent.click(search);
    expect(search.getAttribute("aria-expanded")).toBe("false");
  });
});

describe("WorkspaceShell first-run readiness (#302 tasks 9 and 10)", () => {
  const CONNECTED = { connected: true, daemonId: "dmn_1", connectionId: "c1" };
  const SIWC = { id: "acct_x", implicit: true, authMode: "siwc" as const };
  const answer = (state: string, reason?: string) => ({
    current: "codex-direct",
    runtimes: [{ runtime: "codex-direct", state, ...(reason ? { reason } : {}), account: SIWC }],
    checkedAt: "2026-11-29T00:00:00.000Z",
    daemon: { id: "dmn_1", connectionId: "c1", label: null },
    access: "full",
  }) as never;
  const on = (connectionId: string, reply: never) => ({ ...(reply as object), daemon: { id: "dmn_1", connectionId, label: null } }) as never;
  const card = () => screen.queryByRole("region", { name: "Agents on the machine running the daemon" });
  const banner = () => screen.queryByRole("status", { name: "Agent readiness" });
  const MARK = `nema.agentReadiness.firstReady:${encodeURIComponent("http://hub.test")}|usr_1`;
  const flush = () => act(async () => { for (let i = 0; i < 5; i++) await Promise.resolve(); });

  beforeEach(() => {
    localStorage.setItem("nema.locale", "en");
    vi.mocked(hub.getDaemonStatus).mockResolvedValue(CONNECTED);
  });

  it("puts the checklist next to the empty state only when there is no workspace, and drops it once one exists", async () => {
    vi.mocked(hub.listWorkspaces).mockResolvedValue([]);
    vi.mocked(hub.getAgentReadiness).mockResolvedValue(answer("not_signed_in"));
    render(<I18nProvider><WorkspaceShell routeId={null} /></I18nProvider>);
    await vi.waitFor(() => expect(card()).toBeTruthy());
    const main = document.querySelector("main.chat")!;
    expect(main.contains(card())).toBe(true);
    expect(within(main as HTMLElement).getByText("No workspace yet. Create one in the sidebar to get started.")).toBeTruthy();
    expect(document.querySelector(".know-col")!.contains(card())).toBe(false);
    await vi.waitFor(() => expect(within(card()!).getByText("nema auth login")).toBeTruthy());
    expect(banner()).toBeNull();

    // "Check again" bypasses the daemon's cache.
    vi.mocked(hub.getAgentReadiness).mockClear();
    await userEvent.click(within(card()!).getByRole("button", { name: "Check again" }));
    expect(hub.getAgentReadiness).toHaveBeenCalledWith(true);

    // Creating a workspace is never blocked, and the card goes once a workspace exists.
    const created = { id: "w9", name: "Nine", confidential: false, knowledgeLanguage: "follow", createdAt: "x", openQuestions: 0, archived: false } as const;
    vi.mocked(hub.createWorkspace).mockResolvedValue(created as never);
    vi.mocked(hub.listWorkspaces).mockResolvedValue([created]);
    await userEvent.click(screen.getByRole("button", { name: "+ New workspace" }));
    await userEvent.type(screen.getByRole("textbox", { name: "Workspace name" }), "Nine");
    const create = screen.getByRole("button", { name: "Create workspace" }) as HTMLButtonElement;
    expect(create.disabled).toBe(false);
    await userEvent.click(create);
    await vi.waitFor(() => expect(card()).toBeNull());
  });

  it.each([
    ["offline", { connected: false, daemonId: null, connectionId: null }],
    ["unconfirmed", { connected: true, daemonId: null, connectionId: null }],
    ["connected", CONNECTED],
  ])("keeps 'create workspace' usable with the card in the %s state", async (_name, status) => {
    vi.mocked(hub.listWorkspaces).mockResolvedValue([]);
    vi.mocked(hub.getDaemonStatus).mockResolvedValue(status);
    vi.mocked(hub.getAgentReadiness).mockResolvedValue(answer("not_signed_in"));
    render(<I18nProvider><WorkspaceShell routeId={null} /></I18nProvider>);
    await vi.waitFor(() => expect(card()).toBeTruthy());
    await userEvent.click(screen.getByRole("button", { name: "+ New workspace" }));
    await userEvent.type(screen.getByRole("textbox", { name: "Workspace name" }), "x");
    expect((screen.getByRole("button", { name: "Create workspace" }) as HTMLButtonElement).disabled).toBe(false);
  });

  it("an unconfirmed daemon identity reads 'connection status unknown' and writes no mark (D-6)", async () => {
    vi.mocked(hub.listWorkspaces).mockResolvedValue([]);
    vi.mocked(hub.getDaemonStatus).mockResolvedValue({ connected: true, daemonId: null, connectionId: null });
    vi.mocked(hub.getAgentReadiness).mockResolvedValue(answer("configured"));
    render(<I18nProvider><WorkspaceShell routeId={null} /></I18nProvider>);
    await vi.waitFor(() => expect(card()).toBeTruthy());
    await flush();
    expect(within(card()!).getByText(/Connection status unknown/)).toBeTruthy();
    expect(within(card()!).queryByText(/Configured/)).toBeNull();
    expect(localStorage.getItem(MARK)).toBeNull();
  });

  it("shows the banner in a workspace for needs_setup, and not while the daemon is offline", async () => {
    vi.mocked(hub.getAgentReadiness).mockResolvedValue(answer("not_signed_in"));
    await mount();
    await vi.waitFor(() => expect(banner()).toBeTruthy());
    expect(card()).toBeNull();
    await act(async () => hubHandlers.onEvent!({ type: "daemon.status", connected: false, daemonId: null, connectionId: null }));
    expect(banner()).toBeNull();
  });

  it("a dismissed triple stays hidden; a state change without a reason code shows it again", async () => {
    vi.mocked(hub.getAgentReadiness).mockResolvedValue(answer("not_signed_in"));
    await mount();
    await vi.waitFor(() => expect(banner()).toBeTruthy());
    await userEvent.click(within(banner()!).getByRole("button", { name: "Dismiss" }));
    expect(banner()).toBeNull();

    // The same triple again, from a fresh check after a reconnect: still hidden.
    vi.mocked(hub.getAgentReadiness).mockResolvedValue(on("c2", answer("not_signed_in")));
    await act(async () => hubHandlers.onEvent!({ type: "daemon.status", connected: true, daemonId: "dmn_1", connectionId: "c2" }));
    await flush();
    expect(hub.getAgentReadiness).toHaveBeenLastCalledWith(false);
    expect(banner()).toBeNull();

    // Another state, no reason code on either side: the triple changed, so it shows once more.
    vi.mocked(hub.getAgentReadiness).mockResolvedValue(on("c3", answer("credential_unusable")));
    await act(async () => hubHandlers.onEvent!({ type: "daemon.status", connected: true, daemonId: "dmn_1", connectionId: "c3" }));
    await vi.waitFor(() => expect(banner()).toBeTruthy());
  });

  it("goes away on ready and writes the first-run mark only after a confirming snapshot (task 6 invariant)", async () => {
    vi.mocked(hub.getAgentReadiness).mockResolvedValue(answer("not_signed_in"));
    await mount();
    await vi.waitFor(() => expect(banner()).toBeTruthy());
    expect(localStorage.getItem(MARK)).toBeNull();

    // A ready reply on c2 whose follow-up snapshot still names c1 (a pushed event alone is never enough): no mark.
    vi.mocked(hub.getAgentReadiness).mockResolvedValue(on("c2", answer("configured")));
    await act(async () => hubHandlers.onEvent!({ type: "daemon.status", connected: true, daemonId: "dmn_1", connectionId: "c2" }));
    await flush();
    expect(banner()).toBeNull();
    expect(localStorage.getItem(MARK)).toBeNull();

    // Ready on c3, confirmed by a snapshot of the same daemon and connection: the banner retires for good.
    vi.mocked(hub.getDaemonStatus).mockResolvedValue({ connected: true, daemonId: "dmn_1", connectionId: "c3" });
    vi.mocked(hub.getAgentReadiness).mockResolvedValue(on("c3", answer("configured")));
    await act(async () => hubHandlers.onEvent!({ type: "daemon.status", connected: true, daemonId: "dmn_1", connectionId: "c3" }));
    await vi.waitFor(() => expect(localStorage.getItem(MARK)).not.toBeNull());
    expect(banner()).toBeNull();

    // A later regression does not bring it back.
    vi.mocked(hub.getAgentReadiness).mockResolvedValue(on("c4", answer("not_signed_in")));
    await act(async () => hubHandlers.onEvent!({ type: "daemon.status", connected: true, daemonId: "dmn_1", connectionId: "c4" }));
    await flush();
    expect(banner()).toBeNull();
  });
});

describe("WorkspaceShell narrow layout (#400)", () => {
  const narrowAt = (matches: boolean) => {
    const listeners = new Set<() => void>();
    const mq = { matches, addEventListener: (_: string, f: () => void) => listeners.add(f), removeEventListener: (_: string, f: () => void) => listeners.delete(f) };
    vi.stubGlobal("matchMedia", vi.fn(() => mq));
    return (next: boolean) => act(() => { mq.matches = next; listeners.forEach((f) => f()); });
  };
  beforeEach(() => localStorage.setItem("nema.locale", "en"));
  afterEach(() => vi.unstubAllGlobals());

  it("opens the workspace drawer with focus inside, closes on Escape, and returns focus", async () => {
    narrowAt(true);
    await mount();
    const side = document.querySelector(".side-col") as HTMLElement;
    expect(side.hasAttribute("inert")).toBe(true);
    const toggle = screen.getByRole("button", { name: "Show workspace list" });
    await userEvent.click(toggle);
    const dialog = screen.getByRole("dialog", { name: "Workspace list" });
    expect(dialog).toBe(side);
    expect(side.hasAttribute("inert")).toBe(false);
    expect(document.activeElement).toBe(side);
    expect(document.querySelector("main.chat")!.hasAttribute("inert")).toBe(true);
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    fireEvent.keyDown(side, { key: "Escape" });
    await act(async () => {});
    expect(side.hasAttribute("inert")).toBe(true);
    expect(document.querySelector("main.chat")!.hasAttribute("inert")).toBe(false);
    expect(document.activeElement).toBe(toggle);
  });

  it("opens the knowledge drawer, closes it from the scrim, and drops drawers when the window widens", async () => {
    const widen = narrowAt(true);
    await mount();
    await userEvent.click(screen.getByRole("button", { name: "Show knowledge panel" }));
    expect(screen.getByRole("dialog", { name: "Knowledge panel" })).toBe(document.querySelector(".know-col"));
    await userEvent.click(document.querySelector(".drawer-scrim") as HTMLElement);
    expect(document.querySelector(".drawer-scrim")).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "Show knowledge panel" }));
    widen(false);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.querySelector(".know-col")!.hasAttribute("inert")).toBe(false);
    expect(document.querySelector("main.chat")!.hasAttribute("inert")).toBe(false);
  });

  it("keeps the desktop columns when the window is wide", async () => {
    narrowAt(false);
    await mount();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.querySelector(".side-col")!.hasAttribute("inert")).toBe(false);
  });

  it("shows workspace settings in the knowledge drawer, and keeps them on reopening", async () => {
    narrowAt(true);
    await mount();
    await userEvent.click(screen.getByRole("button", { name: "Settings" }));
    expect(screen.getByRole("dialog", { name: "Knowledge panel" }).classList.contains("is-drawer-open")).toBe(true);
    expect(await screen.findByText("workspace settings")).toBeTruthy();
    fireEvent.keyDown(document.querySelector(".know-col")!, { key: "Escape" });
    await act(async () => {});
    expect(document.querySelector(".know-col")!.classList.contains("is-drawer-open")).toBe(false);
    await userEvent.click(screen.getByRole("button", { name: "Settings" }));
    expect(document.querySelector(".know-col")!.classList.contains("is-drawer-open")).toBe(true);
    expect(screen.getByText("workspace settings")).toBeTruthy();
  });

  it("closes the drawer for App settings, and returns focus to the button that opened the drawer", async () => {
    narrowAt(true);
    await mount();
    const toggle = screen.getByRole("button", { name: "Show workspace list" });
    await userEvent.click(toggle);
    await userEvent.click(screen.getByRole("button", { name: "App settings" }));
    expect(document.querySelector(".drawer-scrim")).toBeNull();
    expect(document.querySelector(".side-col")!.classList.contains("is-drawer-open")).toBe(false);
    await vi.waitFor(() => expect(document.activeElement).toBe(screen.getByRole("tab", { name: "Model" })));
    await userEvent.keyboard("{Escape}");
    expect(document.querySelector(".app-settings")).toBeNull();
    await vi.waitFor(() => expect(document.activeElement).toBe(toggle));
  });

  it.each([true, false])("uncovers a thread opened from the workspace list (narrow: %s)", async (isNarrow) => {
    narrowAt(isNarrow);
    vi.mocked(hub.listWorkspaces).mockResolvedValue([{ id: "w1", name: "Alpha", confidential: false, knowledgeLanguage: "follow", createdAt: "x", openQuestions: 0, archived: false, attention: 1 }]);
    await mount();
    await userEvent.click(screen.getByRole("button", { name: isNarrow ? "Show workspace list" : "App settings" }));
    await userEvent.click(document.querySelector(".attention-badge")!);
    expect(threadOpen).toHaveBeenCalledWith("w1", "m_1");
    expect(document.querySelector(".drawer-scrim, .app-settings")).toBeNull();
  });

  it("keeps focus in the knowledge drawer when an entry replaces the list", async () => {
    narrowAt(true);
    await mount();
    await userEvent.click(screen.getByRole("button", { name: "Show knowledge panel" }));
    await userEvent.click(screen.getByText("open R-1"));
    const column = document.querySelector(".know-col")!;
    expect(column.contains(document.activeElement)).toBe(true);
    await screen.findByText("jump");
    await userEvent.keyboard("{Escape}"); // closes the entry, not the drawer (#443)
    expect(screen.queryByText("jump")).toBeNull();
    expect(column.classList.contains("is-drawer-open")).toBe(true);
  });

  it("closes the knowledge drawer to jump to a message", async () => {
    narrowAt(true);
    vi.mocked(hub.getMessage).mockRejectedValue(new Error("offline"));
    await mount();
    await userEvent.click(screen.getByRole("button", { name: "Show knowledge panel" }));
    await userEvent.click(screen.getByText("open R-1"));
    await userEvent.click(await screen.findByText("jump"));
    expect(document.querySelector(".know-col")!.classList.contains("is-drawer-open")).toBe(false);
    expect(document.querySelector("main.chat")!.hasAttribute("inert")).toBe(false);
  });
});
