import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createRef } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ARCHITECTURE_DIAGRAM_MARKER } from "@nema/shared";
import { Chat, type ChatHandle } from "@/components/Chat";
import { I18nProvider, LOCALE_STORAGE_KEY } from "@/lib/i18n";
import { formatTime } from "@/lib/format";
import * as hub from "@/lib/hub";
import type { Message } from "@/lib/types";
import { stubResizeObserver } from "./stubResizeObserver";

vi.mock("@/lib/format", { spy: true });
vi.mock("@/lib/hub", () => ({
  listMessages: vi.fn(),
  postMessage: vi.fn(),
  getActiveTask: vi.fn(),
  getEntry: vi.fn(),
  editMessage: vi.fn(),
  listMessageVersions: vi.fn(),
  searchMessages: vi.fn(),
  listThreads: vi.fn(),
  createThread: vi.fn(),
  getMessage: vi.fn(),
  cancelTask: vi.fn(),
  attachmentCapabilities: vi.fn(),
  uploadAttachment: vi.fn(),
  HubError: class HubError extends Error {
    status: number;
    constructor(status: number, message: string) {
      super(message);
      this.status = status;
    }
  },
}));
const running = { id: "t1", workspaceId: "w1", messageId: "a", status: "running" as const, error: null, threadId: null };

const m = (id: string, content: string, role: Message["role"] = "user"): Message => ({
  id, workspaceId: "w1", role, content, meta: null, taskId: null, createdAt: "2026-10-21T14:00:00Z", editedAt: null, threadId: null, seq: 1,
});

beforeEach(() => {
  vi.mocked(hub.listMessages).mockResolvedValue([m("a", "hello")]);
  vi.mocked(hub.getActiveTask).mockResolvedValue({ running: null });
  vi.mocked(hub.listThreads).mockResolvedValue([]);
  vi.mocked(hub.attachmentCapabilities).mockResolvedValue(null);
});

const mount = async (connected: boolean, extra: { searchOpen?: boolean } = {}) => {
  const ref = createRef<ChatHandle>();
  render(
    <I18nProvider>
      <Chat ref={ref} workspaceId="w1" connected={connected} searchOpen={extra.searchOpen} />
    </I18nProvider>,
  );
  await act(async () => {});
  return ref;
};

