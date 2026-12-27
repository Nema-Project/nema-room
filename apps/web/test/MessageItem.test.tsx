import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MessageItem } from "@/components/MessageItem";
import * as hub from "@/lib/hub";
import { I18nProvider } from "@/lib/i18n";
import type { HubEvent, Message } from "@/lib/types";
import { FakeEventSource } from "./FakeEventSource";

vi.mock("@/lib/hub", () => ({ fetchAttachmentBlob: vi.fn(), deleteAttachment: vi.fn(), getEntry: vi.fn(), listEntries: vi.fn(), withdrawEntry: vi.fn(), restoreEntry: vi.fn(), editMessage: vi.fn(), retryTask: vi.fn(), HubError: class extends Error { constructor(public status: number, message: string) { super(message); } }, listMessageVersions: vi.fn(), listMembers: vi.fn(async () => []), getMe: vi.fn(async () => ({ userId: "usr_local", displayName: null })), eventsUrl: (id: string) => `http://hub/workspaces/${id}/events` }));
afterEach(() => vi.unstubAllGlobals());

const msg = (p: Partial<Message>): Message => ({
  id: "m1",
  workspaceId: "w1",
  role: "agent",
  content: "已更新 3 处：",
  meta: null,
  taskId: null,
  createdAt: "2026-10-21T14:03:00Z",
  editedAt: null,
  threadId: null,
  seq: 1,
  ...p,
});
const mount = (m: Message) =>
  render(
    <I18nProvider messages={{ en: { "kind.requirement": "需求", "kind.decision": "决策", "kind.source": "来源", "kind.tradeoff": "取舍", "kind.question": "问题", "chip.add": "新增", "chip.update": "更新", "chip.register": "登记", "chat.askedQuestion": "追问 · {id}" } }}>
      <MessageItem message={m} />
    </I18nProvider>,
  );

