import { act, cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { EntryDetail } from "@/components/EntryDetail";
import { formatDay, formatTime } from "@/lib/format";
import * as hub from "@/lib/hub";
import { I18nProvider, useLocale } from "@/lib/i18n";
import type { Entry } from "@/lib/types";
import { editDrafts } from "@/lib/editDrafts";

vi.mock("@/lib/hub", () => ({
  getEntry: vi.fn(), getMessage: vi.fn(), getHistory: vi.fn(), getWhy: vi.fn(), getVersion: vi.fn(), putEntry: vi.fn(), confirmEntry: vi.fn(), listEntries: vi.fn(), listMessages: vi.fn(),
  listRepos: vi.fn(), updateDiagram: vi.fn(), requestWorkPackage: vi.fn(), getWorkPackage: vi.fn(), confirmImplementation: vi.fn(), diagramHtmlUrl: (w: string, g: string) => `http://hub/api/workspaces/${w}/diagrams/${g}.html`,
}));

const entry: Entry = {
  id: "R-1", kind: "requirement", title: "Refund window", status: "active", businessDate: "2026-10-21",
  tags: [], related: ["Q-4"], sourceMessages: ["m_1", "m_2"], body: "Refunds within **7 days**.",
  basis: null, ingestedAt: null, confirmedAt: null, confirmedRevision: null, sourceRefs: [], quotes: [],
};
const hist = [
  { version: 2, commit: "c2", committedAt: "2026-10-21T15:00:00Z", op: "update" as const, reason: "changed window", sourceMessages: ["m_2"], author: "user" as const },
  { version: 1, commit: "c1", committedAt: "2026-10-21T14:00:00Z", op: "add" as const, reason: "created", sourceMessages: ["m_1"], author: "agent" as const },
];

beforeEach(() => {
  localStorage.clear(); editDrafts.clear();
  vi.mocked(hub.getEntry).mockResolvedValue(entry);
  vi.mocked(hub.getHistory).mockResolvedValue(hist);
  vi.mocked(hub.getWhy).mockResolvedValue([]);
  vi.mocked(hub.putEntry).mockResolvedValue(entry);
  vi.mocked(hub.confirmEntry).mockResolvedValue(entry);
  vi.mocked(hub.listEntries).mockResolvedValue([
    { id: "Q-4", kind: "question", title: "q4", status: "resolved", businessDate: null, tags: [], related: [], priority: 2, isNew: false, basis: null, confirmedAt: null },
  ]);
  vi.mocked(hub.listMessages).mockResolvedValue(
    ["m_1", "m_2"].map((id, i) => ({ id, workspaceId: "w1", role: "user" as const, content: `message ${id}`, meta: null, taskId: null, createdAt: "2026-10-21T14:00:00Z", editedAt: null, threadId: null, seq: i + 1 })),
  );
  vi.mocked(hub.getMessage).mockReset().mockRejectedValue(new Error("message not found"));
  vi.mocked(hub.putEntry).mockClear();
  vi.mocked(hub.confirmEntry).mockClear();
  vi.mocked(hub.listRepos).mockResolvedValue([]);
  vi.mocked(hub.updateDiagram).mockReset();
});

const mount = async (props: { onClose?: () => void; onJumpToMessage?: (id: string) => void } = {}) => {
  render(
    <I18nProvider>
      <EntryDetail workspaceId="w1" entryId="R-1" onClose={props.onClose ?? vi.fn()} onJumpToMessage={props.onJumpToMessage ?? vi.fn()} />
    </I18nProvider>,
  );
  await act(async () => {});
};

/** Switches the UI language mid-test, so locale-triggered refetches can be observed. */
function LocaleSwitcher() {
  const [, setLocale] = useLocale();
  return <button onClick={() => setLocale("ja")}>switch locale</button>;
}

describe("EntryDetail", () => {
  it("lists two sources and jumps to the clicked message", async () => {
    const onJump = vi.fn();
    await mount({ onJumpToMessage: onJump });
    const sources = screen.getAllByTestId("source-item");
    expect(sources).toHaveLength(2);
    await userEvent.click(sources[0]);
    expect(onJump).toHaveBeenCalledWith("m_1");
  });
  it("shows a source from a thread like one from the main chat, and opens it (#519)", async () => {
    const [main] = await hub.listMessages("w1");
    vi.mocked(hub.getEntry).mockResolvedValue({ ...entry, sourceMessages: ["m_1", "m_thread", "m_gone"] });
    vi.mocked(hub.getMessage).mockImplementation(async (_w, id) => {
      if (id !== "m_thread") throw new Error("message not found");
      return { ...main!, id, content: "said in the thread", threadId: "m_9" };
    });
    const onJump = vi.fn();
    await mount({ onJumpToMessage: onJump });
    const [first, thread, gone] = screen.getAllByTestId("source-item");
    const at = new Date(main!.createdAt);
    expect(first!.textContent).toContain("message m_1");
    expect(thread!.textContent).toBe(`${formatDay(at, "en")} ${formatTime(at, "en")}said in the thread`);
    expect(gone!.textContent).toContain("m_gone");
    expect(vi.mocked(hub.getMessage).mock.calls.map(([, id]) => id)).toEqual(["m_thread", "m_gone"]);
    await userEvent.click(thread!);
    expect(onJump).toHaveBeenCalledWith("m_thread");
  });
  it("ends a source excerpt with … only when something was cut (#519)", async () => {
    const [main] = await hub.listMessages("w1");
    vi.mocked(hub.listMessages).mockResolvedValue([{ ...main!, content: "あ".repeat(30) }, { ...main!, id: "m_2", content: "🙂".repeat(31) }]);
    await mount();
    expect(screen.getAllByTestId("source-item").map((item) => item.lastElementChild!.textContent)).toEqual(["あ".repeat(30), `${"🙂".repeat(30)}…`]);
  });
  it.each([["resolved", ""], ["dropped", "line-through"], ["superseded", "line-through"]] as const)("a related entry that is %s has text-decoration '%s' (#448)", async (status, decoration) => {
    const [item] = await hub.listEntries("w1");
    vi.mocked(hub.listEntries).mockResolvedValue([{ ...item!, status }]);
    await mount();
    expect(screen.getByText("Q-4").style.textDecoration).toBe(decoration);
  });
  it("follows a related entry's status without touching the open form, and ignores an older answer (#467)", async () => {
    const [item] = await hub.listEntries("w1");
    const answers: ((status: "open" | "dropped") => void)[] = [];
    vi.mocked(hub.listEntries).mockImplementation(() => new Promise((r) => answers.push((status) => r([{ ...item!, status }]))));
    const ui = (k: number) => <I18nProvider><EntryDetail workspaceId="w1" entryId="R-1" onClose={vi.fn()} onJumpToMessage={vi.fn()} statusKey={k} /></I18nProvider>;
    const { rerender } = render(ui(0));
    await act(async () => {});
    await userEvent.click(screen.getByRole("button", { name: "Edit" }));
    await userEvent.type(screen.getByRole("textbox", { name: "Title" }), " mine");
    vi.mocked(hub.getEntry).mockClear();
    for (const k of [1, 2]) rerender(ui(k));
    await act(async () => answers[2]!("dropped"));
    await act(async () => answers[1]!("open"));
    expect(hub.getEntry).not.toHaveBeenCalled();
    expect(screen.queryByText(/Saving will overwrite/)).toBeNull();
    expect(screen.getByRole<HTMLInputElement>("textbox", { name: "Title" }).value).toBe("Refund window mine");
    await userEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(screen.getByText("Q-4").style.textDecoration).toBe("line-through");
    rerender(ui(3));
    await act(async () => answers[3]!("open"));
    expect(screen.getByText("Q-4").style.textDecoration).toBe("");
  });
  it.each(["Save", "Confirm this entry", "Confirm implemented"])("refreshes the related statuses after %s here, without a key from outside (#467)", async (button) => {
    vi.mocked(hub.getEntry).mockResolvedValue({ ...entry, basis: "inferred", implementation: { status: "reported", evidence: { reportMessageId: null, commits: ["abcdef1"], inferred: true, note: null, confirmedBy: null, acceptanceReview: null, reportEvidence: null } } });
    vi.mocked(hub.listEntries).mockResolvedValueOnce((await hub.listEntries("w1")).map((x) => ({ ...x, status: "dropped" })));
    await mount();
    expect(screen.getByText("Q-4").style.textDecoration).toBe("line-through");
    if (button === "Save") { await userEvent.click(screen.getByRole("button", { name: "Edit" })); await userEvent.type(screen.getByRole("textbox", { name: "Reason for change" }), "why"); }
    await userEvent.click(screen.getByRole("button", { name: button }));
    await vi.waitFor(() => expect(screen.getByText("Q-4").style.textDecoration).toBe(""));
  });
  it("requires a reason before saving", async () => {
    await mount();
    await userEvent.click(screen.getByRole("button", { name: "Edit" }));
    await userEvent.click(screen.getByRole("button", { name: "Save" }));
    expect(screen.getByText("Please enter a reason for the change")).toBeTruthy();
    expect(hub.putEntry).not.toHaveBeenCalled();
  });
  it("saves with a reason and only offers statuses allowed for the kind", async () => {
    await mount();
    await userEvent.click(screen.getByRole("button", { name: "Edit" }));
    const opts = Array.from(screen.getByRole("combobox", { name: "Status" }).querySelectorAll("option")).map((o) => o.getAttribute("value"));
    expect(opts).toEqual(["active", "superseded", "dropped"]);
    await userEvent.type(screen.getByRole("textbox", { name: "Reason for change" }), "PdM said so");
    await userEvent.click(screen.getByRole("button", { name: "Save" }));
    expect(hub.putEntry).toHaveBeenCalledTimes(1);
    expect(vi.mocked(hub.putEntry).mock.calls[0][2]).toMatchObject({ kind: "requirement", reason: "PdM said so", title: "Refund window" });
    expect(screen.queryByRole("button", { name: "Save" })).toBeNull();
  });
  it("keeps an unsaved edit draft across tab switches", async () => {
    await mount();
    await userEvent.click(screen.getByRole("button", { name: "Edit" }));
    const title = screen.getByRole("textbox", { name: "Title" }) as HTMLInputElement;
    await userEvent.clear(title);
    await userEvent.type(title, "Draft title");
    await userEvent.type(screen.getByRole("textbox", { name: "Reason for change" }), "draft reason");
    await userEvent.click(screen.getByRole("tab", { name: "History 2" }));
    expect(screen.queryByRole("textbox", { name: "Title" })).toBeNull(); // form hidden on other tabs
    await userEvent.click(screen.getByRole("tab", { name: "Why" }));
    await userEvent.click(screen.getByRole("tab", { name: "Content" }));
    expect((screen.getByRole("textbox", { name: "Title" }) as HTMLInputElement).value).toBe("Draft title");
    expect((screen.getByRole("textbox", { name: "Reason for change" }) as HTMLInputElement).value).toBe("draft reason");
    await userEvent.click(screen.getByRole("button", { name: "Save" }));
    expect(vi.mocked(hub.putEntry).mock.calls[0][2]).toMatchObject({ title: "Draft title", reason: "draft reason" });
  });
  it("closes", async () => {
    const onClose = vi.fn();
    await mount({ onClose });
    await userEvent.click(screen.getByRole("button", { name: "Close" }));
    expect(onClose).toHaveBeenCalled();
  });
  it("clicking a why-reason opens that history version and jumps to its source message", async () => {
    vi.mocked(hub.getWhy).mockResolvedValue([
      { text: "Refunds within 7 days.", version: 2, commit: "c2", reason: "changed window", author: "user" },
    ]);
    vi.mocked(hub.getVersion).mockResolvedValue({ ...entry, body: "old" });
    const onJump = vi.fn();
    await mount({ onJumpToMessage: onJump });
    await userEvent.click(screen.getByRole("tab", { name: "Why" }));
    await userEvent.click(screen.getByRole("button", { name: "changed window" }));
    expect(screen.getByRole("tab", { name: "History 2" }).getAttribute("aria-selected")).toBe("true");
    expect(onJump).toHaveBeenCalledWith("m_2");
  });
  it("ignores an older response that resolves after a newer one", async () => {
    let first!: (e: Entry) => void;
    vi.mocked(hub.getEntry).mockReset();
    vi.mocked(hub.getEntry)
      .mockImplementationOnce(() => new Promise<Entry>((r) => (first = r)))
      .mockResolvedValue({ ...entry, title: "Newer title" });
    const ui = (k: number) => (
      <I18nProvider>
        <EntryDetail workspaceId="w1" entryId="R-1" onClose={vi.fn()} onJumpToMessage={vi.fn()} refreshKey={k} />
      </I18nProvider>
    );
    const { rerender } = render(ui(0));
    await act(async () => {});
    rerender(ui(1));
    await act(async () => {});
    expect(screen.getByText("Newer title")).toBeTruthy();
    await act(async () => first({ ...entry, title: "Older title" }));
    expect(screen.getByText("Newer title")).toBeTruthy();
    expect(screen.queryByText("Older title")).toBeNull();
  });
  it("shows a notice when a refresh fails while content is displayed", async () => {
    const ui = (k: number) => (
      <I18nProvider>
        <EntryDetail workspaceId="w1" entryId="R-1" onClose={vi.fn()} onJumpToMessage={vi.fn()} refreshKey={k} />
      </I18nProvider>
    );
    const { rerender } = render(ui(0));
    await act(async () => {});
    vi.mocked(hub.getEntry).mockRejectedValue(new Error("boom"));
    rerender(ui(1));
    await act(async () => {});
    expect(screen.getByRole("alert").textContent).toContain("boom");
    expect(screen.getByText("Refund window")).toBeTruthy();
  });
  it("keeps typed values and warns when the entry changes during editing", async () => {
    const ui = (k: number) => (
      <I18nProvider>
        <EntryDetail workspaceId="w1" entryId="R-1" onClose={vi.fn()} onJumpToMessage={vi.fn()} refreshKey={k} />
      </I18nProvider>
    );
    const { rerender } = render(ui(0));
    await act(async () => {});
    await userEvent.click(screen.getByRole("button", { name: "Edit" }));
    const title = screen.getByRole("textbox", { name: "Title" }) as HTMLInputElement;
    await userEvent.clear(title);
    await userEvent.type(title, "My edit");
    vi.mocked(hub.getEntry).mockResolvedValue({ ...entry, title: "Someone else" });
    rerender(ui(1));
    await act(async () => {});
    expect(screen.getByText(/Saving will overwrite/)).toBeTruthy();
    expect((screen.getByRole("textbox", { name: "Title" }) as HTMLInputElement).value).toBe("My edit");
    await userEvent.click(screen.getByRole("button", { name: "Reload latest" }));
    expect((screen.getByRole("textbox", { name: "Title" }) as HTMLInputElement).value).toBe("Someone else");
    expect(screen.queryByText(/Saving will overwrite/)).toBeNull();
  });
  it("does not flag stale when only the language changes during editing", async () => {
    render(
      <I18nProvider>
        <LocaleSwitcher />
        <EntryDetail workspaceId="w1" entryId="R-1" onClose={vi.fn()} onJumpToMessage={vi.fn()} />
      </I18nProvider>,
    );
    await act(async () => {});
    await userEvent.click(screen.getByRole("button", { name: "Edit" }));
    const title = screen.getByRole("textbox", { name: "Title" }) as HTMLInputElement;
    await userEvent.clear(title);
    await userEvent.type(title, "My edit");
    await userEvent.click(screen.getByRole("button", { name: "switch locale" }));
    await act(async () => {});
    expect(screen.getByDisplayValue("My edit")).toBeTruthy();
    expect(screen.queryByText("この項目は更新されました。保存すると最新の内容を上書きします。")).toBeNull();
    expect(screen.queryByRole("button", { name: "最新を読み込む" })).toBeNull();
  });
  it("shows basis, times and quotes, and confirm calls the confirm route then shows the updated basis", async () => {
    const ingestedAt = "2026-10-21T05:00:00.000Z";
    const confirmedAt = "2026-10-22T06:30:00.000Z";
    const initial: Entry = {
      ...entry,
      basis: "inferred",
      ingestedAt,
      confirmedAt,
      quotes: [{ messageId: "m_9", text: "先流式" }],
    };
    const updated: Entry = { ...initial, basis: "stated" };
    vi.mocked(hub.getEntry).mockResolvedValue(initial);
    let release!: (value: Entry) => void;
    vi.mocked(hub.confirmEntry).mockImplementation(
      () =>
        new Promise<Entry>((resolve) => {
          vi.mocked(hub.getEntry).mockResolvedValue(updated);
          release = resolve;
        }),
    );
    const onJump = vi.fn();
    await mount({ onJumpToMessage: onJump });

    const stamp = (iso: string) => {
      const at = new Date(iso);
      return `${formatDay(at, "en")} ${formatTime(at, "en")}`;
    };
    expect(screen.getByText("Basis").nextElementSibling?.textContent).toBe("Inferred");
    expect(screen.getByText("Added").nextElementSibling?.textContent).toBe(stamp(ingestedAt));
    expect(screen.getByText("Last confirmed").nextElementSibling?.textContent).toBe(stamp(confirmedAt));
    const quote = screen.getByText("先流式");
    expect(quote.closest("blockquote")).toBeTruthy();
    await userEvent.click(quote);
    expect(onJump).toHaveBeenCalledWith("m_9");

    const confirmBtn = screen.getByRole("button", { name: "Confirm still valid" });
    const pendingClick = userEvent.click(confirmBtn);
    await vi.waitFor(() => expect(confirmBtn.getAttribute("aria-disabled")).toBe("true"));
    await userEvent.click(confirmBtn);
    expect(hub.confirmEntry).toHaveBeenCalledTimes(1);
    expect(hub.confirmEntry).toHaveBeenCalledWith("w1", "R-1");
    release(updated);
    await pendingClick;
    await vi.waitFor(() => expect(screen.getByText("Basis").nextElementSibling?.textContent).toBe("Stated"));
  });
  const added = "2026-10-23T00:00:00.000Z";
  const later = "2026-10-24T00:00:00.000Z";
  it.each([["stated", "Stated"], ["decided", "Decided"]] as const)("a %s entry that nobody confirmed can be confirmed once and keeps its basis (#536)", async (basis, label) => {
    const fresh: Entry = { ...entry, basis, ingestedAt: added, confirmedAt: added };
    vi.mocked(hub.getEntry).mockResolvedValue(fresh);
    vi.mocked(hub.confirmEntry).mockImplementation(async () => {
      vi.mocked(hub.getEntry).mockResolvedValue({ ...fresh, confirmedAt: later });
      return fresh;
    });
    await mount();
    const date = () => screen.getByText("Last confirmed").nextElementSibling?.textContent;
    expect(date()).toBe("Not confirmed yet");
    await userEvent.click(screen.getByRole("button", { name: "Confirm this entry" }));
    expect(hub.confirmEntry).toHaveBeenCalledWith("w1", "R-1");
    expect(date()).toBe(`${formatDay(new Date(later), "en")} ${formatTime(new Date(later), "en")}`);
    expect(screen.getByText("Basis").nextElementSibling?.textContent).toBe(label);
    expect(screen.queryByRole("button", { name: /^Confirm/ })).toBeNull();
  });
  it.each<[string, Partial<Entry>, string[]]>([
    ["inferred, never confirmed", { basis: "inferred", confirmedAt: added }, ["Confirm this entry"]],
    ["inferred, confirmed before", { basis: "inferred", confirmedAt: later }, ["Confirm still valid"]],
    ["open question", { kind: "question", status: "open", confirmedAt: added }, ["Confirm this entry"]],
    ["dropped", { status: "dropped", confirmedAt: added }, []],
    ["dropped, inferred", { status: "dropped", basis: "inferred", confirmedAt: added }, []],
    ["superseded", { status: "superseded", confirmedAt: added }, []],
    ["resolved question", { kind: "question", status: "resolved", confirmedAt: added }, []],
    ["diagram", { kind: "diagram", confirmedAt: null, diagram: { repoId: "rp_a", type: "architecture", sourceCommits: {}, nodePaths: {} } }, []],
  ])("offers the fitting confirm button, at most one: %s (#536)", async (_name, over, labels) => {
    vi.mocked(hub.getEntry).mockResolvedValue({ ...entry, basis: "stated", ingestedAt: added, ...over });
    await mount();
    expect(screen.queryAllByRole("button", { name: /^Confirm/ }).map((b) => b.textContent)).toEqual(labels);
  });
  it("shows confirm for a stale stated source", async () => {
    vi.mocked(hub.getEntry).mockResolvedValue({
      ...entry,
      id: "S-1",
      kind: "source",
      basis: "stated",
      url: "https://example.com/s",
      ingestedAt: "2020-01-01T00:00:00.000Z",
      confirmedAt: "2020-02-01T00:00:00.000Z",
    });
    await mount();
    expect(screen.getByRole("button", { name: "Confirm still valid" })).toBeTruthy();
  });
  it("the update button posts and shows 已排队更新", async () => {
    localStorage.setItem("nema.locale", "zh");
    const diagram: Entry = {
      ...entry, id: "G-1", kind: "diagram", title: "系统架构", tags: [], related: [], sourceMessages: [], body: "后端的模块。",
      diagram: { repoId: "rp_a", type: "architecture", sourceCommits: { rp_a: "0123456789abcdef0123" }, nodePaths: { api: ["src/api"], db: ["src/db"], ui: ["web"] } },
    };
    vi.mocked(hub.getEntry).mockResolvedValue(diagram);
    vi.mocked(hub.listRepos).mockResolvedValue([
      { id: "rp_a", workspaceId: "w1", path: "/src/a", gitCommonDir: "/src/a/.git", label: "backend", mainBranch: "main", hasOrigin: false, remoteUrl: null, githubTarget: null, lastMainSha: null, lastFetchAt: null, lastFetchError: null, trustSkills: false },
    ]);
    vi.mocked(hub.updateDiagram).mockResolvedValue({} as Awaited<ReturnType<typeof hub.updateDiagram>>);
    try {
      render(
        <I18nProvider>
          <EntryDetail workspaceId="w1" entryId="G-1" onClose={vi.fn()} onJumpToMessage={vi.fn()} />
        </I18nProvider>,
      );
      await act(async () => {});
      expect(screen.getByText("architecture")).toBeTruthy();
      expect(screen.getByText("backend")).toBeTruthy();
      expect(screen.getByText("画图时的提交")).toBeTruthy();
      expect(screen.getByText("0123456")).toBeTruthy();
      expect(screen.getByText("3")).toBeTruthy();
      expect(screen.queryByRole("button", { name: "编辑" })).toBeNull();
      expect(screen.queryByText("已排队更新")).toBeNull();
      await userEvent.click(screen.getByRole("button", { name: "更新" }));
      expect(hub.updateDiagram).toHaveBeenCalledWith("w1", "G-1", "zh");
      expect(await screen.findByText("已排队更新")).toBeTruthy();
    } finally {
      localStorage.removeItem("nema.locale");
    }
  });
  it("the confirm button posts and shows verified with 由用户确认", async () => {
    localStorage.setItem("nema.locale", "zh");
    const reported: Entry = {
      ...entry,
      implementation: {
        status: "reported",
        evidence: { reportMessageId: null, commits: ["0123456789abcdef0123456789abcdef01234567"], inferred: true, note: "主分支上的退款逻辑", confirmedBy: null, acceptanceReview: null, reportEvidence: null },
      },
    };
    const verified: Entry = {
      ...reported,
      implementation: { status: "verified", evidence: { ...reported.implementation!.evidence, confirmedBy: "user" } },
    };
    vi.mocked(hub.getEntry).mockResolvedValue(reported);
    vi.mocked(hub.confirmImplementation).mockImplementation(async () => {
      vi.mocked(hub.getEntry).mockResolvedValue(verified);
      return verified;
    });
    try {
      await mount();
      expect(screen.getByText("已上报（代码推断）")).toBeTruthy();
      expect(screen.getByText("0123456")).toBeTruthy();
      expect(screen.getByText("主分支上的退款逻辑")).toBeTruthy();
      expect(screen.queryByText("由用户确认")).toBeNull();
      await userEvent.click(screen.getByRole("button", { name: "确认已实现" }));
      expect(hub.confirmImplementation).toHaveBeenCalledTimes(1);
      expect(hub.confirmImplementation).toHaveBeenCalledWith("w1", "R-1");
      expect(await screen.findByText("验收已确认")).toBeTruthy();
      expect(screen.queryByText("已核实")).toBeNull();
      expect(screen.getByText("由用户确认")).toBeTruthy();
      expect(screen.queryByRole("button", { name: "确认已实现" })).toBeNull();
    } finally {
      localStorage.removeItem("nema.locale");
    }
  });
  it("shows a git-checked requirement as commits checked with its scope, not accepted", async () => {
    localStorage.setItem("nema.locale", "zh");
    vi.mocked(hub.getEntry).mockResolvedValue({
      ...entry,
      implementation: {
        status: "verified",
        evidence: { reportMessageId: "m_1", commits: ["abcdef1"], inferred: false, note: null, confirmedBy: null, acceptanceReview: null, reportEvidence: null, reports: [{ reportMessageId: "m_1", reportPassed: true }] },
      } as never,
    });
    try {
      await mount();
      expect(screen.getByText("提交已核对")).toBeTruthy();
      expect(screen.getByText(/^只这些提交：/)).toBeTruthy();
      expect(screen.queryByText("验收已确认")).toBeNull();
      expect(screen.queryByText("已核实")).toBeNull();
    } finally {
      localStorage.removeItem("nema.locale");
    }
  });
  it("hides the commit-check label when no linked report passed", async () => {
    localStorage.setItem("nema.locale", "zh");
    const evidence = { reportMessageId: null, commits: ["abcdef1"], inferred: false, note: null, confirmedBy: null, acceptanceReview: null, reportEvidence: null, reports: [] };
    vi.mocked(hub.getEntry).mockResolvedValue({ ...entry, implementation: { status: "verified", evidence } as never });
    try {
      await mount();
      expect(screen.queryByText("提交已核对")).toBeNull();
      expect(screen.queryByText("已核实")).toBeNull();
      expect(document.querySelector("[data-testid='impl-tag']")).toBeNull();
    } finally {
      localStorage.removeItem("nema.locale");
    }
  });
  it("offers confirm on a git-checked requirement and still-accept during review", async () => {
    localStorage.setItem("nema.locale", "zh");
    const base = { reportMessageId: "m_1", commits: ["abcdef1"], inferred: false, note: null, acceptanceReview: null, reportEvidence: null, reports: [{ reportMessageId: "m_1", reportPassed: true }] };
    const show = async (evidence: Record<string, unknown>) => {
      vi.mocked(hub.getEntry).mockResolvedValue({ ...entry, implementation: { status: "verified", evidence } as never });
      return mount();
    };
    try {
      await show({ ...base, confirmedBy: null });
      expect(screen.getByRole("button", { name: "确认已实现" })).toBeTruthy();
      cleanup();
      await show({ ...base, confirmedBy: "user", acceptanceReview: { needed: true, at: "2026-10-30T00:00:00Z", reason: "linked_check_changed" } });
      expect(screen.getByRole("button", { name: "仍确认" })).toBeTruthy();
      expect(screen.getByText("所引上报的核对已变，验收仍在，需要复审")).toBeTruthy();
      expect(screen.getByText("验收已确认")).toBeTruthy();
      cleanup();
      await show({ ...base, confirmedBy: "user" });
      expect(screen.queryByRole("button", { name: "确认已实现" })).toBeNull();
      expect(screen.queryByRole("button", { name: "仍确认" })).toBeNull();
      expect(screen.getByText("验收已确认")).toBeTruthy();
      expect(screen.queryByText("任务已完成并确认")).toBeNull();
    } finally {
      localStorage.removeItem("nema.locale");
    }
  });
  it.each(["Save", "Cancel", "Confirm this entry", "Confirm still valid", "Confirm implemented"])("%s goes away after use and leaves the focus on the title (#467)", async (name) => {
    const implementation = { status: "reported" as const, evidence: { reportMessageId: null, commits: [], inferred: false, note: null, confirmedBy: null, acceptanceReview: null, reportEvidence: null } };
    vi.mocked(hub.getEntry).mockResolvedValue({ ...entry, basis: "inferred", confirmedAt: name === "Confirm still valid" ? added : null, implementation });
    const done = async () => { vi.mocked(hub.getEntry).mockResolvedValue({ ...entry, basis: "stated", confirmedAt: later }); return entry; };
    for (const f of [hub.putEntry, hub.confirmEntry, hub.confirmImplementation]) vi.mocked(f).mockImplementation(done);
    await mount();
    const form = name === "Save" || name === "Cancel";
    if (form) await userEvent.click(screen.getByRole("button", { name: "Edit" }));
    if (form) await userEvent.type(screen.getByLabelText("Reason for change"), "because");
    await userEvent.click(screen.getByRole("button", { name }));
    expect(screen.queryByRole("button", { name })).toBeNull();
    expect(document.activeElement).toBe(screen.getByRole("heading", { name: "Refund window" }));
  });
  it("a button keeps the focus while its request runs, and sends it once (#467)", async () => {
    vi.mocked(hub.requestWorkPackage).mockReset().mockReturnValue(new Promise(() => {}));
    await mount();
    const generate = screen.getByRole("button", { name: "Generate work package" });
    await userEvent.dblClick(generate);
    expect(hub.requestWorkPackage).toHaveBeenCalledTimes(1);
    expect(generate).toHaveProperty("disabled", false); // a browser takes the focus from a disabled button, jsdom does not
    expect(generate.getAttribute("aria-disabled")).toBe("true");
  });
  it("a reported implementation links to its report message", async () => {
    const onJump = vi.fn();
    vi.mocked(hub.getEntry).mockResolvedValue({
      ...entry,
      implementation: { status: "mismatch", evidence: { reportMessageId: "m_r", commits: ["abcdef1"], inferred: false, note: null, confirmedBy: null, acceptanceReview: null, reportEvidence: null } },
    });
    await mount({ onJumpToMessage: onJump });
    expect(screen.getByText("Mismatch").classList.contains("red")).toBe(true);
    expect(screen.getByRole("button", { name: "Confirm implemented" })).toBeTruthy();
    await userEvent.click(screen.getByRole("button", { name: "View report" }));
    expect(onJump).toHaveBeenCalledWith("m_r");
  });

  it("Edit is a button before the tabs, and Generate work package comes after the body (#408)", async () => {
    await mount();
    const edit = screen.getByRole("button", { name: "Edit" }), tabs = screen.getByRole("tablist");
    expect(tabs.contains(edit)).toBe(false);
    const follows = (a: Element, b: Element) => !!(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING);
    expect(follows(edit, tabs)).toBe(true);
    expect(follows(document.querySelector(".detail .md")!, screen.getByRole("button", { name: "Generate work package" }))).toBe(true);
  });
  it("generate from a requirement posts and shows the hub error inline", async () => {
    vi.mocked(hub.requestWorkPackage).mockRejectedValueOnce(new Error("没有绑定仓库")).mockResolvedValueOnce({ id: "W-4" } as never);
    await mount();
    await userEvent.click(screen.getByRole("button", { name: "Generate work package" }));
    expect(hub.requestWorkPackage).toHaveBeenCalledWith("w1", ["R-1"]);
    expect((await screen.findByRole("alert")).textContent).toBe("没有绑定仓库");
    await userEvent.click(screen.getByRole("button", { name: "Generate work package" }));
    expect(await screen.findByText("Requested work package W-4")).toBeTruthy();
    expect(screen.queryByRole("alert")).toBeNull();
  });
  it("a work package entry opens the work package detail", async () => {
    vi.mocked(hub.getWorkPackage).mockResolvedValue({
      entry: { ...entry, id: "W-1", kind: "workpackage", status: "draft", title: "Pkg", workpackage: { requirements: ["R-1"], repos: [], approvedAt: null, approvedCommit: null, blockedOn: null, tasks: [] } },
      spec: null,
      plan: null,
    });
    render(
      <I18nProvider>
        <EntryDetail workspaceId="w1" entryId="W-1" onClose={vi.fn()} onJumpToMessage={vi.fn()} />
      </I18nProvider>,
    );
    await act(async () => {});
    expect(screen.getByRole("tab", { name: "Overview" })).toBeTruthy();
    expect(hub.getWorkPackage).toHaveBeenCalledWith("w1", "W-1");
  });
});


it("normalizes tag previews and saves tags, refusing invalid input", async () => {
  await mount();
  await userEvent.click(screen.getByRole("button", { name: "Edit" }));
  await userEvent.type(screen.getByLabelText("Tags"), "Payment Flow");
  expect(screen.getByText("#payment-flow")).toBeTruthy();
  await userEvent.type(screen.getByLabelText("Reason for change"), "organize");
  await userEvent.click(screen.getByRole("button", { name: "Save" }));
  expect(hub.putEntry).toHaveBeenCalledWith("w1", "R-1", expect.objectContaining({ tags: ["payment-flow"] }));
});

it("invalid tags never save and a server rejection is shown", async () => {
  await mount();
  await userEvent.click(screen.getByRole("button", { name: "Edit" }));
  await userEvent.type(screen.getByLabelText("Tags"), "#bad");
  await userEvent.type(screen.getByLabelText("Reason for change"), "organize");
  await userEvent.click(screen.getByRole("button", { name: "Save" }));
  expect(hub.putEntry).not.toHaveBeenCalled();
  expect(screen.getByRole("alert")).toBeTruthy();
  await userEvent.clear(screen.getByLabelText("Tags"));
  await userEvent.type(screen.getByLabelText("Tags"), "api");
  vi.mocked(hub.putEntry).mockRejectedValueOnce(new Error("workspace tag limit reached"));
  await userEvent.click(screen.getByRole("button", { name: "Save" }));
  expect(await screen.findByText(/workspace tag limit reached/)).toBeTruthy();
});