describe("Chat", () => {
  it("shows main-chat messages that arrived without a thread id", async () => {
    const legacy = m("old", "still here");
    delete (legacy as { threadId?: string | null }).threadId;
    vi.mocked(hub.listMessages).mockResolvedValue([legacy]);
    await mount(true);
    expect(await screen.findByText("still here")).toBeTruthy();
  });
  it("keeps workspace thread replies out of the main conversation", async () => {
    const ref = await mount(true);
    act(() => ref.current!.handleEvent({ type: "message.created", message: { ...m("reply", "thread-only text", "agent"), threadId: "anchor" } }));
    expect(screen.queryByText("thread-only text")).toBeNull();
  });
  it("renders a thread row with unread count under the anchor and opens it", async () => {
    const onOpenThread = vi.fn();
    vi.mocked(hub.listMessages).mockResolvedValue([m("anchor", "question", "agent")]);
    vi.mocked(hub.listThreads).mockResolvedValue([{ id: "anchor", workspaceId: "w1", title: "Follow up", openedBy: "user", replyCount: 3, unread: 2, lastReplyAt: "2026-10-21T14:00:00Z", createdAt: "2026-10-21T13:00:00Z" }]);
    render(<I18nProvider><Chat workspaceId="w1" onOpenThread={onOpenThread} /></I18nProvider>);
    const row = await screen.findByRole("button", { name: /Follow up/ });
    expect(row.textContent).toContain("2");
    await userEvent.click(row);
    expect(onOpenThread).toHaveBeenCalledWith("anchor");
  });
  it("has no answer box in the main chat", async () => {
    vi.mocked(hub.listMessages).mockResolvedValue([{ ...m("q", "question", "agent"), meta: { changes: [], askedQuestion: { id: "Q-1", title: "Need answer", body: "Details" } } }]);
    await mount(true);
    expect(await screen.findByText("Question · Q-1")).toBeTruthy();
    expect(screen.queryByRole("textbox", { name: "Answer Q-1" })).toBeNull();
  });
  it("/thread text creates a thread and opens it", async () => {
    const thread = { id: "new-anchor", workspaceId: "w1", title: "Need more context", openedBy: "user" as const, replyCount: 0, unread: 0, lastReplyAt: null, createdAt: "2026-10-21T00:00:00Z" };
    vi.mocked(hub.createThread).mockResolvedValue({ message: m("new-anchor", "Need more context"), thread, task: { id: "task", workspaceId: "w1", messageId: "new-anchor", status: "queued", error: null, threadId: "new-anchor" } });
    const onOpenThread = vi.fn();
    render(<I18nProvider><Chat workspaceId="w1" onOpenThread={onOpenThread} /></I18nProvider>);
    const box = screen.getAllByRole("textbox").at(-1)!;
    await userEvent.type(box, "/thr");
    await userEvent.click(screen.getByRole("option", { name: /thread/i }));
    await userEvent.type(box, "Need more context{Shift>}{Enter}{/Shift}");
    expect(hub.createThread).toHaveBeenCalledWith("w1", "Need more context", undefined, [], []);
    expect(onOpenThread).toHaveBeenCalledWith("new-anchor");
  });
  it("shows the offline banner only when disconnected", async () => {
    await mount(false);
    expect(screen.getByRole("status").textContent).toContain("nema daemon");
  });
  it("hides the banner when connected", async () => {
    await mount(true);
    expect(screen.queryByRole("status")).toBeNull();
  });
  it("shows why a queued task waits, and clears it once the task runs", async () => {
    const ref = await mount(true);
    act(() => ref.current!.handleEvent({ type: "task.updated", task: { id: "t2", workspaceId: "w1", messageId: "a", threadId: null, status: "queued", error: null, waitingReason: { kind: "repo-not-held", missingRepos: ["Widget"] } } }));
    expect(screen.getByText("Waiting for a daemon that holds Widget")).toBeTruthy();
    act(() => ref.current!.handleEvent({ type: "task.updated", task: { id: "t2", workspaceId: "w1", messageId: "a", threadId: null, status: "running", error: null } }));
    expect(screen.queryByText("Waiting for a daemon that holds Widget")).toBeNull();
  });
  it("shows the waiting row again when a running task is requeued", async () => {
    const ref = await mount(true);
    act(() => ref.current!.handleEvent({ type: "task.updated", task: { id: "t2", workspaceId: "w1", messageId: "a", threadId: null, status: "running", error: null } }));
    expect(screen.getByText("Organizing")).toBeTruthy();
    act(() => ref.current!.handleEvent({ type: "task.updated", task: { id: "t2", workspaceId: "w1", messageId: "a", threadId: null, status: "queued", error: null, waitingReason: { kind: "repo-not-held", missingRepos: ["Widget"] } } }));
    expect(screen.queryByText("Organizing")).toBeNull();
    expect(screen.getByText("Waiting for a daemon that holds Widget")).toBeTruthy();
  });
  it.each([
    ["succeeds", { status: "done" as const, error: null }],
    ["is stopped", { status: "failed" as const, error: "stopped" }],
  ])("does not announce a requeued task as finished until it runs again and %s", async (_end, end) => {
    const ref = await mount(true);
    const region = document.querySelector('.visually-hidden[aria-live="polite"]')!;
    const update = (change: object) => act(async () => ref.current!.handleEvent({ type: "task.updated", task: { ...running, ...change } }));
    await update({});
    expect(region.textContent).toBe("Nema started working");
    await update({ status: "queued" });
    expect(region.textContent).toBe("");
    await update({});
    expect(region.textContent).toBe("Nema started working");
    await update(end);
    expect(region.textContent).toBe("Nema finished working");
  });
  it("clears the waiting row when a queued task fails without ever running", async () => {
    const ref = await mount(true);
    act(() => ref.current!.handleEvent({ type: "task.updated", task: { id: "t2", workspaceId: "w1", messageId: "a", threadId: null, status: "queued", error: null, waitingReason: { kind: "repo-not-held", missingRepos: ["Widget"] } } }));
    expect(screen.getByText("Waiting for a daemon that holds Widget")).toBeTruthy();
    act(() => ref.current!.handleEvent({ type: "task.updated", task: { id: "t2", workspaceId: "w1", messageId: "a", threadId: null, status: "failed", error: "prompt build failed" } }));
    expect(screen.queryByText("Waiting for a daemon that holds Widget")).toBeNull();
  });
  describe("stopping a task (#396)", () => {
    const coded = (code: string) => Object.assign(new hub.HubError(409, code), { code });
    beforeEach(() => vi.mocked(hub.cancelTask).mockReset().mockResolvedValue({ task: null }));

    it("stops the running task from the keyboard and shows the stopped notice", async () => {
      const ref = await mount(true);
      act(() => ref.current!.handleEvent({ type: "task.updated", task: running }));
      const stop = screen.getByRole("button", { name: "Stop the current task" });
      stop.focus();
      await userEvent.keyboard("{Enter}");
      expect(hub.cancelTask).toHaveBeenCalledWith("w1", "t1");
      expect((screen.getByRole("button", { name: "Stopping…" }) as HTMLButtonElement).disabled).toBe(true);
      act(() => {
        ref.current!.handleEvent({ type: "message.created", message: { ...m("s", "The task was stopped before it finished.", "system"), taskId: "t1", meta: { notice: { code: "task.cancelled" } } } });
        ref.current!.handleEvent({ type: "task.updated", task: { ...running, status: "failed", error: "stopped" } });
      });
      expect(screen.queryByRole("button", { name: /Stop/ })).toBeNull();
      expect(screen.getByText("The task was stopped before it finished.")).toBeTruthy();
    });
    const queued = { ...running, status: "queued" as const, waitingReason: { kind: "no-daemon-online" as const } };
    it("cancels the main chat's queued task, not a thread's, and clears its row without an event", async () => {
      vi.mocked(hub.cancelTask).mockResolvedValue({ task: { ...running, status: "failed", error: "stopped" } });
      const ref = await mount(true);
      act(() => {
        ref.current!.handleEvent({ type: "task.updated", task: queued });
        ref.current!.handleEvent({ type: "task.updated", task: { ...queued, id: "t2", threadId: "anchor" } });
      });
      await userEvent.click(screen.getByRole("button", { name: /^Cancel: / }));
      expect(vi.mocked(hub.cancelTask).mock.calls).toEqual([["w1", "t1"]]);
      expect(screen.queryByText("Waiting for a daemon to come online")).toBeNull();
    });
    it("lists several tasks behind a running one after a reload and cancels the chosen one, never a thread's", async () => {
      const behind = (id: string, messageId: string, threadId: string | null = null) => ({ ...running, id, messageId, threadId, status: "queued" as const });
      vi.mocked(hub.listMessages).mockResolvedValue([m("a", "run"), m("b", "second"), m("c", "third")]);
      vi.mocked(hub.getActiveTask).mockResolvedValueOnce({ running, queued: [behind("t2", "b"), behind("t3", "c"), behind("t4", "x", "anchor")] });
      vi.mocked(hub.cancelTask).mockResolvedValue({ task: { ...behind("t3", "c"), status: "failed" } });
      await mount(true);
      expect(screen.getByText("Organizing")).toBeTruthy();
      expect(screen.getAllByText("Queued")).toHaveLength(2);
      await userEvent.click(screen.getByRole("button", { name: "Cancel: third" }));
      expect(vi.mocked(hub.cancelTask).mock.calls).toEqual([["w1", "t3"]]);
      expect(screen.getAllByText("Queued")).toHaveLength(1);
      expect(screen.queryByText("third", { selector: ".queued-text" })).toBeNull();
      expect(screen.getByText("second", { selector: ".queued-text" })).toBeTruthy();
    });
    type Active = Awaited<ReturnType<typeof hub.getActiveTask>>;
    /** The next snapshot request waits until the returned function answers it. */
    const holdSnapshot = () => {
      let answer!: (value: Active) => void;
      vi.mocked(hub.getActiveTask).mockReturnValueOnce(new Promise((resolve) => { answer = resolve; }));
      return (value: Active) => act(async () => answer(value));
    };
    it("keeps the hub's order when queued tasks change while the snapshot loads", async () => {
      vi.mocked(hub.listMessages).mockResolvedValue([m("a", "first"), m("b", "second"), m("c", "third"), m("d", "fourth")]);
      const answer = holdSnapshot();
      const ref = await mount(true);
      const [second, third, fourth] = ["b", "c", "d"].map((id) => ({ ...queued, id, messageId: id }));
      act(() => {
        ref.current!.handleEvent({ type: "task.updated", task: fourth! });
        ref.current!.handleEvent({ type: "task.updated", task: queued });
        ref.current!.handleEvent({ type: "task.updated", task: { ...third!, status: "failed" } });
      });
      await answer({ running: null, queued: [{ ...queued, waitingReason: undefined }, second!, third!] });
      expect([...document.querySelectorAll(".queued-text")].map((el) => el.textContent)).toEqual(["first", "second", "fourth"]);
      expect(screen.queryByText("Queued")).toBeNull();
    });
    it("offers to cancel again when a snapshot shows that a stopped task was requeued", async () => {
      vi.mocked(hub.getActiveTask).mockResolvedValueOnce({ running });
      const ref = await mount(true);
      await userEvent.click(screen.getByRole("button", { name: "Stop the current task" }));
      expect(screen.getByRole("button", { name: "Stopping…" })).toBeTruthy();
      vi.mocked(hub.getActiveTask).mockResolvedValueOnce({ running: null, queued: [queued] });
      await act(async () => ref.current!.resync());
      expect(screen.getByRole("button", { name: /^Cancel: / })).toBeTruthy();
    });
    it("keeps a stop pending when the snapshot is older than its answer", async () => {
      let accept!: (value: { task: null }) => void;
      vi.mocked(hub.cancelTask).mockReturnValue(new Promise((resolve) => { accept = resolve; }));
      vi.mocked(hub.getActiveTask).mockResolvedValueOnce({ running: null, queued: [queued] });
      const ref = await mount(true);
      await userEvent.click(screen.getByRole("button", { name: /^Cancel: / }));
      vi.mocked(hub.getActiveTask).mockResolvedValueOnce({ running: null, queued: [queued] });
      await act(async () => ref.current!.resync());
      expect(screen.getByRole("button", { name: "Stopping…" })).toBeTruthy();
      const answer = holdSnapshot();
      act(() => ref.current!.resync());
      await act(async () => accept({ task: null }));
      await answer({ running: null, queued: [queued] });
      expect(screen.getByRole("button", { name: "Stopping…" })).toBeTruthy();
    });
    it.each([["once when a task is queued", true, 2], ["not at all when none is", false, 1]])("after a daemon change during the first snapshot, reloads %s", async (_name, waits, calls) => {
      vi.mocked(hub.getActiveTask).mockClear();
      const answer = holdSnapshot();
      const ref = await mount(true);
      act(() => {
        ref.current!.handleEvent({ type: "daemon.status", connected: true });
        ref.current!.handleEvent({ type: "daemon.status", connected: false });
      });
      vi.mocked(hub.getActiveTask).mockResolvedValue({ running: null, queued: waits ? [queued] : [] });
      await answer({ running: null, queued: waits ? [{ ...queued, waitingReason: undefined }] : [] });
      expect(hub.getActiveTask).toHaveBeenCalledTimes(calls);
      expect(screen.queryAllByText("Waiting for a daemon to come online")).toHaveLength(waits ? 1 : 0);
    });
    it("reloads the reason when the daemon goes, and keeps a task that started meanwhile out of the queue", async () => {
      const ref = await mount(true);
      const plain = { ...queued, waitingReason: undefined };
      vi.mocked(hub.getActiveTask).mockResolvedValue({ running: null, queued: [plain] });
      await act(async () => ref.current!.handleEvent({ type: "task.updated", task: plain }));
      expect(screen.getByText("Queued")).toBeTruthy();
      vi.mocked(hub.getActiveTask).mockResolvedValue({ running: null, queued: [queued] });
      await act(async () => ref.current!.handleEvent({ type: "daemon.status", connected: false }));
      expect(screen.getByText("Waiting for a daemon to come online")).toBeTruthy();
      await act(async () => {
        ref.current!.handleEvent({ type: "daemon.status", connected: true });
        ref.current!.handleEvent({ type: "task.updated", task: running });
      });
      expect(screen.getByText("Organizing")).toBeTruthy();
      expect(screen.queryByRole("button", { name: /^Cancel: / })).toBeNull();
    });
    it("keeps cancelling a queued task that starts during the retry, until it ends or is queued again", async () => {
      vi.mocked(hub.cancelTask).mockRejectedValueOnce(coded("task.not-cancellable")).mockResolvedValue({ task: running });
      const ref = await mount(true);
      act(() => ref.current!.handleEvent({ type: "task.updated", task: queued }));
      await userEvent.click(screen.getByRole("button", { name: /^Cancel: / }));
      act(() => ref.current!.handleEvent({ type: "task.updated", task: running }));
      expect(screen.getByText("Organizing")).toBeTruthy();
      await waitFor(() => expect(hub.cancelTask).toHaveBeenCalledTimes(2));
      await act(async () => {});
      expect(screen.getByRole("button", { name: "Stopping…" })).toBeTruthy();
      act(() => ref.current!.handleEvent({ type: "task.updated", task: queued }));
      expect(screen.getByRole("button", { name: /^Cancel: / })).toBeTruthy();
    });
    it("tries again while a just-claimed task is not cancellable yet", async () => {
      vi.mocked(hub.cancelTask).mockRejectedValueOnce(coded("task.not-cancellable"));
      const ref = await mount(true);
      act(() => ref.current!.handleEvent({ type: "task.updated", task: running }));
      await userEvent.click(screen.getByRole("button", { name: "Stop the current task" }));
      await waitFor(() => expect(hub.cancelTask).toHaveBeenCalledTimes(2));
      expect(screen.getByRole("button", { name: "Stopping…" })).toBeTruthy();
      expect(screen.queryByRole("alert")).toBeNull();
    });
    it("tells the user to upgrade a hub that cannot cancel, and the button works again (#445)", async () => {
      vi.mocked(hub.cancelTask).mockRejectedValueOnce(coded("hub.outdated"));
      const ref = await mount(true);
      act(() => ref.current!.handleEvent({ type: "task.updated", task: queued }));
      await userEvent.click(screen.getByRole("button", { name: /^Cancel: / }));
      expect((await screen.findByRole("alert")).textContent).toBe("The hub is too old for this action. Upgrade the hub.");
      await userEvent.click(screen.getByRole("button", { name: /^Cancel: / }));
      expect(hub.cancelTask).toHaveBeenCalledTimes(2);
    });
    it("tells the user to update an older daemon that cannot stop tasks", async () => {
      vi.mocked(hub.cancelTask).mockRejectedValueOnce(coded("daemon.no-cancel"));
      const ref = await mount(true);
      act(() => ref.current!.handleEvent({ type: "task.updated", task: running }));
      await userEvent.click(screen.getByRole("button", { name: "Stop the current task" }));
      expect((await screen.findByRole("alert")).textContent).toBe("The connected daemon cannot stop a running task. Upgrade the CLI.");
      expect(screen.getByRole("button", { name: "Stop the current task" })).toBeTruthy();
    });
  });
  it("shows an index line until that index finishes", async () => {
    const ref = await mount(true);
    act(() => ref.current!.handleEvent({ type: "repo.index", repoId: "r1", label: "API", status: "running" }));
    expect(screen.getByText("Indexing API")).toBeTruthy();
    act(() => ref.current!.handleEvent({ type: "repo.index", repoId: "r1", label: "API", status: "done" }));
    expect(screen.queryByText("Indexing API")).toBeNull();
  });
  it("names architecture drawing until the agent reports progress", async () => {
    const ref = await mount(true);
    const diagram = {
      ...m("s", "为仓库 API（repo_abcDeF0_-123）画架构图：用 code__ 函数读代码，用 diagram__save 保存，type 为 architecture。", "system"),
      meta: { notice: { code: "system.task.diagram", params: { label: "API", repoId: "repo_abcDeF0_-123" } } },
    };
    act(() => ref.current!.handleEvent({ type: "message.created", message: diagram }));
    expect(screen.getByText("Task instruction")).toBeTruthy();
    const repository = within(screen.getByRole("group", { name: "Repository" }));
    expect(repository.getByText("API")).toBeTruthy();
    expect(repository.getByText("repo_abcDeF0_-123")).toBeTruthy();
    act(() => ref.current!.handleEvent({ type: "task.updated", task: { id: "t9", workspaceId: "w1", messageId: "s", status: "running", error: null, threadId: null } }));
    expect(screen.getByText("Drawing the architecture diagram")).toBeTruthy();
    act(() => ref.current!.handleEvent({ type: "task.progress", taskId: "t9", text: "reading src", threadId: null }));
    expect(screen.getByText(/reading src/)).toBeTruthy();
  });
  it("labels a running system task by its notice code, not by the instruction text (#299 batch 2)", async () => {
    const ref = await mount(true);
    // Any text: the code decides.
    const coded = { ...m("s1", "Repo API: draw it", "system"), meta: { notice: { code: "system.task.diagram", params: { label: "API", repoId: "repo_x" } } } };
    act(() => ref.current!.handleEvent({ type: "message.created", message: coded }));
    act(() => ref.current!.handleEvent({ type: "task.updated", task: { id: "t1", workspaceId: "w1", messageId: "s1", status: "running", error: null, threadId: null } }));
    expect(screen.getByText("Drawing the architecture diagram")).toBeTruthy();
    act(() => ref.current!.handleEvent({ type: "task.updated", task: { id: "t1", workspaceId: "w1", messageId: "s1", status: "done", error: null, threadId: null } }));
    // A message stored before the notice change has no notice (D3): the marker phrase still labels it.
    act(() => ref.current!.handleEvent({ type: "message.created", message: m("s2", `Repo API: ${ARCHITECTURE_DIAGRAM_MARKER}`, "system") }));
    act(() => ref.current!.handleEvent({ type: "task.updated", task: { id: "t2", workspaceId: "w1", messageId: "s2", status: "running", error: null, threadId: null } }));
    expect(screen.getByText("Drawing the architecture diagram")).toBeTruthy();
    act(() => ref.current!.handleEvent({ type: "task.updated", task: { id: "t2", workspaceId: "w1", messageId: "s2", status: "done", error: null, threadId: null } }));
    // But a message whose notice names another task is not a diagram task, marker phrase or not.
    const update = { ...m("s3", `Repo API: ${ARCHITECTURE_DIAGRAM_MARKER}`, "system"), meta: { notice: { code: "system.task.diagramUpdate", params: { id: "G-1" } } } };
    act(() => ref.current!.handleEvent({ type: "message.created", message: update }));
    act(() => ref.current!.handleEvent({ type: "task.updated", task: { id: "t3", workspaceId: "w1", messageId: "s3", status: "running", error: null, threadId: null } }));
    expect(screen.queryByText("Drawing the architecture diagram")).toBeNull();
  });
  it("shows progress for a running task and refetches on resync", async () => {
    const ref = await mount(true);
    act(() => ref.current!.handleEvent({ type: "task.updated", task: { id: "t1", workspaceId: "w1", messageId: "a", status: "running", error: null, threadId: null } }));
    act(() => ref.current!.handleEvent({ type: "task.progress", taskId: "t1", text: "更新 R-7", threadId: null }));
    expect(screen.getByText(/更新 R-7/)).toBeTruthy();
    const n = vi.mocked(hub.listMessages).mock.calls.length;
    const threadN = vi.mocked(hub.listThreads).mock.calls.length;
    await act(async () => ref.current!.resync());
    expect(vi.mocked(hub.listMessages).mock.calls.length).toBe(n + 1);
    expect(vi.mocked(hub.listThreads).mock.calls.length).toBe(threadN + 1);
  });
  describe("follows new content only from the bottom (#394)", () => {
    afterEach(() => vi.unstubAllGlobals());
    /** jsdom does no layout: give the stream a 1000px body in a 200px window, and scroll there from its end. */
    const fakeStream = (top: number) => {
      const el = document.querySelector<HTMLElement>(".stream")!;
      let scrollTop = 800;
      Object.defineProperty(el, "scrollHeight", { configurable: true, get: () => 1000 });
      Object.defineProperty(el, "clientHeight", { configurable: true, get: () => 200 });
      Object.defineProperty(el, "scrollTop", { configurable: true, get: () => scrollTop, set: (v: number) => { scrollTop = Math.min(v, 800); } });
      fireEvent.scroll(el);
      el.scrollTop = top;
      fireEvent.scroll(el);
      return el;
    };
    const newMessages = () => screen.queryByRole("button", { name: "New messages ↓" });

    it("keeps the position while scrolled up and offers a jump back", async () => {
      const ref = await mount(true);
      const el = fakeStream(100);
      act(() => ref.current!.handleEvent({ type: "message.created", message: m("b", "new one", "agent") }));
      expect(el.scrollTop).toBe(100);
      act(() => ref.current!.handleEvent({ type: "task.updated", task: running }));
      act(() => ref.current!.handleEvent({ type: "task.progress", taskId: "t1", text: "step", threadId: null }));
      expect(el.scrollTop).toBe(100);
      await userEvent.click(newMessages()!);
      expect(el.scrollTop).toBe(800);
      expect(newMessages()).toBeNull();
    });
    it("follows new messages and progress at the bottom", async () => {
      const ref = await mount(true);
      const el = fakeStream(750);
      act(() => ref.current!.handleEvent({ type: "message.created", message: m("b", "new one", "agent") }));
      expect(el.scrollTop).toBe(800);
      el.scrollTop = 780;
      act(() => ref.current!.handleEvent({ type: "task.updated", task: running }));
      expect(el.scrollTop).toBe(800);
      expect(newMessages()).toBeNull();
    });
    it("shows the answer while it is written, once, until the reply takes its place (#407)", async () => {
      const ref = await mount(true);
      const send = (event: Parameters<ChatHandle["handleEvent"]>[0]) => act(() => ref.current!.handleEvent(event));
      const write = (start: number, text: string) => send({ type: "task.output", taskId: "t1", threadId: null, segment: 0, start, text });
      send({ type: "task.updated", task: running });
      const stop = screen.getByRole("button", { name: "Stop the current task" });
      const el = fakeStream(800);
      const rendered = vi.mocked(formatTime).mock.calls.length;
      write(0, "First");
      expect(document.querySelectorAll(".av.ai")).toHaveLength(1);
      expect(screen.getByText("First").compareDocumentPosition(stop)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
      expect(screen.getByText("First").closest("[aria-live], [role=status]")).toBeNull();
      expect(screen.getByRole("button", { name: "Stop the current task" })).toBe(stop);
      // A short move up is enough to stay there while text arrives.
      el.scrollTop = 770;
      fireEvent.scroll(el);
      write(5, " words");
      expect(el.scrollTop).toBe(770);
      expect(newMessages()).toBeTruthy();
      expect(vi.mocked(formatTime).mock.calls.length).toBe(rendered); // no message rendered again
      send({ type: "message.created", message: { ...m("b", "First words", "agent"), taskId: "t1" } });
      expect(screen.getAllByText("First words")).toHaveLength(1);
      expect(document.querySelectorAll(".av.ai")).toHaveLength(1);
    });

    it("always scrolls to the bottom when the user sends a message", async () => {
      vi.mocked(hub.postMessage).mockResolvedValue({ message: m("n", "mine"), task: { id: "t", workspaceId: "w1", messageId: "n", status: "queued", error: null, threadId: null } });
      await mount(true);
      const el = fakeStream(0);
      await userEvent.type(screen.getAllByRole("textbox").at(-1)!, "mine{Shift>}{Enter}{/Shift}");
      await vi.waitFor(() => expect(el.scrollTop).toBe(800));
      expect(newMessages()).toBeNull();
    });
    it("shows the user's own message when its event arrives first, and scrolls for it only once", async () => {
      const task = { ...running, id: "t", messageId: "n", status: "queued" as const };
      const ref = await mount(true);
      vi.mocked(hub.postMessage).mockImplementation(async () => {
        act(() => ref.current!.handleEvent({ type: "message.created", message: m("n", "mine") }));
        return { message: m("n", "mine"), task };
      });
      const el = fakeStream(0);
      await userEvent.type(screen.getAllByRole("textbox").at(-1)!, "mine{Shift>}{Enter}{/Shift}");
      await vi.waitFor(() => expect(el.scrollTop).toBe(800));
      el.scrollTop = 100;
      fireEvent.scroll(el);
      act(() => ref.current!.handleEvent({ type: "task.updated", task: running }));
      expect(el.scrollTop).toBe(100);
    });
    it("holds the end when only the layout changes, and leaves a reader further up alone", async () => {
      const resized = stubResizeObserver();
      await mount(true);
      const el = fakeStream(800);
      expect(resized.targets).toEqual([el, el.firstElementChild]);
      el.scrollTop = 750;
      act(resized.fire);
      expect(el.scrollTop).toBe(800);
      el.scrollTop = 100;
      fireEvent.scroll(el);
      act(resized.fire);
      expect(el.scrollTop).toBe(100);
      expect(newMessages()).toBeNull();
    });
    it("a stop swaps the text for the folded notice in one update, and opening it does not jump to its end (#407)", async () => {
      const resized = stubResizeObserver();
      const ref = await mount(true);
      const send = (event: Parameters<ChatHandle["handleEvent"]>[0]) => act(() => ref.current!.handleEvent(event));
      send({ type: "task.updated", task: running });
      send({ type: "task.output", taskId: "t1", threadId: null, segment: 0, start: 0, text: "Half" });
      send({ type: "message.created", message: { ...m("n", "stopped", "system"), taskId: "t1", meta: { notice: { code: "task.cancelled" }, partial: { text: "Half" } } as Message["meta"] } });
      expect(screen.queryByText("Half")).toBeNull();
      const el = fakeStream(800);
      await userEvent.click(screen.getByText("Unfinished answer"));
      expect(await screen.findByText("Half")).toBeTruthy();
      Object.defineProperty(el, "scrollHeight", { configurable: true, get: () => 5000 });
      el.scrollTop = 790;
      for (let i = 0; i < 2; i++) act(resized.fire);
      expect(el.scrollTop).toBe(790);
    });
  });
  it("appends SSE messages once", async () => {
    const ref = await mount(true);
    act(() => ref.current!.handleEvent({ type: "message.created", message: m("b", "new one") }));
    act(() => ref.current!.handleEvent({ type: "message.created", message: m("b", "new one") }));
    expect(screen.getAllByText("new one")).toHaveLength(1);
  });
  it("message.updated replaces a report's pending check with the stored one", async () => {
    const ref = await mount(true);
    const report = { agent: "codex", gitCommonDir: "/g", summary: "did it", entries: [], commits: ["abcdef1"], files: [] };
    const pending: Message = { ...m("rep", "did it", "report"), meta: { report, check: null } };
    act(() => ref.current!.handleEvent({ type: "message.created", message: pending }));
    expect(screen.getByText("Checking…")).toBeTruthy();
    const check = { commitsExist: true, missingCommits: [], onMain: "yes" as const, filesOk: true, untouchedFiles: [], touchedFiles: [], checkedAt: "2026-10-23T10:00:00Z", mainSha: "b".repeat(40) };
    act(() => ref.current!.handleEvent({ type: "message.updated", message: { ...pending, meta: { report, check } } }));
    expect(screen.queryByText("Checking…")).toBeNull();
    expect(screen.getByText("Commits exist")).toBeTruthy();
    expect(screen.getByText("On main")).toBeTruthy();
  });
  it("message.updated for an unknown or other-workspace message adds nothing", async () => {
    const ref = await mount(true);
    act(() => ref.current!.handleEvent({ type: "message.updated", message: m("zz", "elsewhere") }));
    act(() => ref.current!.handleEvent({ type: "message.updated", message: { ...m("a", "other ws"), workspaceId: "w2" } }));
    expect(screen.queryByText("elsewhere")).toBeNull();
    expect(screen.queryByText("other ws")).toBeNull();
    expect(screen.getByText("hello")).toBeTruthy();
  });
  it("ignores a thread's running task from both the snapshot and live events", async () => {
    const task = { ...running, threadId: "anchor" };
    vi.mocked(hub.getActiveTask).mockResolvedValue({ running: task });
    const ref = await mount(true);
    expect(screen.queryByText("Organizing")).toBeNull();
    act(() => {
      ref.current!.handleEvent({ type: "task.updated", task });
      ref.current!.handleEvent({ type: "task.progress", taskId: task.id, threadId: task.threadId, text: "Working in the thread" });
    });
    expect(screen.queryByText(/Organizing|Working in the thread/)).toBeNull();
  });
  it("seeds the running indicator from the hub on mount", async () => {
    vi.mocked(hub.getActiveTask).mockResolvedValue({ running });
    await mount(true);
    expect(screen.getByText("Organizing")).toBeTruthy();
  });
  it("resync with no running task clears a stale indicator", async () => {
    vi.mocked(hub.getActiveTask).mockResolvedValue({ running });
    const ref = await mount(true);
    vi.mocked(hub.getActiveTask).mockResolvedValue({ running: null });
    await act(async () => ref.current!.resync());
    expect(screen.queryByText("Organizing")).toBeNull();
  });
  it("an agent message for the running task clears the indicator", async () => {
    vi.mocked(hub.getActiveTask).mockResolvedValue({ running });
    const ref = await mount(true);
    act(() => ref.current!.handleEvent({ type: "message.created", message: { ...m("r", "done", "agent"), taskId: "t1" } }));
    expect(screen.queryByText("Organizing")).toBeNull();
  });
  it("a stale {running: t1} response does not resurrect a task cleared by SSE", async () => {
    let resolve!: (v: { running: typeof running | null }) => void;
    vi.mocked(hub.getActiveTask).mockReturnValue(new Promise((r) => (resolve = r)));
    const ref = await mount(true);
    act(() => ref.current!.handleEvent({ type: "message.created", message: { ...m("r", "done", "agent"), taskId: "t1" } }));
    await act(async () => resolve({ running }));
    expect(screen.queryByText("Organizing")).toBeNull();
  });
  it("renders question cards without answer boxes in the main chat", async () => {
    const asked = (id: string, qid: string): Message => ({
      ...m(id, "asked", "agent"),
      meta: { changes: [], askedQuestion: { id: qid, title: "进度？", body: "现在到哪了" } },
    });
    vi.mocked(hub.getEntry).mockImplementation(async (_workspace, id) => ({ kind: "question", status: id === "Q-9" ? "resolved" : "open" }) as never);
    vi.mocked(hub.listMessages).mockResolvedValue([asked("a1", "Q-1"), m("u1", "先这样"), asked("a2", "Q-2"), asked("a9", "Q-9")]);
    vi.mocked(hub.postMessage).mockImplementation(async (_workspace, content) => ({
      message: m("u2", content),
      task: { id: "t2", workspaceId: "w1", messageId: "u2", status: "queued", error: null, threadId: null },
    }));
    await mount(true);
    expect(await screen.findByText("Question · Q-1")).toBeTruthy();
    expect(screen.getByText("Question · Q-2")).toBeTruthy();
    expect(screen.queryByRole("textbox", { name: "Answer Q-1" })).toBeNull();
  });
  it("does not render answer boxes for existing follow-ups", async () => {
    const asked = (id: string, qid: string): Message => ({
      ...m(id, "asked", "agent"),
      meta: { changes: [], askedQuestion: { id: qid, title: "进度？", body: "现在到哪了" } },
    });
    vi.mocked(hub.getEntry).mockResolvedValue({ kind: "question", status: "open" } as never);
    vi.mocked(hub.listMessages).mockResolvedValue([
      asked("a1", "Q-1"),
      m("u1", "回答 Q-1：\n我想让你查看文档"),
      asked("a2", "Q-2"),
    ]);
    await mount(true);
    expect(screen.queryByRole("textbox", { name: "Answer Q-1" })).toBeNull();
    expect(await screen.findByText("Question · Q-2")).toBeTruthy();
  });
  it("a stale {running: null} response does not hide a task started via SSE", async () => {
    let resolve!: (v: { running: typeof running | null }) => void;
    vi.mocked(hub.getActiveTask).mockReturnValue(new Promise((r) => (resolve = r)));
    const ref = await mount(true);
    act(() => ref.current!.handleEvent({ type: "task.updated", task: running }));
    await act(async () => resolve({ running: null }));
    expect(screen.getByText("Organizing")).toBeTruthy();
  });
  it("keeps message search closed until the header opens it", async () => {
    await mount(true);
    expect(screen.queryByPlaceholderText("Search messages")).toBeNull();
  });
  it("opens a search result and quotes it from the keyboard", async () => {
    vi.mocked(hub.listMessages).mockResolvedValue([m("a", "hello there", "agent")]);
    vi.mocked(hub.searchMessages).mockResolvedValue([m("a", "hello there", "agent")]);
    const scroll = vi.fn();
    Object.defineProperty(HTMLElement.prototype, "scrollIntoView", { configurable: true, value: scroll });
    try {
      await mount(true, { searchOpen: true });
      const search = screen.getByPlaceholderText("Search messages");
      search.focus();
      await userEvent.keyboard("hello{Enter}");
      const hit = (await screen.findByText("hello", { selector: "mark" })).closest(".search-hit") as HTMLElement;
      await userEvent.tab();
      const open = within(hit).getAllByRole("button")[0]!;
      expect(document.activeElement).toBe(open);
      await userEvent.keyboard("{Enter}");
      expect(scroll).toHaveBeenCalledTimes(1);
      expect(scroll.mock.contexts[0]).toHaveProperty("id", "msg-a");
      await userEvent.tab();
      expect(document.activeElement).toBe(within(hit).getByRole("button", { name: "Quote" }));
      await userEvent.keyboard("{Enter}");
      expect(screen.getByRole("button", { name: "Remove quote" })).toBeTruthy();
    } finally {
      delete (HTMLElement.prototype as { scrollIntoView?: unknown }).scrollIntoView;
    }
  });
  it("quotes a message, edits it, and searches", async () => {
    localStorage.setItem(LOCALE_STORAGE_KEY, "zh");
    try {
      const placeholder = "随手扔点什么… 会议速记、和 PdM 的聊天、需求变更、链接都可以";
      vi.mocked(hub.listMessages).mockResolvedValue([{ ...m("a", "hello"), editedAt: "2026-10-22T00:00:00Z" }]);
      vi.mocked(hub.postMessage).mockResolvedValue({ message: m("n", "about it"), task: { id: "t", workspaceId: "w1", messageId: "n", status: "queued", error: null, threadId: null } });
      vi.mocked(hub.listMessageVersions).mockResolvedValue([{ version: 1, content: "first draft", createdAt: "2026-10-21T00:00:00Z" }]);
      vi.mocked(hub.editMessage).mockResolvedValue({
        message: { ...m("a", "revised"), editedAt: "2026-10-22T01:00:00Z" },
        task: { id: "t2", workspaceId: "w1", messageId: "a", status: "queued", error: null, threadId: null },
      });
      vi.mocked(hub.searchMessages).mockResolvedValue([m("s", "进度说明", "agent")]);
      await mount(true, { searchOpen: true });
      await userEvent.click(screen.getByRole("button", { name: "引用" }));
      expect(screen.getByRole("button", { name: "取消引用" })).toBeTruthy();
      await userEvent.type(screen.getByPlaceholderText(placeholder), "about it");
      await userEvent.click(screen.getByRole("button", { name: "发送 ⇧↵" }));
      expect(hub.postMessage).toHaveBeenCalledWith("w1", "about it", "a", [], []);
      expect(screen.queryByRole("button", { name: "取消引用" })).toBeNull();

      await userEvent.click(screen.getAllByRole("button", { name: "引用" })[0]!);
      await userEvent.click(screen.getByRole("button", { name: "取消引用" }));
      expect(screen.queryByRole("button", { name: "取消引用" })).toBeNull();
      await userEvent.type(screen.getByPlaceholderText(placeholder), "plain");
      await userEvent.click(screen.getByRole("button", { name: "发送 ⇧↵" }));
      expect(hub.postMessage).toHaveBeenLastCalledWith("w1", "plain", undefined, [], []);

      await userEvent.click(screen.getByRole("button", { name: "已编辑" }));
      expect(hub.listMessageVersions).toHaveBeenCalledWith("w1", "a");
      expect(await screen.findByText("first draft")).toBeTruthy();
      expect(screen.getByText("更早的版本")).toBeTruthy();
      expect(document.querySelector(".versions time")?.textContent).toMatch(/\d{2}:\d{2}/);

      await userEvent.click(screen.getAllByRole("button", { name: "编辑" })[0]!);
      const box = screen.getByDisplayValue("hello");
      await userEvent.clear(box);
      await userEvent.type(box, "revised");
      await userEvent.click(screen.getByRole("button", { name: "保存" }));
      expect(hub.editMessage).toHaveBeenCalledWith("w1", "a", "revised");
      expect(screen.getByText("revised")).toBeTruthy();
      vi.mocked(hub.listMessageVersions).mockResolvedValue([
        { version: 1, content: "first draft", createdAt: "2026-10-21T00:00:00Z" },
        { version: 2, content: "kept hello", createdAt: "2026-10-22T00:00:00Z" },
      ]);
      await userEvent.click(screen.getAllByRole("button", { name: "已编辑" })[0]!);
      expect(await screen.findByText("kept hello")).toBeTruthy();

      vi.mocked(hub.editMessage).mockRejectedValue(new hub.HubError(409, "message is still being processed"));
      await userEvent.click(screen.getAllByRole("button", { name: "编辑" })[0]!);
      await userEvent.click(screen.getByRole("button", { name: "保存" }));
      expect(await screen.findByText("这条消息还在处理，暂时不能编辑")).toBeTruthy();

      const search = screen.getByPlaceholderText("搜索消息");
      await userEvent.type(search, "进度");
      await userEvent.keyboard("{Enter}");
      expect(hub.searchMessages).toHaveBeenCalledWith("w1", "进度");
      const hit = (await screen.findByText("说明")).closest(".search-hit") as HTMLElement;
      expect(hit.textContent).toContain("进度说明");
      await userEvent.click(within(hit).getByRole("button", { name: "引用" }));
      expect(screen.getByRole("button", { name: "取消引用" })).toBeTruthy();
    } finally {
      localStorage.removeItem(LOCALE_STORAGE_KEY);
    }
  });
});

describe("Chat attachments", () => {
  const png = () => new File([Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0])], "shot.png", { type: "image/png" });
  beforeEach(() => {
    vi.mocked(hub.attachmentCapabilities).mockResolvedValue({ adapter: "codex-direct", image: "native", pdf: "native", text: "text" });
    vi.mocked(hub.uploadAttachment).mockImplementation(async (_w, file) => ({
      id: "att1", kind: "image", mime: "image/png", name: (file as File).name, size: 10, sha256: "a".repeat(64), messageId: null, status: "staged", deletedAt: null,
    }));
    vi.stubGlobal("URL", Object.assign(URL, { createObjectURL: vi.fn(() => "blob:preview"), revokeObjectURL: vi.fn() }));
  });
  afterEach(() => vi.unstubAllGlobals());

  it("sends attachment ids with a main-chat message", async () => {
    vi.mocked(hub.postMessage).mockResolvedValue({ message: m("n", ""), task: { id: "t", workspaceId: "w1", messageId: "n", status: "queued", error: null, threadId: null } });
    await mount(true);
    await userEvent.upload(screen.getByLabelText("Choose files to attach"), png());
    const send = screen.getByRole("button", { name: /Send/ }) as HTMLButtonElement;
    await vi.waitFor(() => expect(send.disabled).toBe(false));
    await userEvent.click(send);
    expect(hub.postMessage).toHaveBeenCalledWith("w1", "", undefined, ["att1"], []);
  });

  it("sends attachment ids when a thread is started from the composer", async () => {
    const thread = { id: "new-anchor", workspaceId: "w1", title: "See this", openedBy: "user" as const, replyCount: 0, unread: 0, lastReplyAt: null, createdAt: "2026-10-21T00:00:00Z" };
    vi.mocked(hub.createThread).mockResolvedValue({ message: m("new-anchor", "See this"), thread, task: { id: "task", workspaceId: "w1", messageId: "new-anchor", status: "queued", error: null, threadId: "new-anchor" } });
    await mount(true);
    await userEvent.upload(screen.getByLabelText("Choose files to attach"), png());
    const send = screen.getByRole("button", { name: /Send/ }) as HTMLButtonElement;
    await vi.waitFor(() => expect(send.disabled).toBe(false));
    const box = screen.getAllByRole("textbox").at(-1)!;
    await userEvent.type(box, "/thread See this{Shift>}{Enter}{/Shift}");
    await vi.waitFor(() => expect(hub.createThread).toHaveBeenCalledWith("w1", "See this", undefined, ["att1"], []));
  });
  describe("empty workspace guidance (#401)", () => {
    const example = "Decision: we keep PostgreSQL for now and revisit after the beta.";
    const box = () => screen.getByRole("textbox", { name: "Drop anything in… meeting notes, chats with the PdM, requirement changes, links" }) as HTMLTextAreaElement;
    it("explains what Nema does and fills the input from an example without sending", async () => {
      vi.mocked(hub.listMessages).mockResolvedValue([]);
      await mount(true);
      expect(screen.getByText(/Nema turns your messages into requirements/)).toBeTruthy();
      expect(screen.getByText("Type / for commands, @ to mention a member or entry.")).toBeTruthy();
      expect(screen.getByLabelText("More about this").closest("details")!.textContent).toContain("nothing is sent");
      await userEvent.click(within(screen.getByRole("group", { name: "Example messages" })).getByRole("button", { name: example }));
      expect(box().value).toBe(example);
      expect(document.activeElement).toBe(box());
      expect(hub.postMessage).not.toHaveBeenCalled();
    });
    it("closes the (?) panel on Escape and on a press outside, not on a press inside", async () => {
      vi.mocked(hub.listMessages).mockResolvedValue([]);
      await mount(true);
      const tip = screen.getByLabelText("More about this").closest("details")!;
      tip.open = true;
      fireEvent.pointerDown(tip.querySelector("p")!);
      expect(tip.open).toBe(true);
      fireEvent.pointerDown(box());
      expect(tip.open).toBe(false);
      tip.open = true;
      fireEvent.keyDown(document.body, { key: "Escape" });
      expect(tip.open).toBe(false);
    });
    it("keeps a typed draft and adds the example on a new line", async () => {
      vi.mocked(hub.listMessages).mockResolvedValue([]);
      await mount(true);
      await userEvent.type(box(), "my notes");
      await userEvent.click(screen.getByRole("button", { name: example }));
      expect(box().value).toBe(`my notes\n${example}`);
    });
    it("waits for the activity lookup before showing guidance, so it never flashes over indexing", async () => {
      vi.mocked(hub.listMessages).mockResolvedValue([]);
      let settle!: (v: Awaited<ReturnType<typeof hub.getActiveTask>>) => void;
      vi.mocked(hub.getActiveTask).mockReturnValue(new Promise((resolve) => { settle = resolve; }));
      await mount(true);
      expect(screen.queryByRole("group", { name: "Example messages" })).toBeNull();
      await act(async () => settle({ running: null, indexing: [{ repoId: "r1", label: "repo" }] }));
      expect(screen.queryByRole("group", { name: "Example messages" })).toBeNull();
    });
    it("still shows guidance when the activity lookup fails", async () => {
      vi.mocked(hub.listMessages).mockResolvedValue([]);
      let fail!: (e: Error) => void;
      vi.mocked(hub.getActiveTask).mockReturnValue(new Promise((_, reject) => { fail = reject; }));
      await mount(true);
      expect(screen.queryByRole("group", { name: "Example messages" })).toBeNull();
      await act(async () => fail(new Error("offline")));
      expect(screen.getByRole("group", { name: "Example messages" })).toBeTruthy();
    });
    it("keeps a draft sent in flight intact so only the example remains after the send", async () => {
      vi.mocked(hub.listMessages).mockResolvedValue([]);
      let finish!: (v: Awaited<ReturnType<typeof hub.postMessage>>) => void;
      vi.mocked(hub.postMessage).mockReturnValue(new Promise((resolve) => { finish = resolve; }));
      await mount(true);
      await userEvent.type(box(), "my notes {Shift>}{Enter}{/Shift}");
      await vi.waitFor(() => expect(hub.postMessage).toHaveBeenCalled());
      await userEvent.click(screen.getByRole("button", { name: example }));
      expect(box().value).toBe(`my notes ${example}`);
      await act(async () => finish({ message: m("n", "my notes"), task: { id: "t", workspaceId: "w1", messageId: "n", status: "queued", error: null, threadId: null } }));
      expect(box().value).toBe(example);
    });
    it("shows no guidance once the workspace has messages", async () => {
      await mount(true);
      expect(await screen.findByText("hello")).toBeTruthy();
      expect(screen.queryByRole("group", { name: "Example messages" })).toBeNull();
    });
  });
});