describe("MessageItem", () => {
  it("renders the stored text when the index-failure meta has an unreadable shape", () => {
    const missingStatus = msg({
      role: "system",
      content: "仓库 API 的代码索引没有完成，暂时还不能询问代码库。",
      meta: { repoIndexFailure: { label: "API", error: { code: "graphify-unavailable", state: "failed" } } } as unknown as Message["meta"],
    });
    const { unmount } = render(<I18nProvider><MessageItem message={missingStatus} /></I18nProvider>);
    expect(screen.getByText(missingStatus.content)).toBeTruthy();
    unmount();

    const unknownCode = msg({
      role: "system",
      content: "仓库 API 的代码索引没有完成，暂时还不能询问代码库。",
      meta: { repoIndexFailure: { label: "API", error: { code: "graphify-future", status: { state: "failed" } } } } as unknown as Message["meta"],
    });
    render(<I18nProvider><MessageItem message={unknownCode} /></I18nProvider>);
    expect(screen.getByText(unknownCode.content)).toBeTruthy();
  });

  it("renders the stored text when the system meta is not an object", () => {
    const legacy = msg({
      role: "system",
      content: "仓库 API 的代码索引没有完成，暂时还不能询问代码库。",
      meta: "legacy" as unknown as Message["meta"],
    });
    render(<I18nProvider><MessageItem message={legacy} /></I18nProvider>);
    expect(screen.getByText(legacy.content)).toBeTruthy();
  });

  it("renders a stored Graphify index failure in the UI language", async () => {
    localStorage.setItem("nema.locale", "ja");
    try {
      render(
        <I18nProvider>
          <MessageItem message={msg({
            role: "system",
            content: "仓库 API 的代码索引没有完成",
            meta: { repoIndexFailure: { label: "API", error: { code: "graphify-interrupted" } } },
          })} />
        </I18nProvider>,
      );
      expect(await screen.findByText("API のインデックスを作成できませんでした。Graphify の処理が中断されました。")).toBeTruthy();
    } finally {
      localStorage.removeItem("nema.locale");
    }
  });

  it("labels index completion as a system notice and quotes the original message", async () => {
    const message = msg({ role: "system", content: "仓库 API 的代码索引已完成，可以开始询问代码库。" });
    const onQuote = vi.fn();
    render(<I18nProvider><MessageItem message={message} onQuote={onQuote} /></I18nProvider>);

    expect(screen.getByText("System")).toBeTruthy();
    expect(screen.getByText(message.content)).toBeTruthy();
    expect(screen.queryByText("Failure")).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "Quote" }));
    expect(onQuote).toHaveBeenCalledWith(message);
  });

  it("separates the repository from a task instruction and quotes the stored text", async () => {
    const body = "画架构图：用 code__ 函数读代码，用 diagram__save 保存，type 为 architecture。";
    const message = msg({ role: "system", content: `为仓库 API（backend）（repo_abcDeF0_-123）${body}` });
    const onQuote = vi.fn();
    render(<I18nProvider><MessageItem message={message} onQuote={onQuote} /></I18nProvider>);

    expect(screen.getByText("Task instruction")).toBeTruthy();
    const repository = screen.getByRole("group", { name: "Repository" });
    expect(within(repository).getByText("API（backend）")).toBeTruthy();
    expect(within(repository).getByText("repo_abcDeF0_-123")).toBeTruthy();
    expect(screen.getByText(body)).toBeTruthy();
    expect(screen.queryByText(message.content)).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "Quote" }));
    expect(onQuote).toHaveBeenCalledWith(message);
  });

  it("keeps an unrecognized system message intact", () => {
    const message = msg({ role: "system", content: "为仓库 API（repo_x）刷新说明。" });
    render(<I18nProvider><MessageItem message={message} /></I18nProvider>);

    expect(screen.getByText("System")).toBeTruthy();
    expect(screen.getByText(message.content)).toBeTruthy();
    expect(screen.queryByRole("group", { name: "Repository" })).toBeNull();
  });

  it("marks task failure and copies the command without surrounding prose", async () => {
    const user = userEvent.setup();
    const message = msg({ role: "system", taskId: "task1", content: "处理失败：未登录直连 Codex，请在终端运行 nema auth login（账户「Codex」· model）" });
    render(<I18nProvider><MessageItem message={message} /></I18nProvider>);

    expect(screen.getByText("Failure")).toBeTruthy();
    expect(screen.getByText("nema auth login", { selector: "code" })).toBeTruthy();
    expect(screen.getByText(/处理失败：未登录直连 Codex/)).toBeTruthy();
    expect(screen.getByText(/（账户「Codex」· model）/)).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Copy command: nema auth login" }));
    expect(await navigator.clipboard.readText()).toBe("nema auth login");
    expect(screen.getByRole("status").textContent).toBe("Copied");
  });

  it("copies the BYOK model and GitHub recovery commands", async () => {
    const user = userEvent.setup();
    const model = msg({ role: "system", taskId: "task2", content: "处理失败：BYOK 需要指定模型，请运行 nema config set model <名称>" });
    const { unmount } = render(<I18nProvider><MessageItem message={model} /></I18nProvider>);
    await user.click(screen.getByRole("button", { name: "Copy command: nema config set model <名称>" }));
    expect(await navigator.clipboard.readText()).toBe("nema config set model <名称>");
    unmount();

    const github = msg({ role: "system", taskId: "task3", content: "处理失败：GitHub 令牌未保存，请运行 nema auth github" });
    render(<I18nProvider><MessageItem message={github} /></I18nProvider>);
    await user.click(screen.getByRole("button", { name: "Copy command: nema auth github" }));
    expect(await navigator.clipboard.readText()).toBe("nema auth github");
  });

  it("shows a placeholder hint beside the model command and not beside plain commands", () => {
    const model = msg({ role: "system", taskId: "task2", content: "处理失败：BYOK 需要指定模型，请运行 nema config set model <名称>" });
    const { unmount } = render(<I18nProvider><MessageItem message={model} /></I18nProvider>);
    expect(screen.getByText("Replace <名称> with a model name before running.")).toBeTruthy();
    unmount();

    const github = msg({ role: "system", taskId: "task3", content: "处理失败：GitHub 令牌未保存，请运行 nema auth github" });
    render(<I18nProvider><MessageItem message={github} /></I18nProvider>);
    expect(screen.queryByText("Replace <名称> with a model name before running.")).toBeNull();
  });

  it("does not turn the appended account name into a recovery command", () => {
    const message = msg({ role: "system", taskId: "task4", content: "处理失败：连接超时，任务已中止。（账户「nema auth github」· some-model）" });
    render(<I18nProvider><MessageItem message={message} /></I18nProvider>);

    expect(screen.getByText("Failure")).toBeTruthy();
    expect(screen.getByText(message.content)).toBeTruthy();
    expect(screen.queryByRole("button", { name: /Copy command/ })).toBeNull();
  });

  it("copies the proxy forwarding recovery command the Claude adapter emits", async () => {
    const user = userEvent.setup();
    const message = msg({ role: "system", taskId: "task5", content: "处理失败：Claude 连不上 Anthropic API（网络或 API 连接失败），任务已中止。如果这台机器只能经代理出网，请运行 nema config set proxyEnv forward，让 Claude 子进程使用 daemon 环境里的代理变量。" });
    render(<I18nProvider><MessageItem message={message} /></I18nProvider>);

    await user.click(screen.getByRole("button", { name: "Copy command: nema config set proxyEnv forward" }));
    expect(await navigator.clipboard.readText()).toBe("nema config set proxyEnv forward");
  });

  it("keeps the repository chip and failure styling for labels with U+2028/U+2029", () => {
    const body = "画架构图：用 code__ 函数读代码，用 diagram__save 保存，type 为 architecture。";
    const arch = msg({ role: "system", content: `为仓库 A B（repo_x）${body}` });
    const { unmount } = render(<I18nProvider><MessageItem message={arch} /></I18nProvider>);
    const repository = screen.getByRole("group", { name: "Repository" });
    expect(repository.textContent).toContain("A\u2028B");
    unmount();

    const index = msg({ role: "system", content: "仓库 A B 的代码索引没有完成，暂时还不能询问代码库。" });
    render(<I18nProvider><MessageItem message={index} /></I18nProvider>);
    expect(screen.getByText("Failure")).toBeTruthy();
    expect(document.body.textContent).toContain("仓库 A\u2029B 的代码索引没有完成");
  });

  it("marks an index failure even without a task or recovery command", () => {
    const message = msg({ role: "system", content: "仓库 nema auth login 的代码索引没有完成，暂时还不能询问代码库。" });
    render(<I18nProvider><MessageItem message={message} /></I18nProvider>);

    expect(screen.getByText("Failure")).toBeTruthy();
    expect(screen.getByText(message.content)).toBeTruthy();
    expect(screen.queryByRole("button", { name: /Copy command/ })).toBeNull();
  });

  it("a work package change shows a card with id, status and task count", async () => {
    vi.mocked(hub.getEntry).mockResolvedValue({
      id: "W-2", kind: "workpackage", title: "Pkg", status: "draft", businessDate: null, related: [], sourceMessages: [], body: "",
      basis: null, ingestedAt: null, confirmedAt: null, quotes: [],
      workpackage: { requirements: ["R-1"], repos: [], approvedAt: null, approvedCommit: null, blockedOn: null, tasks: [] },
    } as never);
    render(
      <I18nProvider>
        <MessageItem message={msg({ meta: { changes: [{ entryId: "W-2", kind: "workpackage", title: "Pkg", op: "add" }], askedQuestion: null } })} />
      </I18nProvider>,
    );
    const card = await screen.findByTestId("wp-card");
    expect(card.textContent).toContain("W-2");
    expect(card.textContent).toContain("0 tasks");
    expect(card.textContent).toContain("Draft");
  });

  it("withdraw on an add chip calls withdraw", async () => {
    vi.mocked(hub.getEntry).mockResolvedValue({ id: "R-7", status: "active" } as never);
    vi.mocked(hub.withdrawEntry).mockResolvedValue({ id: "R-7", status: "dropped" } as never);
    mount(msg({ meta: { changes: [{ entryId: "R-7", kind: "requirement", title: "Feature", op: "add" }], askedQuestion: null } }));
    await userEvent.click(await screen.findByRole("button", { name: "chip.withdraw" }));
    expect(hub.withdrawEntry).toHaveBeenCalledWith("w1", "R-7");
  });
  it("withdraw leaves Withdrawn · Restore in place, and Restore brings the entry back", async () => {
    vi.mocked(hub.getEntry).mockResolvedValue({ id: "R-7", status: "active" } as never);
    vi.mocked(hub.withdrawEntry).mockResolvedValue({ id: "R-7", status: "dropped" } as never);
    vi.mocked(hub.restoreEntry).mockResolvedValue({ id: "R-7", status: "active" } as never);
    mount(msg({ meta: { changes: [{ entryId: "R-7", kind: "requirement", title: "Feature", op: "add" }], askedQuestion: null } }));
    await userEvent.click(await screen.findByRole("button", { name: "chip.withdraw" }));
    expect(screen.getByText("chip.withdrawn")).toBeTruthy();
    await userEvent.click(screen.getByRole("button", { name: "chip.restore" }));
    expect(hub.restoreEntry).toHaveBeenCalledWith("w1", "R-7");
    expect(await screen.findByRole("button", { name: "chip.withdraw" })).toBeTruthy();
    expect(screen.queryByText("chip.withdrawn")).toBeNull();
    expect(screen.queryByText("chip.restoredDraft")).toBeNull();
  });
  it("shows a localised error when restore fails, not the hub's message", async () => {
    vi.mocked(hub.getEntry).mockResolvedValue({ id: "R-7", status: "dropped" } as never);
    vi.mocked(hub.restoreEntry).mockRejectedValue(new hub.HubError(500, "restore exploded"));
    mount(msg({ meta: { changes: [{ entryId: "R-7", kind: "requirement", title: "Feature", op: "add" }], askedQuestion: null } }));
    await userEvent.click(await screen.findByRole("button", { name: "chip.restore" }));
    expect((await screen.findByRole("alert")).textContent).toBe("chip.restoreFailed");
    expect(screen.queryByText(/restore exploded/)).toBeNull();
    expect(screen.getByRole("button", { name: "chip.restore" })).toBeTruthy();
  });
  it("says to upgrade a hub that cannot restore this entry, and keeps Restore (#445)", async () => {
    vi.mocked(hub.getEntry).mockResolvedValue({ id: "R-7", status: "dropped" } as never);
    vi.mocked(hub.restoreEntry).mockRejectedValue(Object.assign(new Error("diagram R-7 not found"), { code: "hub.outdated" }));
    render(<I18nProvider><MessageItem message={msg({ meta: { changes: [{ entryId: "R-7", kind: "requirement", title: "Feature", op: "add" }], askedQuestion: null } })} /></I18nProvider>);
    await userEvent.click(await screen.findByRole("button", { name: "Restore" }));
    expect((await screen.findByRole("alert")).textContent).toBe("The hub is too old for this action. Upgrade the hub.");
    expect((screen.getByRole("button", { name: "Restore" }) as HTMLButtonElement).disabled).toBe(false);
  });
  it("restoring a withdrawn work package says it is a draft that needs approval again", async () => {
    vi.mocked(hub.getEntry).mockResolvedValue({ id: "W-2", kind: "workpackage", status: "dropped" } as never);
    vi.mocked(hub.restoreEntry).mockResolvedValue({ id: "W-2", kind: "workpackage", status: "draft" } as never);
    mount(msg({ meta: { changes: [{ entryId: "W-2", kind: "workpackage", title: "Pkg", op: "add" }], askedQuestion: null } }));
    await userEvent.click(await screen.findByRole("button", { name: "chip.restore" }));
    expect(hub.restoreEntry).toHaveBeenCalledWith("w1", "W-2");
    expect(await screen.findByText("chip.restoredDraft")).toBeTruthy();
    expect(screen.getByRole("button", { name: "chip.withdraw" })).toBeTruthy();
  });
  it("updates withdraw visibility in two mounted copies after knowledge.changed", async () => {
    let status = "active";
    vi.stubGlobal("EventSource", FakeEventSource); FakeEventSource.reset();
    vi.mocked(hub.getEntry).mockImplementation(async () => ({ id: "R-7", status } as never));
    const change = msg({ meta: { changes: [{ entryId: "R-7", kind: "requirement", title: "Feature", op: "add" }], askedQuestion: null } });
    render(<I18nProvider><><MessageItem message={change} /><MessageItem message={{ ...change, id: "anchor-copy" }} /></></I18nProvider>);
    expect(await screen.findAllByRole("button", { name: "Withdraw" })).toHaveLength(2);
    status = "dropped";
    const event: HubEvent = { type: "knowledge.changed", entryId: "R-7" };
    for (const source of FakeEventSource.instances) source.send(event);
    await vi.waitFor(() => expect(screen.queryByRole("button", { name: "Withdraw" })).toBeNull());
    expect(screen.getAllByRole("button", { name: "Restore" })).toHaveLength(2);
  });
  it("the work package card follows a status change made elsewhere", async () => {
    vi.stubGlobal("EventSource", FakeEventSource); FakeEventSource.reset();
    const entry = (status: string) => ({ id: "W-2", kind: "workpackage", status, workpackage: { tasks: [], blockedOn: null } }) as never;
    vi.mocked(hub.getEntry).mockResolvedValue(entry("dropped"));
    render(<I18nProvider><MessageItem message={msg({ meta: { changes: [{ entryId: "W-2", kind: "workpackage", title: "Pkg", op: "update" }], askedQuestion: null } })} /></I18nProvider>);
    expect((await screen.findByTestId("wp-card")).textContent).toContain("Dropped");
    vi.mocked(hub.getEntry).mockResolvedValue(entry("draft"));
    for (const source of FakeEventSource.instances) source.send({ type: "knowledge.changed", entryId: "W-2" });
    await vi.waitFor(() => expect(screen.getByTestId("wp-card").textContent).toContain("Draft"));
  });
  it("shows change chips with kind and operation", () => {
    mount(
      msg({
        meta: {
          changes: [
            { entryId: "R-7", kind: "requirement", title: "流式输出", op: "add" },
            { entryId: "D-12", kind: "decision", title: "不改 tool", op: "update" },
            { entryId: "S-2", kind: "source", title: "PdM 文档", op: "add" },
          ],
          askedQuestion: null,
        },
      }),
    );
    // Only the space after the "·" can break, so the "·" never stands alone (#519).
    expect(screen.getByText("需求 · 新增").textContent).toBe("需求\u00a0· 新增");
    expect(screen.getByText("决策 · 更新")).toBeTruthy();
    expect(screen.getByText("来源 · 登记")).toBeTruthy();
    expect(screen.getByText("R-7")).toBeTruthy();
  });
  it("shows the asked question card", () => {
    mount(msg({ meta: { changes: [], askedQuestion: { id: "Q-4", title: "目标是多少？", body: "例如 **2 秒**" } } }));
    expect(screen.getByText("追问 · Q-4")).toBeTruthy();
    expect(screen.getByText("目标是多少？")).toBeTruthy();
  });
  it("shows a question this message added instead of an older asked question", async () => {
    vi.mocked(hub.getEntry).mockImplementation(async (_workspace, id) => ({
      id, kind: "question", status: "open", title: id === "Q-3" ? "文档在哪" : "更新架构图", body: id === "Q-3" ? "superpowers 文档位置" : "旧正文", priority: 2,
    } as never));
    mount(msg({
      meta: {
        changes: [{ entryId: "Q-3", kind: "question", title: "文档在哪", op: "add" }],
        askedQuestion: { id: "Q-2", title: "更新架构图", body: "旧正文" },
      },
    }));
    expect(await screen.findByText("追问 · Q-3")).toBeTruthy();
    expect(await screen.findByText("superpowers 文档位置")).toBeTruthy();
    expect(screen.queryByText("追问 · Q-2")).toBeNull();
    expect(screen.queryByText("旧正文")).toBeNull();
  });
  it("renders system messages without an avatar", () => {
    const { container } = mount(msg({ role: "system", content: "处理失败：x" }));
    expect(screen.getByText("处理失败：x")).toBeTruthy();
    expect(container.querySelector(".av")).toBeNull();
  });
  it("renders a converted legacy system question card with its body", () => {
    vi.mocked(hub.getEntry).mockResolvedValue({ id: "Q-8", kind: "question", status: "open", title: "Question title", body: "Question body, distinct from title", priority: 1 } as never);
    const { container } = mount(msg({
      role: "system",
      content: "Legacy question Q-8",
      meta: { changes: [], askedQuestion: { id: "Q-8", title: "Question title", body: "Question body, distinct from title" } },
    }));
    expect(screen.getByText("Question title")).toBeTruthy();
    expect(screen.getByText("Question body, distinct from title")).toBeTruthy();
    expect(container.querySelector(".ask")).toBeTruthy();
    expect(container.querySelector("textarea")).toBeNull();
    expect(container.querySelector(".av")).toBeNull();
  });
  it("a report message shows the agent, commits and check lines", async () => {
    const onOpenEntry = vi.fn();
    const report = {
      agent: "claude-code",
      gitCommonDir: "/src/app/.git",
      summary: "Implemented refunds",
      entries: ["R-3", "R-7"],
      commits: ["0123456789abcdef0123456789abcdef01234567", "fedcba9"],
      files: ["src/a.ts", "src/b.ts"],
    };
    const check = {
      commitsExist: true,
      missingCommits: [],
      onMain: "not-yet" as const,
      filesOk: false,
      untouchedFiles: ["src/b.ts"],
      touchedFiles: [],
      checkedAt: "2026-10-23T10:00:00Z",
      mainSha: "a".repeat(40),
    };
    const { container } = render(
      <I18nProvider>
        <MessageItem message={msg({ id: "m9", role: "report", content: "Implemented refunds", meta: { report, check } })} onOpenEntry={onOpenEntry} />
      </I18nProvider>,
    );
    expect(container.querySelector(".msg.report")).toBeTruthy();
    expect(screen.getByText("Coding agent report")).toBeTruthy();
    expect(screen.getByText("claude-code")).toBeTruthy();
    expect(screen.getByText("Implemented refunds")).toBeTruthy();
    expect(screen.getByText("0123456")).toBeTruthy();
    expect(screen.getByText("fedcba9")).toBeTruthy();
    expect(screen.queryByText("0123456789abcdef0123456789abcdef01234567")).toBeNull();
    expect(screen.getByText("Commits exist")).toBeTruthy();
    expect(screen.getByText("Not on main yet")).toBeTruthy();
    expect(screen.queryByText("On main")).toBeNull();
    expect(screen.getByText(/Files not touched/).textContent).toContain("src/b.ts");
    await userEvent.click(screen.getByRole("button", { name: "R-7" }));
    expect(onOpenEntry).toHaveBeenCalledWith("R-7");
  });
  it("a passing report shows on main and files match", () => {
    const report = { agent: "codex", gitCommonDir: "/g", summary: "done", entries: [], commits: ["abcdef1"], files: [] };
    const check = { commitsExist: true, missingCommits: [], onMain: "yes" as const, filesOk: true, untouchedFiles: [], touchedFiles: [], checkedAt: "2026-10-23T10:00:00Z", mainSha: "b".repeat(40) };
    render(
      <I18nProvider>
        <MessageItem message={msg({ role: "report", content: "done", meta: { report, check } })} />
      </I18nProvider>,
    );
    expect(screen.getByText("On main")).toBeTruthy();
    expect(screen.getByText("Files match")).toBeTruthy();
    expect(screen.queryByText("Not on main yet")).toBeNull();
  });
  it("does not render a skipped in-progress check as pending", () => {
    const report = { agent: "codex", gitCommonDir: "/g", summary: "halfway", progress: "in_progress" as const, entries: [], commits: [], files: [] };
    render(
      <I18nProvider>
        <MessageItem message={msg({ role: "report", content: "halfway", meta: { report, check: null, checkSkipped: "in_progress_no_commits" } })} />
      </I18nProvider>,
    );
    expect(screen.getByText("This in-progress report has no commits, so no commit check was run.")).toBeTruthy();
    expect(screen.queryByText("Checking…")).toBeNull();
  });
  it("a check error with a code is shown in the page's language; without one, or with an unknown code, its stored text (#299 batch 6)", () => {
    const report = { agent: "codex", gitCommonDir: "/g", summary: "done", entries: [], commits: ["abcdef1"], files: [] };
    const { unmount } = render(
      <I18nProvider>
        <MessageItem message={msg({ id: "c1", role: "report", content: "done", meta: { report, check: null, checkError: "daemon 响应超时", checkErrorCode: "daemon.timed-out" } })} />
        <MessageItem message={msg({ id: "c2", role: "report", content: "done", meta: { report, check: null, checkError: "unknown method", checkErrorCode: "rpc.unknown-method", checkErrorParams: { method: "report.check" } } })} />
      </I18nProvider>,
    );
    expect(screen.getByText("Could not check: The host daemon did not answer in time.")).toBeTruthy();
    expect(screen.getByText("Could not check: The host daemon does not support report.check. Update the daemon to match this hub.")).toBeTruthy();
    expect(screen.queryByText(/daemon 响应超时/)).toBeNull();
    unmount();

    render(
      <I18nProvider>
        {/* A message stored before batch 6: only the string. */}
        <MessageItem message={msg({ id: "c3", role: "report", content: "done", meta: { report, check: null, checkError: "没有这个提交" } })} />
        {/* A code this web does not know (a newer hub): the stored text. */}
        <MessageItem message={msg({ id: "c4", role: "report", content: "done", meta: { report, check: null, checkError: "fallback text", checkErrorCode: "report.some-future-code" } })} />
      </I18nProvider>,
    );
    expect(screen.getByText("Could not check: 没有这个提交")).toBeTruthy();
    expect(screen.getByText("Could not check: fallback text")).toBeTruthy();
  });
  describe("report claim and hub check", () => {
    const report = {
      agent: "claude-code", gitCommonDir: "/g", summary: "done", entries: ["R-1", "R-404"], commits: ["abcdef1"], files: ["src/a.ts"],
      branch: "feat/x", pr: 7, headSha: "c".repeat(40), verified: ["unit"], notVerified: ["e2e"], blockers: ["needs review"],
    };
    const check = { commitsExist: true, missingCommits: [], onMain: "yes" as const, filesOk: true, untouchedFiles: [], touchedFiles: ["src/a.ts"], checkedAt: "2026-10-23T10:00:00Z", mainSha: "b".repeat(40) };
    const authors = {
      checkedAt: "2026-10-23T10:00:00Z", source: "git" as const, missing: [],
      commits: [{ sha: "abcdef1", authorName: "Ann", authorEmail: "ann@example.com", committerName: "Bob", committerEmail: "bob@example.com" }],
    };
    const observation = (over: Record<string, unknown> = {}) => ({
      state: "read" as const, observedAt: "2026-10-23T10:00:00Z", source: "github-plugin-read" as const,
      binding: { repoId: "r1", owner: "o", repo: "r", pr: 7, observedHeadSha: "c".repeat(40), claimedHeadSha: "c".repeat(40) },
      headMatch: "match" as const, truncated: false,
      checkRuns: [{ name: "lint", status: "completed", conclusion: "failure", url: null }, { name: "unit", status: "completed", conclusion: "success", url: null }],
      ...over,
    });
    const show = (meta: Record<string, unknown>, entryIds?: Set<string>) => {
      void entryIds;
      return render(
        <I18nProvider>
          <MessageItem message={msg({ role: "report", content: "done", meta: meta as never })} />
        </I18nProvider>,
      );
    };

    it("splits the agent claim from the hub check", () => {
      const { container } = show({ report, check, authors, github: { current: observation(), history: [] } });
      expect(screen.getByRole("heading", { name: "Agent claim" })).toBeTruthy();
      expect(screen.getByRole("heading", { name: "Hub check" })).toBeTruthy();
      expect(screen.getByText("This is the name in the report, not an authenticated identity.")).toBeTruthy();
      expect(screen.getByText(/Agent claims this was verified/).textContent).toContain("unit");
      expect(screen.getByText(/Agent says this was not verified/).textContent).toContain("e2e");
      expect(screen.getByText(/needs review/)).toBeTruthy();
      expect(screen.getByText("ann@example.com")).toBeTruthy();
      expect(screen.getByText("bob@example.com")).toBeTruthy();
      expect(screen.getByText("This is commit metadata, not an allow or deny decision.")).toBeTruthy();
      expect(screen.getByText("These check runs were read. v1 does not conclude that tests passed.")).toBeTruthy();
      const failed = screen.getByText(/lint/).closest(".itag") as HTMLElement;
      expect(failed.classList.contains("red")).toBe(true);
      expect(failed.closest("details")).toBeNull();
      const passed = screen.getAllByText(/unit/).map((n) => n.closest(".itag")).find(Boolean) as HTMLElement;
      expect(passed.classList.contains("red")).toBe(false);
      const claim = container.querySelector("[data-testid='report-claim']") as HTMLElement;
      const hubCheck = container.querySelector("[data-testid='report-hub']") as HTMLElement;
      expect(claim.textContent).toContain("cccccc");
      expect(claim.textContent).not.toContain("Commits checked");
      expect(hubCheck.textContent).toContain("On main");
      expect(claim.textContent).not.toContain("On main");
    });

    it("keeps the claimed head when the hub saw another head", () => {
      const other = observation({ headMatch: "mismatch", binding: { repoId: "r1", owner: "o", repo: "r", pr: 7, observedHeadSha: "d".repeat(40), claimedHeadSha: "c".repeat(40) } });
      const { container } = show({ report, check, authors, github: { current: other, history: [] } });
      expect((container.querySelector("[data-testid='report-claim']") as HTMLElement).textContent).toContain("cccccc");
      expect(screen.getByText("PR head differs from the claim")).toBeTruthy();
    });

    it("does not treat a failed read as the previous success", () => {
      const failed = observation({ state: "unavailable", reasonCode: "gh_logged_out", headMatch: null, checkRuns: [] });
      const old = observation({ checkRuns: [{ name: "build", status: "completed", conclusion: "success", url: null }] });
      const { container } = show({ report, check, authors, github: { current: failed, history: [old] } });
      expect(screen.getByText("There are no check runs from this read. There is no conclusion that tests passed.")).toBeTruthy();
      expect(screen.getByText("History")).toBeTruthy();
      const current = container.querySelector("[data-testid='github-current']") as HTMLElement;
      expect(current.textContent).not.toContain("success");
      expect(current.textContent).not.toContain("build");
      expect(current.textContent).toContain("gh_logged_out");
    });

    it("shows the three git lines when authors and github are absent", () => {
      show({ report: { agent: "codex", gitCommonDir: "/g", summary: "done", entries: [], commits: ["abcdef1"], files: [] }, check });
      expect(screen.getByText("Commits exist")).toBeTruthy();
      expect(screen.getByText("On main")).toBeTruthy();
      expect(screen.getByText("Files match")).toBeTruthy();
      expect(screen.getAllByText("This report has no hub record of this kind.")).toHaveLength(2);
    });

    it("names an entry id this workspace does not have, with one list read for every report on screen", async () => {
      vi.mocked(hub.getEntry).mockClear();
      vi.mocked(hub.listEntries).mockReset().mockResolvedValue([{ id: "R-1" }] as never);
      render(
        <I18nProvider>
          <MessageItem message={msg({ id: "m1", role: "report", content: "a", meta: { report, check } as never })} />
          <MessageItem message={msg({ id: "m2", role: "report", content: "b", meta: { report, check } as never })} />
        </I18nProvider>,
      );
      expect(await screen.findAllByText("No entry R-404 in this workspace")).toHaveLength(2);
      expect(screen.queryByRole("button", { name: "R-404" })).toBeNull();
      expect(screen.getAllByText("R-1")).toHaveLength(2);
      expect(hub.listEntries).toHaveBeenCalledTimes(1);
      expect(hub.getEntry).not.toHaveBeenCalled();
    });

    it("explains a GitHub read that was not requested apart from an empty read", () => {
      const none = observation({ state: "not_requested", binding: null, headMatch: null, checkRuns: [] });
      show({ report, check, authors, github: { current: none, history: [] } });
      expect(screen.getByText("The report claims no PR, so the hub did not read GitHub.")).toBeTruthy();
      expect(screen.getByText("There are no check runs from this read. There is no conclusion that tests passed.")).toBeTruthy();
      expect(screen.queryByText("This read returned no check runs. There is no conclusion that tests passed.")).toBeNull();
    });

    it("an empty read says there are no check runs", () => {
      show({ report, check, authors, github: { current: observation({ checkRuns: [] }), history: [] } });
      expect(screen.getByText("This read returned no check runs. There is no conclusion that tests passed.")).toBeTruthy();
    });
  });
  it("separates a quoted sender from the excerpt", () => {
    render(
      <I18nProvider>
        <MessageItem message={msg({ role: "user", content: "reply", meta: { quote: { messageId: "m0", role: "user", excerpt: "retry" } } })} />
      </I18nProvider>,
    );
    expect(screen.getByRole("button", { name: "You: retry" })).toBeTruthy();
  });
  it("shows a quoted notice in the page's language, and an old quote as stored (#507)", () => {
    const quoted = (quote: object) => render(<I18nProvider><MessageItem message={msg({ role: "user", content: "reply", meta: { quote: { messageId: "m0", role: "system", excerpt: "Processing failed: 出错了", ...quote } } as Message["meta"] })} /></I18nProvider>);
    quoted({ notice: { code: "task.failed", params: { reason: "model.stream-interrupted" } } });
    expect(screen.getByRole("button", { name: "System: Processing failed: The model's answer broke off before it was complete. Try again." })).toBeTruthy();
    quoted({});
    expect(screen.getByRole("button", { name: "System: Processing failed: 出错了" })).toBeTruthy();
  });
  it("ends a quote with … only when something was certainly cut (#507)", () => {
    const show = (quote: object) => {
      const { container, unmount } = render(<I18nProvider><MessageItem message={msg({ role: "user", content: "reply", meta: { quote: { messageId: "m0", role: "system", excerpt: "", ...quote } } as Message["meta"] })} /></I18nProvider>);
      const text = container.querySelector(".quote")!.textContent!;
      unmount();
      return text;
    };
    const failed = { notice: { code: "task.failed" } };
    expect(show({ ...failed, excerpt: "x".repeat(200) })).toBe(`System: Processing failed: ${"x".repeat(181)}…`);
    expect(show({ ...failed, excerpt: "x".repeat(181) })).toBe(`System: Processing failed: ${"x".repeat(181)}`);
    // The hub stores at most 200 characters: at exactly 200 nobody can tell whether it cut the text.
    expect(show({ role: "user", excerpt: "x".repeat(200) })).toBe(`You: ${"x".repeat(200)}`);
  });
});

describe("referenced entries (#403)", () => {
  const reply = (contextEntryIds?: string[]) => msg({ meta: { changes: [], askedQuestion: null, ...(contextEntryIds ? { contextEntryIds } : {}) } });
  const show = (message: Message, onOpenEntry?: (id: string) => void) =>
    render(<I18nProvider><MessageItem message={message} onOpenEntry={onOpenEntry} /></I18nProvider>);
  beforeEach(() => {
    vi.mocked(hub.listEntries).mockReset().mockResolvedValue([{ id: "R-1", title: "Export as CSV" }, { id: "D-2", title: "Use PGlite" }] as never);
  });

  it("lists the entries only after the disclosure is opened, and opens the clicked one", async () => {
    const onOpenEntry = vi.fn();
    show(reply(["R-1", "D-2"]), onOpenEntry);
    const summary = screen.getByText("Referenced 2 entries");
    expect(summary.closest("details")!.open).toBe(false);
    expect(hub.listEntries).not.toHaveBeenCalled();
    await userEvent.click(summary);
    expect(await screen.findByRole("button", { name: "R-1 Export as CSV" })).toBeTruthy();
    await userEvent.click(screen.getByRole("button", { name: "D-2 Use PGlite" }));
    expect(onOpenEntry).toHaveBeenCalledExactlyOnceWith("D-2");
  });

  it("marks an entry that no longer exists and does not link it", async () => {
    show(reply(["R-404"]));
    await userEvent.click(screen.getByText("Referenced 1 entry"));
    expect(await screen.findByText("Not found")).toBeTruthy();
    expect(screen.getByText("R-404")).toBeTruthy();
    expect(screen.queryByRole("button", { name: /R-404/ })).toBeNull();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("keeps ids as links when the entry list cannot be read", async () => {
    vi.mocked(hub.listEntries).mockRejectedValue(new Error("offline"));
    show(reply(["R-1"]));
    await userEvent.click(screen.getByText("Referenced 1 entry"));
    await waitFor(() => expect(hub.listEntries).toHaveBeenCalled());
    await act(async () => {});
    expect(screen.getByRole("button", { name: "R-1" })).toBeTruthy();
    expect(screen.queryByText("Not found")).toBeNull();
  });

  it.each([["an old reply", undefined], ["an empty list", []]])("shows nothing for %s", (_name, ids) => {
    show(reply(ids));
    expect(screen.queryByTestId("context-entries")).toBeNull();
  });
});

describe("system notices (#299 batch 2)", () => {
  const inLocale = (locale: string, message: Message) => {
    localStorage.setItem("nema.locale", locale);
    return render(<I18nProvider><MessageItem message={message} /></I18nProvider>);
  };
  afterEach(() => localStorage.removeItem("nema.locale"));
  const catalogRetry = /^(Retry|重试|再試行)$/;
  const stoppedNotice = (extra: { retried: boolean }) =>
    msg({ role: "system", taskId: "t1", content: "stored", meta: { notice: { code: "task.cancelled" } }, taskSource: { messageId: "m0", role: "user", excerpt: "Export", ran: true, ...extra } });

  it("renders an index notice in the page's language instead of the English fallback", () => {
    const content = "The code index for repository API is ready. You can now ask about the codebase.";
    inLocale("ja", msg({ role: "system", content, meta: { notice: { code: "repo.index.ready", params: { label: "API" } } } }));
    expect(screen.getByText("リポジトリ API のコードインデックスが完成しました。コードベースについて質問できます。")).toBeTruthy();
    expect(screen.queryByText(content)).toBeNull();
    expect(screen.queryByText("失敗")).toBeNull();
  });

  it("shows a stopped task in the page's language, without the failure styling (#395)", () => {
    const { container } = inLocale("ja", msg({ role: "system", taskId: "t1", content: "The task was stopped before it finished.", meta: { notice: { code: "task.cancelled" } } }));
    expect(screen.getByText("タスクは完了前に停止されました。")).toBeTruthy();
    expect(screen.queryByText("失敗")).toBeNull();
    expect(container.querySelector(".sysmsg.failed")).toBeNull();
  });

  it.each([
    ["en", "Unfinished answer", "This answer was not finished and is not kept as a reply.", "It was long, so only the beginning is kept."],
    ["zh", "未完成的回答", "这段回答没有写完，也没有保存为回复。", "内容较长，只保留了开头。"],
    ["ja", "未完成の回答", "この回答は途中で終わっており、返信としては保存されていません。", "長いため、冒頭だけを残しています。"],
  ])("keeps the unfinished answer folded below the reason and Retry (%s, #407)", async (locale, title, note, cut) => {
    const notice = (partial: unknown) => inLocale(locale, msg({ role: "system", taskId: "t1", content: "stored", meta: { notice: { code: "task.failed" }, partial } as unknown as Message["meta"] }));
    expect(notice({ text: 5 }).container.querySelector("details")).toBeNull();
    const { container } = notice({ text: "Regions come **first**", truncated: true });
    const details = screen.getByText(title).closest("details")!;
    expect([details.open, container.textContent!.includes("Regions")]).toEqual([false, false]);
    expect(container.querySelector(".sysmsg-content + details")).toBe(details); // Retry is in the header
    await userEvent.click(screen.getByText(title));
    expect((await screen.findByText("first")).tagName).toBe("STRONG");
    expect([...details.querySelectorAll("p.kmeta")].map((p) => p.textContent)).toEqual([note, cut]);
  });

  it("names the message a stopped or failed task was for, and jumps to it (#450)", async () => {
    const onJump = vi.fn();
    const notice = (code: string, ran: boolean, role: "user" | "system" = "user") => msg({ role: "system", taskId: "t1", content: "stored", meta: { notice: { code } }, taskSource: { messageId: "m0", role, excerpt: `Export\n${"x".repeat(60)}`, ran } });
    const show = (m: Message) => render(<I18nProvider><MessageItem message={m} onJump={onJump} /></I18nProvider>);
    const { unmount } = show(notice("task.failed", true));
    await userEvent.click(screen.getByRole("button", { name: `Message: Export ${"x".repeat(33)}…` }));
    expect(onJump).toHaveBeenCalledWith("m0");
    unmount();
    const { unmount: second } = show(notice("task.cancelled", true));
    expect(screen.getByText("The task was stopped before it finished.")).toBeTruthy();
    second();
    show(notice("task.cancelled", false, "system"));
    expect(screen.getByText("The task was cancelled while it was waiting in the queue.")).toBeTruthy();
    expect(screen.queryByRole("button", { name: /^Message: / })).toBeNull();
  });

  it("leads a failed work package generation to its package instead of offering Retry (#473)", async () => {
    const onOpenEntry = vi.fn();
    const show = (workpackage: string) => render(<I18nProvider><MessageItem onOpenEntry={onOpenEntry} message={msg({ role: "system", taskId: "t1", content: "stored", meta: { notice: { code: "task.failed" } }, taskSource: { messageId: "m0", role: "system", excerpt: "x", ran: true, workpackage } })} /></I18nProvider>);
    const { unmount } = show("W-3");
    await userEvent.click(screen.getByRole("button", { name: "Open W-3" }));
    expect(onOpenEntry).toHaveBeenCalledExactlyOnceWith("W-3");
    expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();
    unmount();
    show("");
    expect(screen.getAllByRole("button").map((b) => b.textContent)).toEqual(["Quote"]);
  });

  it("styles an index failure notice as a failure, and prefers the stored graphify reason", () => {
    const content = "The code index for repository API did not finish. You cannot ask about the codebase yet.";
    const { unmount } = inLocale("zh", msg({ role: "system", content, meta: { notice: { code: "repo.index.failed", params: { label: "API" } } } }));
    expect(screen.getByText("失败")).toBeTruthy();
    expect(screen.getByText("仓库 API 的代码索引没有完成，暂时还不能询问代码库。")).toBeTruthy();
    unmount();

    inLocale("ja", msg({
      role: "system",
      content,
      meta: { repoIndexFailure: { label: "API", error: { code: "graphify-interrupted" } }, notice: { code: "repo.index.failed", params: { label: "API" } } } as unknown as Message["meta"],
    }));
    expect(screen.getByText("API のインデックスを作成できませんでした。Graphify の処理が中断されました。")).toBeTruthy();
  });

  it("falls back to the stored text when the catalog has no entry for the code, never to a blank or a key", () => {
    const content = "Something a newer hub said.";
    inLocale("en", msg({ role: "system", content, meta: { notice: { code: "future.notice", params: { x: 1 } } } }));
    expect(screen.getByText(content)).toBeTruthy();
    expect(screen.queryByText("notice.future.notice")).toBeNull();
  });

  it("renders the stored text when the notice cannot be read", () => {
    const content = "仓库 API 的代码索引已完成，可以开始询问代码库。";
    inLocale("en", msg({ role: "system", content, meta: { notice: { code: "Not A Code!" } } as unknown as Message["meta"] }));
    expect(screen.getByText(content)).toBeTruthy();
  });

  it("names a coded task failure's reason in the page's language", () => {
    inLocale("zh", msg({
      role: "system",
      taskId: "t1",
      content: "Processing failed: The connected daemon does not support attachments. Upgrade the CLI.",
      meta: { notice: { code: "task.failed", params: { reason: "daemon.no-attachments" } } },
    }));
    expect(screen.getByText("失败")).toBeTruthy();
    expect(screen.getByText("处理失败：当前 daemon 不支持附件，请升级 CLI。")).toBeTruthy();
  });

  it.each([
    ["en", "Processing failed: The model API returned an error: HTTP 400: bad input\nTry again later. If it keeps failing, check the model and the account in App settings → Model."],
    ["zh", "处理失败：模型接口返回错误：HTTP 400: bad input\n请稍后重试。如果一直失败，请在应用设置 → 模型里检查模型和账户。"],
    ["ja", "処理に失敗しました：モデル API がエラーを返しました：HTTP 400: bad input\nしばらくしてから再試行してください。何度も失敗する場合は、アプリ設定 → モデルでモデルとアカウントを確認してください。"],
  ])("names a next step after the provider's own error text (%s, #507)", (locale, text) => {
    const { container } = inLocale(locale, msg({ role: "system", taskId: "t1", content: "stored", meta: { notice: { code: "task.failed", params: { reason: "model.api-error", detail: "HTTP 400: bad input" } } } }));
    expect(container.querySelector(".sysmsg-content")!.textContent).toBe(text);
  });

  it("uses the reason's params for a coded failure", () => {
    inLocale("ja", msg({
      role: "system",
      taskId: "t1",
      content: "Processing failed: Work package W-3 not found.",
      meta: { notice: { code: "task.failed", params: { reason: "workpackage.not-found", id: "W-3" } } },
    }));
    expect(document.body.textContent).toContain("処理に失敗しました：");
    expect(document.body.textContent).toContain("W-3");
    expect(document.body.textContent).not.toContain("Processing failed");
  });

  it("keeps an uncoded failure's error text inside the localised sentence, with its recovery command", async () => {
    const user = userEvent.setup();
    inLocale("ja", msg({
      role: "system",
      taskId: "t1",
      content: "Processing failed: 未登录直连 Codex，请在终端运行 nema auth login",
      meta: { notice: { code: "task.failed" } },
    }));
    expect(screen.getByText("失敗")).toBeTruthy();
    expect(document.body.textContent).toContain("処理に失敗しました：未登录直连 Codex");
    expect(document.body.textContent).not.toContain("Processing failed");
    expect(screen.getByText("nema auth login", { selector: "code" })).toBeTruthy();
    await user.click(screen.getAllByRole("button").find((b) => b.getAttribute("aria-label")?.includes("nema auth login"))!);
    expect(await navigator.clipboard.readText()).toBe("nema auth login");
  });

  it("retries a failed task from its notice and keeps the raw error on screen (#397)", async () => {
    const user = userEvent.setup();
    vi.mocked(hub.retryTask).mockResolvedValueOnce({ task: { id: "t2" } } as never);
    inLocale("zh", msg({ role: "system", taskId: "t1", content: "Processing failed: spawn codex ENOENT", meta: { notice: { code: "task.failed" } } }));
    await user.click(screen.getByRole("button", { name: "重试" }));
    expect(hub.retryTask).toHaveBeenCalledWith("w1", "t1");
    expect(await screen.findByText("已重新排队")).toBeTruthy();
    const button = screen.getByRole("button", { name: "重试" });
    expect(button.getAttribute("aria-disabled")).toBe("true");
    expect(document.activeElement).toBe(button);
    await user.keyboard("{Enter}");
    expect(hub.retryTask).toHaveBeenCalledTimes(1);
    expect(document.body.textContent).toContain("spawn codex ENOENT");
  });

  it.each([
    ["en", "Details", "Original error", "Copy original error", "Copied"],
    ["zh", "详情", "原始报错", "复制原始报错", "已复制"],
    ["ja", "詳細", "元のエラー", "元のエラーをコピー", "コピーしました"],
  ])("keeps a worded failure's original error folded, as plain text to copy (%s, #397)", async (locale, title, name, copy, copied) => {
    const user = userEvent.setup();
    const raw = "  模型接口错误：**HTTP 500**\n<b>/tmp/x</b> run nema auth login ";
    const { container } = inLocale(locale, msg({ role: "system", taskId: "t1", content: `Processing failed: ${raw}`, meta: { notice: { code: "task.failed", params: { reason: "model.stream-interrupted" } }, partial: { text: "Half" } } as unknown as Message["meta"] }));
    const details = screen.getByText(title).closest("details")!;
    expect([details.open, container.textContent!.includes("HTTP 500")]).toEqual([false, false]);
    expect(container.querySelector(".sysmsg-content + details")).toBe(details);
    expect(details.nextElementSibling).toBe(screen.getByTestId("unfinished-answer"));
    await user.click(screen.getByText(title));
    const box = await screen.findByRole("group", { name });
    expect([box.textContent, box.children.length, box.tabIndex]).toEqual([raw, 0, 0]);
    await user.click(screen.getByRole("button", { name: copy }));
    expect(await navigator.clipboard.readText()).toBe(raw);
    expect(await screen.findByText(copied)).toBeTruthy();
    vi.spyOn(navigator.clipboard, "writeText").mockRejectedValueOnce(new Error("denied"));
    await user.click(screen.getByRole("button", { name: copy }));
    expect(await within(details).findByText(/^Copy failed\. Select the error|^复制失败，请选中报错|エラーを選択して/)).toBeTruthy();
  });

  it.each([
    ["a failure without a code", "Processing failed: spawn ENOENT", { notice: { code: "task.failed" } }],
    ["a code this page does not know", "Processing failed: spawn ENOENT", { notice: { code: "task.failed", params: { reason: "future.code" } } }],
    ["a code whose params are missing", "Processing failed: spawn ENOENT", { notice: { code: "task.failed", params: { reason: "workpackage.not-found" } } }],
    ["the same sentence", "Processing failed: The host daemon is not connected.", { notice: { code: "task.failed", params: { reason: "daemon.not-connected" } } }],
    ["an empty error", "Processing failed: ", { notice: { code: "task.failed", params: { reason: "daemon.not-connected" } } }],
    ["a shown detail behind a fixed phrase", "Processing failed: 模型接口错误：HTTP 500: overloaded", { notice: { code: "task.failed", params: { reason: "model.api-error", detail: "HTTP 500: overloaded" } } }],
    ["an interrupted task", "stored", { notice: { code: "task.interrupted", params: { retries: 3 } } }],
    ["a stopped task", "stored", { notice: { code: "task.cancelled" } }],
    ["an index failure", "stored", { repoIndexFailure: { label: "API", error: { code: "graphify-interrupted" } }, notice: { code: "repo.index.failed", params: { label: "API" } } }],
    ["an index failure without a reason", "stored", { notice: { code: "repo.index.failed", params: { label: "API" } } }],
    ["a message stored before notices", "处理失败：spawn ENOENT", null],
  ])("offers no original error for %s (#397)", (_name, content, meta) => {
    inLocale("en", msg({ role: "system", taskId: "t1", content, meta: meta as unknown as Message["meta"] }));
    expect(screen.queryByTestId("original-error")).toBeNull();
  });

  it.each([
    ["more after the detail", "模型接口错误：HTTP 500: overloaded (more)", { reason: "model.api-error", detail: "HTTP 500: overloaded" }],
    ["an empty detail", "模型接口错误：", { reason: "model.api-error", detail: "" }],
    ["a detail the notice does not show", "模型接口错误：HTTP 500", { reason: "model.stream-interrupted", detail: "HTTP 500" }],
  ])("still offers an original error with %s (#397)", (_name, error, params) => {
    inLocale("en", msg({ role: "system", taskId: "t1", content: `Processing failed: ${error}`, meta: { notice: { code: "task.failed", params } } as unknown as Message["meta"] }));
    expect(screen.getByTestId("original-error")).toBeTruthy();
  });

  it.each([["en", "This message was queued again later"], ["zh", "这条消息后来已重新排队"], ["ja", "このメッセージは再度受け付けられました"]])("says that the message was queued again, without Retry (%s, #450)", (locale, text) => {
    inLocale(locale, stoppedNotice({ retried: true }));
    expect(screen.getByRole("status").textContent).toBe(text);
    expect(screen.queryByRole("button", { name: catalogRetry })).toBeNull();
  });

  it("follows a retry made in another window, and only a later task of its own message (#450)", () => {
    vi.stubGlobal("EventSource", FakeEventSource);
    FakeEventSource.reset();
    inLocale("en", stoppedNotice({ retried: false }));
    const send = (id: string, messageId: string, status: string) =>
      act(() => FakeEventSource.instances[0]!.send({ type: "task.updated", task: { id, messageId, status, workspaceId: "w1", threadId: null, error: null } }));
    send("t1", "m0", "queued");
    send("t9", "other", "queued");
    send("t0", "m0", "failed");
    expect(screen.getByRole("button", { name: catalogRetry })).toBeTruthy();
    send("t2", "m0", "queued");
    expect(screen.queryByRole("button", { name: catalogRetry })).toBeNull();
    expect(screen.getByRole("status").textContent).toBe("This message was queued again later");
  });

  it("puts Retry before Quote, and the visible history button before Edit and Quote (#506)", () => {
    const { container } = inLocale("en", stoppedNotice({ retried: false }));
    expect([...container.querySelectorAll(".sysmsg-header button")].map((b) => b.textContent)).toEqual(["Retry", "Quote"]);
    const user = inLocale("en", msg({ role: "user", content: "hi", editedAt: "2026-12-25T00:00:00.000Z" }));
    expect([...user.container.querySelectorAll(".who button")].map((b) => b.textContent)).toEqual(["Edited", "Edit", "Quote"]);
  });

  it.each(["en", "zh", "ja"])("copies both OpenCode sign-in commands (%s, #506)", (locale) => {
    const { container } = inLocale(locale, msg({ role: "system", taskId: "t1", content: "x", meta: { notice: { code: "task.failed", params: { reason: "opencode.sign-in-failed" } } } as unknown as Message["meta"] }));
    expect([...container.querySelectorAll(".sysmsg-command code")].map((c) => c.textContent)).toEqual(["opencode auth login", "nema config set model"]);
  });

  it("does not offer a model command cut off before its model name (#506)", () => {
    const { container } = inLocale("en", msg({ role: "system", taskId: "t1", content: "Processing failed: run nema config set model gpt-5", meta: { notice: { code: "task.failed" } } as unknown as Message["meta"] }));
    expect(container.querySelector(".sysmsg-command")).toBeNull();
  });

  it.each([["stays in the notice", false], ["is left alone when the user has gone elsewhere", true]])("the focus %s when Retry goes (#464)", (_name, away) => {
    vi.stubGlobal("EventSource", FakeEventSource);
    FakeEventSource.reset();
    inLocale("en", stoppedNotice({ retried: false }));
    screen.getByRole("button", { name: away ? /Export/ : "Retry" }).focus();
    const before = document.activeElement;
    act(() => FakeEventSource.instances[0]!.send({ type: "task.updated", task: { id: "t2", messageId: "m0", status: "queued", workspaceId: "w1", threadId: null, error: null } }));
    expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();
    expect(document.activeElement).toBe(away ? before : screen.getByRole("status"));
  });

  it("explains a refused retry in the page's language, and offers none without a task or for other notices", async () => {
    const user = userEvent.setup();
    vi.mocked(hub.retryTask).mockRejectedValueOnce(new hub.HubError(409, "message is still being processed"));
    const { unmount } = inLocale("ja", msg({ role: "system", taskId: "t1", content: "stopped", meta: { notice: { code: "task.cancelled" } } }));
    await user.click(screen.getByRole("button", { name: "再試行" }));
    expect((await screen.findByRole("alert")).textContent).toBe("このメッセージはすでに再処理中です");
    expect(screen.getByRole("button", { name: "再試行" }).hasAttribute("aria-disabled")).toBe(false);
    unmount();
    const { unmount: second } = inLocale("en", msg({ role: "system", taskId: null, content: "Processing failed: x", meta: { notice: { code: "task.failed" } } }));
    expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();
    second();
    inLocale("en", msg({ role: "system", taskId: "t1", content: "x", meta: { notice: { code: "repo.index.failed", params: { label: "API" } } } as unknown as Message["meta"] }));
    expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();
  });

  describe("routing, credential and account failures (#299 batch 3a)", () => {
    const failed = (content: string, params: Record<string, string | number>) => msg({
      role: "system",
      taskId: "t1",
      content: `Processing failed: ${content}`,
      meta: { notice: { code: "task.failed", params } } as unknown as Message["meta"],
    });

    it("a missing login is shown in the page's language and its command stays copyable", async () => {
      const user = userEvent.setup();
      inLocale("en", failed("未登录直连 Codex，请在终端运行 nema auth login", { reason: "auth.not-logged-in" }));
      // The command is split out as a copyable element, so the sentence is checked around it.
      expect(document.body.textContent).toContain("Processing failed: You are not logged in to direct Codex. Run nema auth login");
      expect(document.body.textContent).toContain(" in a terminal.");
      expect(document.body.textContent).not.toContain("未登录");
      await user.click(screen.getAllByRole("button").find((b) => b.getAttribute("aria-label")?.includes("nema auth login"))!);
      expect(await navigator.clipboard.readText()).toBe("nema auth login");
    });

    it("a refusal names the account from its params", () => {
      inLocale("ja", failed("账户「Work」 还没有凭据，请在设置页填写后再运行。", { reason: "route.refusal.credential-missing", account: "Work" }));
      expect(document.body.textContent).toContain("処理に失敗しました：アカウント「Work」にはまだ認証情報がありません。");
      expect(document.body.textContent).not.toContain("还没有凭据");
    });

    it("the built-in account is named in the page's language, in one name and in a list; other names stay (#507)", () => {
      const first = inLocale("en", failed("账户「默认账户」 还没有凭据。", { reason: "route.refusal.credential-missing", account: "默认账户" }));
      expect(document.body.textContent).toContain("Account “Default account” has no credential yet.");
      first.unmount();
      const second = inLocale("ja", failed("…", { reason: "route.refusal.no-candidate-excluded", adapter: "codex-direct", disabled: "我的默认账户, 默认账户" }));
      expect(document.body.textContent).toContain("我的默认账户, 既定のアカウント");
      second.unmount();
      inLocale("en", failed("…", { reason: "route.refusal.no-capable-account", needs: "pdf", accounts: "默认账户, Work" }));
      expect(document.body.textContent).toContain("Default account, Work");
    });

    it("accounts set aside are listed by reason, each reason in the page's language", () => {
      inLocale("en", failed("没有可用的 codex-direct 账户，无法自动选择：…", {
        reason: "route.refusal.no-candidate-excluded", adapter: "codex-direct", disabled: "Off, AlsoOff", cooling: "Busy",
      }));
      expect(document.body.textContent).toContain(
        "No codex-direct account is available, so none can be chosen automatically: Off, AlsoOff (disabled); Busy (recently rate limited, cooling down). Check",
      );
    });

    it("the attachment kinds no account declares are worded in the page's language", () => {
      inLocale("zh", failed("没有账户声明支持图片、PDF，无法自动选择：…", { reason: "route.refusal.no-capable-account", needs: "image,pdf", accounts: "Work" }));
      expect(document.body.textContent).toContain("处理失败：没有账户声明支持图片、PDF，无法自动选择：Work 没有声明这项能力。");
    });

    it("a list it cannot read shows the stored text, never a raw placeholder", () => {
      const content = "没有账户声明支持视频，无法自动选择。";
      const first = inLocale("en", failed(content, { reason: "route.refusal.no-capable-account", needs: "video", accounts: "Work" }));
      expect(document.body.textContent).toContain(`Processing failed: ${content}`);
      expect(document.body.textContent).not.toContain("{needs}");
      first.unmount();
      inLocale("en", failed("没有可用的 codex-direct 账户", { reason: "route.refusal.no-candidate-excluded", adapter: "codex-direct" }));
      expect(document.body.textContent).toContain("Processing failed: 没有可用的 codex-direct 账户");
      expect(document.body.textContent).not.toContain("{excluded}");
    });

    // The params exactly as the hub stores them: the failure's own params, then its code as `reason`. A failure
    // param named `reason` would be overwritten and the sentence would fall back to the stored text (audit id 579).
    it("an unusable accounts file names its diagnostic in every language, as the hub stores it", () => {
      const stored = "账户设置文件不可用（corrupt），已停止运行任务以免用错账户。请修好或移走 accounts.json 后重试。";
      const expected = {
        en: "Processing failed: The account settings file is not usable (corrupt). Tasks were stopped",
        zh: "处理失败：账户设置文件不可用（corrupt），已停止运行任务以免用错账户。请修好或移走 accounts.json 后重试。",
        ja: "処理に失敗しました：アカウント設定ファイルを使用できません（corrupt）。",
      };
      for (const [locale, text] of Object.entries(expected)) {
        const { unmount } = inLocale(locale, failed(stored, { detail: "corrupt", reason: "accounts.file-unusable" }));
        expect(document.body.textContent, locale).toContain(text);
        expect(document.body.textContent, locale).not.toContain("{detail}");
        // The fallback keeps the English prefix; a filled sentence never does outside English.
        if (locale !== "en") expect(document.body.textContent, locale).not.toContain("Processing failed");
        if (locale !== "zh") expect(document.body.textContent, locale).not.toContain(stored);
        unmount();
      }
    });

    it("a refused Windows ACL names the file and the helper's reason word in every language (audit id 634)", () => {
      const stored = "key: 无法验证私有 Windows ACL / cannot verify private Windows ACL (Non-private ACL)";
      const expected = {
        en: "Processing failed: The file key was refused: its private Windows ACL could not be verified (Non-private ACL).",
        zh: "处理失败：key 文件已拒绝：无法验证其私有 Windows ACL（Non-private ACL）。",
        ja: "処理に失敗しました：ファイル key を拒否しました：非公開の Windows ACL を確認できません（Non-private ACL）。",
      };
      for (const [locale, text] of Object.entries(expected)) {
        const { unmount } = inLocale(locale, failed(stored, { file: "key", acl: "Non-private ACL", reason: "secret.file-acl-unverifiable" }));
        expect(document.body.textContent, locale).toContain(text);
        expect(document.body.textContent, locale).not.toContain(stored);
        unmount();
      }
    });

    it("the BYOK model command keeps its placeholder and stays copyable", () => {
      inLocale("en", failed("BYOK 需要指定模型，请运行 nema config set model <名称>", { reason: "auth.byok-model-required" }));
      expect(document.body.textContent).toContain("Processing failed: BYOK needs a model. Run nema config set model <名称>");
      expect(screen.getByRole("button", { name: "Copy command: nema config set model <名称>" })).toBeTruthy();
    });
  });

  describe("attachment failures (#299 batch 3b)", () => {
    const failed = (content: string, params: Record<string, string | number>) => msg({
      role: "system",
      taskId: "t1",
      content: `Processing failed: ${content}`,
      meta: { notice: { code: "task.failed", params } } as unknown as Message["meta"],
    });

    it("a one-name failure is a whole sentence in every language", () => {
      const stored = "附件「gone.png」已被删除或文件已丢失，任务没有继续";
      const expected = {
        en: "Processing failed: Attachment “gone.png” was deleted or its file is missing, so the task did not continue.",
        zh: "处理失败：附件「gone.png」已被删除或文件已丢失，任务没有继续。",
        ja: "処理に失敗しました：添付ファイル「gone.png」は削除されたか、ファイルが失われているため、タスクを続行しませんでした。",
      };
      for (const [locale, text] of Object.entries(expected)) {
        const { unmount } = inLocale(locale, failed(stored, { name: "gone.png", reason: "attachment.gone" }));
        expect(document.body.textContent, locale).toContain(text);
        if (locale !== "en") expect(document.body.textContent, locale).not.toContain("Processing failed");
        unmount();
      }
    });

    it("numeric params fill the size mismatch", () => {
      inLocale("en", failed("附件「img.png」的大小与记录不符（11 ≠ 12 字节）", { name: "img.png", actual: 11, expected: 12, reason: "attachment.size-mismatch" }));
      expect(document.body.textContent).toContain("Attachment “img.png” does not match its record in size (11 ≠ 12 bytes).");
    });

    it("a one-kind refusal quotes and joins the names in the page's language, way out included", () => {
      const stored = "尚未确认当前适配器 claude-code 会把PDF交给模型：「a.pdf」、「b.pdf」。请切换到 codex-direct，或把内容转成图片或文本后再发。";
      const params = { adapter: "claude-code", names: "a.pdf/b.pdf", reason: "attachment.support-unknown.pdf" };
      const en = inLocale("en", failed(stored, params));
      expect(document.body.textContent).toContain(
        "Processing failed: It is not yet confirmed that the current adapter claude-code passes PDFs to the model: “a.pdf”, “b.pdf”. Switch to codex-direct, or convert",
      );
      expect(document.body.textContent).not.toContain("尚未确认");
      en.unmount();
      inLocale("ja", failed(stored, params));
      expect(document.body.textContent).toContain("現在のアダプター claude-code が PDF をモデルに渡すかはまだ確認できていません：「a.pdf」、「b.pdf」。");
    });

    it("names cut for length end with a count, not a quoted '+N'", () => {
      inLocale("en", failed("…", { adapter: "x", names: "a.png/+3", reason: "attachment.unsupported.image" }));
      expect(document.body.textContent).toContain("does not support images: “a.png”, 3 more.");
    });

    it("several refused kinds are one sentence per kind", () => {
      inLocale("en", failed("…", {
        adapter: "x", image: "unsupported", imageNames: "a.png", pdf: "unknown", pdfNames: "spec.pdf", reason: "attachment.refused-kinds",
      }));
      expect(document.body.textContent).toContain("Processing failed: The current adapter x does not support images: “a.png”.");
      expect(document.body.textContent).toContain(" It is not yet confirmed that the current adapter x passes PDFs to the model: “spec.pdf”.");
    });

    it("a provider rejection keeps the provider's own text", () => {
      inLocale("en", failed("你的提供商或模型拒绝了这份 PDF（「spec.pdf」）。…", {
        name: "spec.pdf", detail: "HTTP 400：File input is not supported for this model.", reason: "attachment.rejected.pdf",
      }));
      expect(document.body.textContent).toContain(
        "Processing failed: Your provider or model rejected this PDF (“spec.pdf”). The provider said: HTTP 400：File input is not supported for this model.",
      );
    });

    it("a list or kind it cannot read shows the stored text, never a raw placeholder", () => {
      const stored = "当前适配器 x 不支持视频：「a」。";
      const first = inLocale("en", failed(stored, { adapter: "x", image: "sideways", imageNames: "a", reason: "attachment.refused-kinds" }));
      expect(document.body.textContent).toContain(`Processing failed: ${stored}`);
      expect(document.body.textContent).not.toContain("{reasons}");
      first.unmount();
      inLocale("en", failed(stored, { adapter: "x", names: "", reason: "attachment.unsupported.image" }));
      expect(document.body.textContent).toContain(`Processing failed: ${stored}`);
      expect(document.body.textContent).not.toContain("{names}");
    });
  });

  it("names the failed task's account and model from meta.route, never as a command", () => {
    const route = { accountId: "acct_abc1234567", accountName: "nema auth github", model: "gpt-5.5", mode: "manual" as const, reason: "user_message" as const };
    inLocale("en", msg({
      role: "system",
      taskId: "t1",
      content: "Processing failed: 订阅额度已用完",
      meta: { notice: { code: "task.failed" }, route } as unknown as Message["meta"],
    }));
    expect(document.body.textContent).toContain("Processing failed: 订阅额度已用完 (account “nema auth github” · gpt-5.5)");
    expect(screen.queryByRole("button", { name: /Copy command/ })).toBeNull();
  });

  it.each([["en", "Default account"], ["ja", "既定のアカウント"], ["zh", "默认账户"]])("names the built-in account in %s, also in a failure and an attempt (#507)", async (locale, name) => {
    const stored = { accountId: "acct_abc1234567", accountName: "默认账户", model: "gpt-5.5", mode: "auto", reason: "auto_primary", attempts: [{ accountId: "acct_0000000001", accountName: "默认账户", model: "m", failure: "quota" }] };
    const reply = inLocale(locale, msg({ meta: { changes: [], askedQuestion: null, route: stored } as never }));
    await userEvent.click(screen.getAllByRole("button").find((b) => b.getAttribute("aria-expanded") === "false" && b.closest(".route"))!);
    expect(screen.getByTestId("route-line").textContent).toContain(`${name} · gpt-5.5`);
    expect(screen.getByTestId("route-attempts").textContent).toContain(`${name} · m`);
    reply.unmount();
    inLocale(locale, msg({ role: "system", taskId: "t1", content: "x", meta: { notice: { code: "task.failed" }, route: stored } as unknown as Message["meta"] }));
    expect(document.querySelector(".sysmsg-content")!.textContent).toContain(name);
  });

  it("renders an interrupted task in the page's language", () => {
    inLocale("zh", msg({
      role: "system",
      taskId: "t1",
      content: "Processing failed: The task was interrupted and did not finish after 3 automatic retries. Send the message again.",
      meta: { notice: { code: "task.interrupted", params: { retries: 3 } } },
    }));
    expect(screen.getByText("失败")).toBeTruthy();
    expect(screen.getByText("处理失败：任务被中断，自动重试 3 次后仍未完成。请重新发送这条消息。")).toBeTruthy();
  });

  it("shows a diagram task as an instruction with its repository, not the model's instruction text", () => {
    const content = "为仓库 API（repo_x）画架构图：用 code__ 函数读代码，用 diagram__save 保存，type 为 architecture。";
    inLocale("en", msg({ role: "system", content, meta: { notice: { code: "system.task.diagram", params: { label: "API", repoId: "repo_x" } } } }));
    expect(screen.getByText("Task instruction")).toBeTruthy();
    const repository = screen.getByRole("group", { name: "Repository" });
    expect(within(repository).getByText("API")).toBeTruthy();
    expect(within(repository).getByText("repo_x")).toBeTruthy();
    expect(screen.getByText("Draw the architecture diagram of repository API.")).toBeTruthy();
    expect(screen.queryByText(content)).toBeNull();
  });

  it("shows the other system tasks from their codes", () => {
    const { unmount } = inLocale("en", msg({ role: "system", content: "用户要求更新代码图 G-1：…", meta: { notice: { code: "system.task.diagramUpdate", params: { id: "G-1" } } } }));
    expect(screen.getByText("Update code diagram G-1 with the code changes since it was drawn.")).toBeTruthy();
    expect(screen.getByText("Task instruction")).toBeTruthy();
    unmount();
    const second = inLocale("ja", msg({ role: "system", content: "上报 m9 的提交已核对…", meta: { notice: { code: "system.task.commitsChecked", params: { messageId: "m9" } } } }));
    expect(document.body.textContent).toContain("報告 m9 のコミットを照合しました");
    second.unmount();
    inLocale("en", msg({
      role: "system",
      content: "主分支有新提交但没有收到上报…",
      meta: { notice: { code: "system.task.uncoveredCommits", params: { label: "API", repoId: "repo_x", count: 2, commits: "aaa, bbb" } } },
    }));
    expect(document.body.textContent).toContain("The main branch of repository API has 2 new commit(s) without a report: aaa, bbb.");
  });

  it("shows a work package generation task from its notice, and an older one from its stored text (#299 batch 4)", () => {
    const content = "为 W-2 生成开发包，覆盖 R-1、R-3。";
    const first = inLocale("en", msg({ role: "system", content, meta: { notice: { code: "system.task.workpackage", params: { id: "W-2", requirements: "R-1, R-3" } } } }));
    expect(screen.getByText("Generate work package W-2, covering R-1, R-3.")).toBeTruthy();
    expect(screen.getByText("Task instruction")).toBeTruthy();
    expect(screen.queryByText(content)).toBeNull();
    first.unmount();
    inLocale("en", msg({ role: "system", content, meta: null }));
    expect(screen.getByText(content)).toBeTruthy();
  });

  it("renders a follow-up card from its notice and keeps the question box", () => {
    vi.mocked(hub.getEntry).mockResolvedValue({ id: "Q-4", kind: "question", status: "open", title: "Which DB?", body: "pick one" } as never);
    inLocale("zh", msg({
      role: "system",
      threadId: "t1",
      content: "Follow-up Q-4: Which DB?",
      meta: { changes: [], askedQuestion: { id: "Q-4", title: "Which DB?", body: "pick one" }, notice: { code: "question.followUp", params: { id: "Q-4", title: "Which DB?" } } } as unknown as Message["meta"],
    }));
    expect(screen.getByText("追问 Q-4：Which DB?")).toBeTruthy();
    expect(screen.queryByText("Follow-up Q-4: Which DB?")).toBeNull();
    // The question card itself still renders below the notice.
    expect(screen.getByText("pick one")).toBeTruthy();
  });

  it("falls back to the stored text when a known notice is missing a param it needs", () => {
    const content = "The code index for repository API is ready. You can now ask about the codebase.";
    inLocale("ja", msg({ role: "system", content, meta: { notice: { code: "repo.index.ready" } } }));
    expect(screen.getByText(content)).toBeTruthy();
    expect(document.body.textContent).not.toContain("{label}");
  });

  it("falls back to the stored text when a known notice's param has an invalid type", () => {
    const content = "The code index for repository API is ready. You can now ask about the codebase.";
    inLocale("en", msg({ role: "system", content, meta: { notice: { code: "repo.index.ready", params: { label: {} } } } as unknown as Message["meta"] }));
    expect(screen.getByText(content)).toBeTruthy();
    expect(document.body.textContent).not.toContain("{label}");
  });

  it("falls back to the stored failure when a coded reason is missing its param", () => {
    const content = "Processing failed: Work package W-3 not found.";
    inLocale("en", msg({
      role: "system",
      taskId: "t1",
      content,
      meta: { notice: { code: "task.failed", params: { reason: "workpackage.not-found" } } },
    }));
    expect(screen.getByText(content)).toBeTruthy();
    expect(document.body.textContent).not.toContain("{id}");
  });

  // The English template's prefix equals the stored one, so only another language tells the stored-text fallback
  // apart from re-wrapping the stored detail in the localised sentence.
  it.each([
    ["zh", "missing", {}],
    ["ja", "missing", {}],
    ["zh", "non-scalar", { id: {} }],
    ["ja", "non-scalar", { id: {} }],
  ])("shows the whole stored failure in %s when a known reason's param is %s", (locale, _case, extra) => {
    const content = "Processing failed: Work package W-3 not found.";
    const { container } = inLocale(locale, msg({
      role: "system",
      taskId: "t1",
      content,
      meta: { notice: { code: "task.failed", params: { reason: "workpackage.not-found", ...extra } } } as unknown as Message["meta"],
    }));
    expect(container.querySelector(".sysmsg-content")?.textContent).toBe(content);
  });

  it("keeps an uncoded failure in the localised sentence in zh, with its recovery command", () => {
    const { container } = inLocale("zh", msg({
      role: "system",
      taskId: "t1",
      content: "Processing failed: Codex is not signed in. Run nema auth login",
      meta: { notice: { code: "task.failed" } },
    }));
    // The copy button's label follows the command inside the same element.
    expect(container.querySelector(".sysmsg-content")?.textContent).toMatch(/^处理失败：Codex is not signed in\. Run nema auth login/);
    expect(document.body.textContent).not.toContain("Processing failed");
    expect(screen.getByText("nema auth login", { selector: "code" })).toBeTruthy();
  });

  it("shows no account line for a stored route that is not a whole route decision", () => {
    const content = "Processing failed: 订阅额度已用完";
    const { container } = inLocale("en", msg({
      role: "system",
      taskId: "t1",
      content,
      meta: { notice: { code: "task.failed" }, route: {} } as unknown as Message["meta"],
    }));
    expect(container.querySelector(".sysmsg-content")?.textContent).toBe(content);
    expect(document.body.textContent).not.toContain("undefined");
  });

  it("keeps a command-like repository label in an index failure as plain text", () => {
    const content = "The code index for repository codex login did not finish. You cannot ask about the codebase yet.";
    inLocale("en", msg({ role: "system", content, meta: { notice: { code: "repo.index.failed", params: { label: "codex login" } } } }));
    expect(screen.getByText("Failure")).toBeTruthy();
    expect(screen.getByText(content)).toBeTruthy();
    expect(screen.queryByText("codex login", { selector: "code" })).toBeNull();
    expect(screen.queryByRole("button", { name: /Copy command/ })).toBeNull();
  });
});

describe("MessageItem attachments", () => {
  const file = { id: "a1", kind: "text" as const, mime: "text/plain", name: "err.log", size: 300, sha256: "f".repeat(64), messageId: "m1", status: "attached" as const, deletedAt: null };
  const user = (p: Partial<Message>) => msg({ role: "user", ...p });
  const show = (m: Message, onEdited?: (m: Message) => void) => render(<I18nProvider><MessageItem message={m} onEdited={onEdited} /></I18nProvider>);

  it("lists a user message's attachments under its text", () => {
    const { container } = show(user({ content: "see log", attachments: [file] }));
    expect(screen.getByText("see log")).toBeTruthy();
    expect(screen.getByText("err.log")).toBeTruthy();
    expect(container.querySelector(".att-list")).toBeTruthy();
  });

  it("renders no empty text block for an attachment-only message", () => {
    const { container } = show(user({ content: "", attachments: [file] }));
    expect(container.querySelector(".memo")).toBeNull();
    expect(screen.getByText("err.log")).toBeTruthy();
  });

  it("renders a message from a hub without attachments", () => {
    const { container } = show(user({ content: "plain" }));
    expect(screen.getByText("plain")).toBeTruthy();
    expect(container.querySelector(".att-list")).toBeNull();
  });

  it("hands the tombstone back as an updated message", async () => {
    const tomb = { ...file, status: "deleted" as const, deletedAt: "2026-10-30T09:15:00Z" };
    vi.mocked(hub.deleteAttachment).mockResolvedValue(tomb);
    const onEdited = vi.fn();
    show(user({ content: "see log", attachments: [file] }), onEdited);
    await userEvent.click(screen.getByRole("button", { name: "Delete err.log" }));
    await userEvent.click(screen.getByRole("button", { name: "Delete attachment" }));
    await vi.waitFor(() => expect(onEdited).toHaveBeenCalledWith(expect.objectContaining({ id: "m1", content: "see log", attachments: [tomb] })));
  });

  const deferred = <T,>() => {
    let resolve!: (v: T) => void;
    const promise = new Promise<T>((r) => { resolve = r; });
    return { promise, resolve };
  };
  const confirmDelete = async (name: string) => {
    const card = screen.getByText(name).closest("li")!;
    await userEvent.click(within(card).getByRole("button", { name: `Delete ${name}` }));
    await userEvent.click(within(card).getByRole("button", { name: "Delete attachment" }));
  };

  it("keeps every tombstone when two deletes finish out of order", async () => {
    const other = { ...file, id: "a2", name: "b.log" };
    const d1 = deferred<typeof file>();
    const d2 = deferred<typeof file>();
    vi.mocked(hub.deleteAttachment).mockImplementation((_w, id) => (id === "a1" ? d1.promise : d2.promise) as never);
    const onEdited = vi.fn();
    show(user({ content: "logs", attachments: [file, other] }), onEdited);
    await confirmDelete("err.log");
    await confirmDelete("b.log");
    const t2 = { ...other, status: "deleted" as const, deletedAt: "2026-10-30T09:16:00Z" };
    const t1 = { ...file, status: "deleted" as const, deletedAt: "2026-10-30T09:15:00Z" };
    d2.resolve(t2 as never);
    await vi.waitFor(() => expect(onEdited).toHaveBeenCalledTimes(1));
    d1.resolve(t1 as never);
    await vi.waitFor(() => expect(onEdited).toHaveBeenCalledTimes(2));
    expect(onEdited.mock.calls[1]![0].attachments).toEqual([t1, t2]);
  });

  it("applies a late tombstone to the newest message, not the one it started from", async () => {
    const d = deferred<typeof file>();
    vi.mocked(hub.deleteAttachment).mockReturnValue(d.promise as never);
    const onEdited = vi.fn();
    const { rerender } = show(user({ content: "v1", attachments: [file] }), onEdited);
    await confirmDelete("err.log");
    rerender(<I18nProvider><MessageItem message={user({ content: "v2", editedAt: "2026-10-30T09:14:00Z", attachments: [file] })} onEdited={onEdited} /></I18nProvider>);
    const tomb = { ...file, status: "deleted" as const, deletedAt: "2026-10-30T09:15:00Z" };
    d.resolve(tomb as never);
    await vi.waitFor(() => expect(onEdited).toHaveBeenCalledWith(expect.objectContaining({ content: "v2", attachments: [tomb] })));
  });

  it("keeps a tombstone when an edit response read before the delete arrives after it", async () => {
    const tomb = { ...file, status: "deleted" as const, deletedAt: "2026-10-30T09:15:00Z" };
    vi.mocked(hub.deleteAttachment).mockResolvedValue(tomb);
    const onEdited = vi.fn();
    const before = user({ content: "v1", attachments: [file] });
    const { rerender } = show(before, onEdited);
    await confirmDelete("err.log");
    await vi.waitFor(() => expect(onEdited).toHaveBeenCalledTimes(1));
    rerender(<I18nProvider><MessageItem message={{ ...before, attachments: [tomb] }} onEdited={onEdited} /></I18nProvider>);
    vi.mocked(hub.editMessage).mockResolvedValue({ message: { ...before, content: "v2", attachments: [file] } } as never);
    await userEvent.click(screen.getByRole("button", { name: "Edit" }));
    await userEvent.click(screen.getByRole("button", { name: "Save" }));
    await vi.waitFor(() => expect(onEdited).toHaveBeenCalledTimes(2));
    expect(onEdited.mock.calls[1]![0]).toEqual(expect.objectContaining({ content: "v2", attachments: [tomb] }));
  });
});

describe("editing mentions", () => {
  const user = (p: Partial<Message>) => msg({ role: "user", ...p });
  const mention = { type: "entry" as const, id: "D-12", text: "[D-12]" };
  const show = (m: Message) => render(<I18nProvider><MessageItem message={m} /></I18nProvider>);

  it("says how many mentions an edit dropped, and still saves", async () => {
    vi.mocked(hub.editMessage).mockResolvedValue({ message: user({ content: "plain" }) } as never);
    show(user({ content: "see [D-12]", meta: { mentions: [mention] } }));
    await userEvent.click(screen.getByRole("button", { name: "Edit" }));
    const box = screen.getByRole("textbox");
    await userEvent.clear(box);
    await userEvent.type(box, "plain");
    expect(screen.queryByText("Removed 1 stale mention")).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "Save" }));
    expect(await screen.findByText("Removed 1 stale mention")).toBeTruthy();
    expect(hub.editMessage).toHaveBeenCalledWith("w1", "m1", "plain");
  });

  it("does not bring the notice back after a later edit is cancelled", async () => {
    vi.mocked(hub.editMessage).mockResolvedValue({ message: user({ content: "plain" }) } as never);
    show(user({ content: "see [D-12]", meta: { mentions: [mention] } }));
    await userEvent.click(screen.getByRole("button", { name: "Edit" }));
    const box = screen.getByRole("textbox");
    await userEvent.clear(box);
    await userEvent.type(box, "plain");
    await userEvent.click(screen.getByRole("button", { name: "Save" }));
    expect(await screen.findByText("Removed 1 stale mention")).toBeTruthy();
    await userEvent.click(screen.getByRole("button", { name: "Edit" }));
    await userEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(screen.queryByText("Removed 1 stale mention")).toBeNull();
  });

  it("stays quiet when the edit keeps every mention", async () => {
    vi.mocked(hub.editMessage).mockResolvedValue({ message: user({ content: "see [D-12] please", meta: { mentions: [mention] } }) } as never);
    show(user({ content: "see [D-12]", meta: { mentions: [mention] } }));
    await userEvent.click(screen.getByRole("button", { name: "Edit" }));
    await userEvent.type(screen.getByRole("textbox"), " please");
    await userEvent.click(screen.getByRole("button", { name: "Save" }));
    await vi.waitFor(() => expect(hub.editMessage).toHaveBeenCalled());
    expect(screen.queryByText(/stale mention/)).toBeNull();
  });
});

describe("the route line", () => {
  const withRoute = (route: unknown) => msg({ meta: { changes: [], askedQuestion: null, route } as never });
  const route = {
    accountId: "acct_abc1234567",
    accountName: "OpenRouter 免费",
    model: "deepseek/xxx",
    mode: "manual",
    reason: "user_workspace",
  };

  it("shows the account and the model, and why it was chosen", async () => {
    render(
      <I18nProvider>
        <MessageItem message={withRoute(route)} />
      </I18nProvider>,
    );
    const line = await screen.findByTestId("route-line");
    expect(line.textContent).toContain("OpenRouter 免费");
    expect(line.textContent).toContain("deepseek/xxx");
    expect(line.textContent).toContain("chosen in this workspace");
  });

  it.each([["en", "Model: Default account · m1", "the default account"], ["zh", "模型：默认账户 · m1", "默认账户"], ["ja", "モデル：既定のアカウント · m1", "既定のアカウント"]])("names the built-in account once in %s, and keeps every other reason (#507)", (locale, line, why) => {
    localStorage.setItem("nema.locale", locale);
    const text = (extra: object) => {
      const { unmount } = render(<I18nProvider><MessageItem message={withRoute({ ...route, accountName: "默认账户", model: "m1", ...extra })} /></I18nProvider>);
      const shown = screen.getByTestId("route-line").querySelector("span")!.textContent!;
      unmount();
      return shown;
    };
    expect(text({ reason: "default" })).toBe(line);
    expect(text({ reason: "default", accountName: "Work" })).toMatch(new RegExp(`Work · m1.*${why}`));
    for (const reason of ["user_workspace", "user_thread", "user_message", "auto_primary", "auto_failover", "auto_after_limit"]) expect(text({ reason }), reason).toMatch(/ · m1.*[(（].+[)）]$/);
    expect(text({ reason: "default", attempts: [{ accountId: "other", accountName: "Work", failure: "quota" }] })).toContain("Work");
    localStorage.removeItem("nema.locale");
  });

  it("shows nothing for a message written before routing existed", async () => {
    render(
      <I18nProvider>
        <MessageItem message={msg({ meta: { changes: [], askedQuestion: null } })} />
      </I18nProvider>,
    );
    // The old message renders exactly as it did; no empty line, no placeholder.
    expect(screen.queryByTestId("route-line")).toBeNull();
  });

  it("gives each reason its own sentence", async () => {
    const reasons: Array<[string, string]> = [
      ["user_message", "chosen for this message"],
      ["user_thread", "chosen for this thread"],
      ["user_workspace", "chosen in this workspace"],
      ["default", "the default account"],
    ];
    for (const [reason, text] of reasons) {
      const { unmount } = render(
        <I18nProvider>
          <MessageItem message={withRoute({ ...route, reason })} />
        </I18nProvider>,
      );
      const line = await screen.findByTestId("route-line");
      expect(line.textContent, reason).toContain(text);
      unmount();
    }
  });

  it("opens a details panel with what was tried, and only when there was more than one attempt", async () => {
    const { unmount } = render(
      <I18nProvider>
        <MessageItem message={withRoute(route)} />
      </I18nProvider>,
    );
    await userEvent.click(await screen.findByRole("button", { name: "Details" }));
    expect(screen.getByTestId("route-details")).toBeTruthy();
    // Nothing was retried, so there is no attempt list to show.
    expect(screen.queryByTestId("route-attempts")).toBeNull();
    unmount();

    render(
      <I18nProvider>
        <MessageItem
          message={withRoute({
            ...route,
            mode: "auto",
            reason: "auto_failover",
            attempts: [{ accountId: "acct_0000000001", accountName: "Free key", model: "m", failure: "rate_limit" }],
            usage: { inputTokens: 12, outputTokens: 34 },
          })}
        />
      </I18nProvider>,
    );
    await userEvent.click(await screen.findByRole("button", { name: "Details" }));
    const attempts = screen.getByTestId("route-attempts");
    expect(attempts.textContent).toContain("Free key");
    expect(screen.getByTestId("route-usage").textContent).toContain("12");
  });

  it("says no usage was reported rather than showing zeros", async () => {
    render(
      <I18nProvider>
        <MessageItem message={withRoute(route)} />
      </I18nProvider>,
    );
    await userEvent.click(await screen.findByRole("button", { name: "Details" }));
    expect(screen.getByTestId("route-usage").textContent).toBe("No token counts were reported");
  });
});

describe("the route line after a switch", () => {
  const switched = {
    accountId: "acct_bbbbbbbbbb",
    accountName: "OpenAI 主账号",
    model: "gpt-5",
    mode: "auto",
    reason: "auto_after_limit",
    attempts: [{ accountId: "acct_aaaaaaaaaa", accountName: "OpenRouter 免费", model: "deepseek/xxx", failure: "rate_limit" }],
  };
  const show = (route: unknown) =>
    render(<I18nProvider><MessageItem message={msg({ meta: { changes: [], askedQuestion: null, route } as never })} /></I18nProvider>);

  it("names the account that was passed over and what happened to it", async () => {
    // The acceptance criterion for S4: the reply says which account was rate limited and which one took over.
    // A generic "automatic, after another account hit its limit" would leave out the account name, which is the
    // only part a reader cannot derive.
    show(switched);
    const line = await screen.findByTestId("route-line");
    expect(line.textContent).toContain("OpenAI 主账号");
    expect(line.textContent).toContain("gpt-5");
    expect(line.textContent).toContain("OpenRouter 免费");
    expect(line.textContent).toContain("rate limited");
  });

  it("keeps the generic sentence when nothing moved", async () => {
    show({ ...switched, reason: "auto_primary", attempts: [] });
    const line = await screen.findByTestId("route-line");
    expect(line.textContent).toContain("automatic, first choice");
    // No attempts means no account to name, and naming one would be wrong.
    expect(line.textContent).not.toContain("switched");
  });

  it("does not say the route switched when the only attempt is the account that answered", async () => {
    show({
      ...switched,
      accountId: "acct_aaaaaaaaaa",
      accountName: "OpenRouter 免费",
      reason: "auto_primary",
      attempts: [{ accountId: "acct_aaaaaaaaaa", accountName: "OpenRouter 免费", model: "deepseek/xxx", failure: "rate_limit" }],
    });
    const line = await screen.findByTestId("route-line");
    expect(line.textContent).toContain("automatic, first choice");
    expect(line.textContent).not.toContain("switched");
    await userEvent.click(screen.getByRole("button", { name: "Details" }));
    expect(screen.getByTestId("route-attempts").textContent).toContain("was rate limited");
  });

  it("pairs each failed account with its own reason", async () => {
    show({
      ...switched,
      attempts: [
        { accountId: "acct_aaaaaaaaaa", accountName: "OpenRouter 免费", model: "deepseek/xxx", failure: "quota" },
        { accountId: "acct_cccccccccc", accountName: "Work", model: "m", failure: "server" },
      ],
    });
    const line = await screen.findByTestId("route-line");
    expect(line.textContent).toContain("OpenRouter 免费 ran out of quota");
    expect(line.textContent).toContain("Work had a server error");
    expect(line.textContent).not.toContain("OpenRouter 免费 had a server error");
  });

  it("translates the failure kind in the details panel instead of showing the raw code", async () => {
    show(switched);
    await userEvent.click(await screen.findByRole("button", { name: "Details" }));
    const attempts = screen.getByTestId("route-attempts");
    expect(attempts.textContent).toContain("was rate limited");
    // `rate_limit` is a machine-readable code in the metadata, not something to put in front of a reader.
    expect(attempts.textContent).not.toContain("rate_limit");
  });
});

describe("MessageItem authors (#163)", () => {
  const member = (userId: string, displayName: string | null, role: "owner" | "member" = "member", removedAt: string | null = null) => ({ userId, displayName, role, removedAt });
  const show = (m: Message) => render(<I18nProvider><MessageItem message={m} /></I18nProvider>);
  const who = (container: HTMLElement) => container.querySelector(".who")!;

  it("with one active member, null and usr_local authors both read You", async () => {
    vi.mocked(hub.listMembers).mockResolvedValue([member("usr_local", null, "owner")]);
    const first = show(msg({ id: "a1", workspaceId: "w-solo", role: "user", content: "old", authorUserId: null }));
    const second = show(msg({ id: "a2", workspaceId: "w-solo", role: "user", content: "new", authorUserId: "usr_local" }));
    await vi.waitFor(() => expect(hub.listMembers).toHaveBeenCalledWith("w-solo"));
    expect(who(first.container).textContent).toContain("You");
    expect(who(second.container).textContent).toContain("You");
    expect(screen.queryByText("Author not recorded")).toBeNull();
  });

  it("with two active members names others, marks removed authors and says when no author was recorded", async () => {
    vi.mocked(hub.listMembers).mockResolvedValue([
      member("usr_local", null, "owner"), member("usr_zhang", "张三"), member("usr_gone", "Gone", "member", "2026-11-17T00:00:00.000Z"),
    ]);
    const mine = show(msg({ id: "b1", workspaceId: "w-two", role: "user", content: "mine", authorUserId: "usr_local" }));
    const theirs = show(msg({ id: "b2", workspaceId: "w-two", role: "user", content: "theirs", authorUserId: "usr_zhang" }));
    const unknown = show(msg({ id: "b3", workspaceId: "w-two", role: "user", content: "old", authorUserId: null }));
    const removed = show(msg({ id: "b4", workspaceId: "w-two", role: "user", content: "bye", authorUserId: "usr_gone" }));
    await vi.waitFor(() => expect(who(theirs.container).textContent).toContain("张三"));
    expect(who(mine.container).textContent).toContain("You");
    expect(who(unknown.container).textContent).toContain("Author not recorded");
    expect(who(removed.container).textContent).toContain("Gone");
    expect(who(removed.container).textContent).toContain("(removed)");
  });

  it("marks a stored mention of a removed member without rewriting the body", async () => {
    vi.mocked(hub.listMembers).mockResolvedValue([
      member("usr_local", null, "owner"), member("usr_zhang", "张三"), member("usr_gone", "Gone", "member", "2026-11-17T00:00:00.000Z"),
    ]);
    const content = "按 @Gone 和 @张三 的说法";
    const { container } = show(msg({
      id: "c1", workspaceId: "w-removed", role: "user", content, authorUserId: "usr_local",
      meta: { mentions: [{ type: "member", id: "usr_gone", text: "@Gone" }, { type: "member", id: "usr_zhang", text: "@张三" }] } as Message["meta"],
    }));
    const chips = await screen.findByTestId("removed-member-mentions");
    expect(chips.textContent).toContain("@Gone");
    expect(chips.textContent).toContain("(removed)");
    expect(chips.textContent).not.toContain("@张三");
    expect(container.textContent).toContain(content);
  });

  it("an older hub without the roster routes still shows You", async () => {
    vi.mocked(hub.listMembers).mockRejectedValue(new Error("404"));
    const { container } = show(msg({ id: "d1", workspaceId: "w-old", role: "user", content: "x" }));
    await vi.waitFor(() => expect(hub.listMembers).toHaveBeenCalledWith("w-old"));
    expect(who(container).textContent).toContain("You");
  });
});
