import { act, cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { WorkPackageDetail } from "@/components/WorkPackageDetail";
import * as hub from "@/lib/hub";
import { I18nProvider } from "@/lib/i18n";
import type { Entry, WorkPackage, WpTask } from "@/lib/types";
import { FakeEventSource } from "./FakeEventSource";

vi.mock("@/lib/hub", () => ({
  getWorkPackage: vi.fn(), getHistory: vi.fn(), getVersion: vi.fn(), approveWorkPackage: vi.fn(), saveWorkPackageDoc: vi.fn(),
  regenerateWorkPackage: vi.fn(), dropWorkPackage: vi.fn(), restoreEntry: vi.fn(), eventsUrl: (id: string) => `http://hub/${id}/events`, confirmWorkPackageTask: vi.fn(),
}));

const task = (n: number, extra: Partial<WpTask> = {}): WpTask => ({
  n, title: `task ${n}`, satisfies: ["R-3"], files: [], status: "pending", inferred: false, reportMessageId: null, confirmedBy: null, ...extra,
});
const wpEntry = (status: Entry["status"], tasks: WpTask[], blockedOn: string | null = null): Entry => ({
  id: "W-2", kind: "workpackage", title: "Refund package", status, businessDate: null, tags: [], related: [], sourceMessages: [], body: "",
  basis: null, ingestedAt: null, confirmedAt: null, confirmedRevision: null, sourceRefs: [], quotes: [],
  workpackage: { requirements: ["R-3", "R-5"], repos: ["r1"], approvedAt: null, approvedCommit: null, blockedOn, tasks },
});
const pkg = (status: Entry["status"], opts: { spec?: string | null; plan?: string | null; tasks?: WpTask[] } = {}): WorkPackage => ({
  entry: wpEntry(status, opts.tasks ?? [task(1)]),
  spec: opts.spec === undefined ? "## 已定的做法\n- 7 天内退款 [R-3]" : opts.spec,
  plan: opts.plan === undefined ? "### 任务 1：退款" : opts.plan,
});

const mount = async (props: { onOpenEntry?: (id: string) => void; onJumpToMessage?: (id: string) => void } = {}) => {
  render(
    <I18nProvider>
      <WorkPackageDetail workspaceId="w1" entryId="W-2" onClose={vi.fn()} onJumpToMessage={props.onJumpToMessage ?? vi.fn()} onOpenEntry={props.onOpenEntry} />
    </I18nProvider>,
  );
  await act(async () => {});
};

beforeEach(() => {
  localStorage.clear();
  for (const f of [hub.getWorkPackage, hub.getHistory, hub.approveWorkPackage, hub.saveWorkPackageDoc, hub.regenerateWorkPackage, hub.dropWorkPackage, hub.restoreEntry, hub.confirmWorkPackageTask]) vi.mocked(f).mockReset();
  vi.mocked(hub.getWorkPackage).mockResolvedValue(pkg("draft"));
  vi.mocked(hub.getHistory).mockResolvedValue([]);
});

afterEach(() => vi.unstubAllGlobals());

describe("WorkPackageDetail", () => {
  it("detail tabs render spec markers as links, edit saves, approve appears only for a draft with spec and plan", async () => {
    const onOpenEntry = vi.fn();
    await mount({ onOpenEntry });
    expect(screen.getByRole("button", { name: "Approve" })).toBeTruthy();

    await userEvent.click(screen.getByRole("tab", { name: "Spec" }));
    await userEvent.click(screen.getByRole("button", { name: "[R-3]" }));
    expect(onOpenEntry).toHaveBeenCalledWith("R-3");

    vi.mocked(hub.saveWorkPackageDoc).mockResolvedValue(pkg("draft").entry);
    await userEvent.click(screen.getByRole("button", { name: "Edit" }));
    const box = screen.getByRole("textbox", { name: "Spec" });
    await userEvent.clear(box);
    await userEvent.type(box, "new spec");
    await userEvent.click(screen.getByRole("button", { name: "Save" }));
    expect(hub.saveWorkPackageDoc).toHaveBeenCalledWith("w1", "W-2", "spec", "new spec");

    await userEvent.click(screen.getByRole("button", { name: "Approve" }));
    expect(hub.approveWorkPackage).toHaveBeenCalledWith("w1", "W-2");
  });

  it("Escape closes the editor and keeps its text, also when the spec changed meanwhile (#443)", async () => {
    await mount();
    await userEvent.click(screen.getByRole("tab", { name: "Spec" }));
    await userEvent.click(screen.getByRole("button", { name: "Edit" }));
    await userEvent.type(screen.getByRole("textbox", { name: "Spec" }), " mine{Escape}");
    cleanup();
    vi.mocked(hub.getWorkPackage).mockResolvedValue(pkg("draft", { spec: "regenerated" }));
    await mount();
    await userEvent.click(screen.getByRole("tab", { name: "Spec" }));
    await userEvent.click(screen.getByRole("button", { name: "Continue editing" }));
    expect(screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Spec" }).value).toMatch(/ mine$/);
    expect(screen.getByRole("status").textContent).toContain("just updated");
    await userEvent.click(screen.getByRole("button", { name: "Cancel" }));
  });

  it("shows no approve for an approved package or a draft without a plan", async () => {
    vi.mocked(hub.getWorkPackage).mockResolvedValue(pkg("approved"));
    await mount();
    expect(screen.queryByRole("button", { name: "Approve" })).toBeNull();
    expect(screen.getByRole("button", { name: "Regenerate" })).toBeTruthy();
  });

  it("regenerate and drop ask first; cancel and Esc send nothing, confirm sends the request", async () => {
    await mount();
    const regenerate = screen.getByRole("button", { name: "Regenerate" });
    await userEvent.click(regenerate);
    const dialog = screen.getByRole("dialog", { name: "Regenerate W-2?" });
    expect(dialog.textContent).toContain("Earlier versions stay in Git history.");
    const cancel = within(dialog).getByRole("button", { name: "Cancel" });
    expect(document.activeElement).toBe(cancel);
    await userEvent.tab({ shift: true });
    expect(document.activeElement).toBe(within(dialog).getByRole("button", { name: "Regenerate" }));
    await userEvent.tab();
    expect(document.activeElement).toBe(cancel);
    await userEvent.click(cancel);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.activeElement).toBe(regenerate);
    expect(hub.regenerateWorkPackage).not.toHaveBeenCalled();

    await userEvent.click(screen.getByRole("button", { name: "Drop" }));
    expect(screen.getByRole("dialog", { name: "Drop W-2?" })).toBeTruthy();
    await userEvent.keyboard("{Escape}");
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(hub.dropWorkPackage).not.toHaveBeenCalled();

    await userEvent.click(screen.getByRole("button", { name: "Drop" }));
    await userEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Drop" }));
    expect(hub.dropWorkPackage).toHaveBeenCalledWith("w1", "W-2");
    expect(hub.regenerateWorkPackage).not.toHaveBeenCalled();

    await userEvent.click(screen.getByRole("button", { name: "Regenerate" }));
    await userEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Regenerate" }));
    expect(hub.regenerateWorkPackage).toHaveBeenCalledWith("w1", "W-2");
  });

  it("a confirmed drop closes the open editor and moves focus to the title", async () => {
    await mount();
    await userEvent.click(screen.getByRole("tab", { name: "Spec" }));
    await userEvent.click(screen.getByRole("button", { name: "Edit" }));
    await userEvent.click(screen.getByRole("button", { name: "Drop" }));
    await userEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Drop" }));
    expect(hub.dropWorkPackage).toHaveBeenCalledWith("w1", "W-2");
    expect(screen.queryByRole("textbox", { name: "Spec" })).toBeNull();
    expect(document.activeElement).toBe(screen.getByRole("heading", { name: "Refund package" }));
  });

  it("closes the dialog unsent when a refresh shows the package dropped; Esc stays inside the dialog", async () => {
    const parentKey = vi.fn();
    const ui = (refreshKey: number) => (
      <I18nProvider>
        <div onKeyDown={parentKey}>
          <WorkPackageDetail workspaceId="w1" entryId="W-2" onClose={vi.fn()} onJumpToMessage={vi.fn()} refreshKey={refreshKey} />
        </div>
      </I18nProvider>
    );
    const { rerender } = render(ui(0));
    await act(async () => {});
    await userEvent.click(screen.getByRole("button", { name: "Drop" }));
    await userEvent.keyboard("{Escape}");
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(parentKey).not.toHaveBeenCalled();

    await userEvent.click(screen.getByRole("button", { name: "Regenerate" }));
    vi.mocked(hub.getWorkPackage).mockResolvedValue(pkg("dropped"));
    rerender(ui(1));
    await act(async () => {});
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.activeElement).toBe(screen.getByRole("heading", { name: "Refund package" }));
    expect(hub.regenerateWorkPackage).not.toHaveBeenCalled();
  });

  it("no approve for a draft that has no plan", async () => {
    vi.mocked(hub.getWorkPackage).mockResolvedValue(pkg("draft", { plan: null }));
    await mount();
    expect(screen.queryByRole("button", { name: "Approve" })).toBeNull();
  });

  it("shows a refused save inline", async () => {
    vi.mocked(hub.saveWorkPackageDoc).mockRejectedValue(new Error("缺少来源标记：- 7 天"));
    await mount();
    await userEvent.click(screen.getByRole("tab", { name: "Plan" }));
    await userEvent.click(screen.getByRole("button", { name: "Edit" }));
    await userEvent.click(screen.getByRole("button", { name: "Save" }));
    expect((await screen.findByRole("alert")).textContent).toBe("缺少来源标记：- 7 天");
  });

  it("does not confirm a git-verified task from the task button", async () => {
    vi.mocked(hub.getWorkPackage).mockResolvedValue(
      pkg("in_progress", {
        tasks: [
          task(1, { status: "verified", reportMessageId: "m_1", reportPassed: true } as never),
          task(2, { status: "verified", reportMessageId: "m_2", reportPassed: false } as never),
          task(3, { status: "verified", reportMessageId: "m_3", confirmedBy: "user", reportPassed: false } as never),
          task(4, { status: "reported", reportMessageId: "m_4" }),
        ],
      }),
    );
    await mount();
    const rows = screen.getAllByTestId("task-row");
    expect(within(rows[0]!).getByText("Commits checked")).toBeTruthy();
    expect(within(rows[0]!).queryByRole("button", { name: /Confirm implemented/ })).toBeNull();
    expect(within(rows[1]!).queryByText("Commits checked")).toBeNull();
    expect(within(rows[1]!).queryByText("Verified")).toBeNull();
    expect(within(rows[2]!).getByText("Task marked done by you")).toBeTruthy();
    expect(within(rows[2]!).queryByText("Accepted")).toBeNull();
    expect(within(rows[3]!).getByRole("button", { name: /Confirm implemented/ })).toBeTruthy();
  });

  it.each(["Approve", "Save", "Confirm implemented 1"])("%s goes away after use and leaves the focus on the title (#467)", async (name) => {
    vi.mocked(hub.getWorkPackage).mockResolvedValue(pkg("draft", { tasks: [task(1, { status: "reported" }), task(2, { status: "reported" })] }));
    const done = async () => { vi.mocked(hub.getWorkPackage).mockResolvedValue(pkg("approved", { tasks: [task(1), task(2, { status: "reported" })] })); return wpEntry("approved", []); };
    for (const f of [hub.approveWorkPackage, hub.saveWorkPackageDoc, hub.confirmWorkPackageTask]) vi.mocked(f).mockImplementation(done as never);
    await mount();
    if (name === "Save") await userEvent.click(screen.getByRole("tab", { name: "Spec" }));
    if (name === "Save") await userEvent.click(screen.getByRole("button", { name: "Edit" }));
    await userEvent.click(screen.getByRole("button", { name }));
    expect(screen.queryByRole("button", { name })).toBeNull();
    expect(document.activeElement).toBe(screen.getByRole("heading", { name: "Refund package" }));
  });

  it("task rows show status and confirm", async () => {
    const onJump = vi.fn();
    vi.mocked(hub.getWorkPackage).mockResolvedValue(
      pkg("in_progress", { tasks: [task(1, { status: "verified", reportMessageId: "m_1", reportPassed: true } as never), task(2, { status: "reported", inferred: true }), task(3, { status: "mismatch" }), task(4)] }),
    );
    await mount({ onJumpToMessage: onJump });
    const rows = screen.getAllByTestId("task-row");
    expect(rows).toHaveLength(4);
    expect(within(rows[0]!).getByText("Commits checked")).toBeTruthy();
    expect(within(rows[1]!).getByText("Reported (inferred from code)")).toBeTruthy();
    expect(within(rows[2]!).getByText("Mismatch").classList.contains("red")).toBe(true);
    expect(within(rows[3]!).getByText("Pending")).toBeTruthy();
    expect(within(rows[0]!).queryByRole("button", { name: /Confirm implemented/ })).toBeNull();
    expect(within(rows[3]!).queryByRole("button", { name: /Confirm implemented/ })).toBeNull();
    await userEvent.click(within(rows[0]!).getByRole("button", { name: "View report" }));
    expect(onJump).toHaveBeenCalledWith("m_1");
    await userEvent.click(within(rows[1]!).getByRole("button", { name: /Confirm implemented/ }));
    expect(hub.confirmWorkPackageTask).toHaveBeenCalledWith("w1", "W-2", 2);
  });

  describe("restore (#398)", () => {
    const restoreButton = () => screen.queryByRole("button", { name: "Restore" });
    const title = () => screen.getByRole("heading", { name: "Refund package" });

    it("offers Restore only for a dropped package", async () => {
      await mount();
      expect(restoreButton()).toBeNull();
      cleanup();
      vi.mocked(hub.getWorkPackage).mockResolvedValue(pkg("dropped"));
      await mount();
      expect(restoreButton()).toBeTruthy();
      expect(screen.queryByRole("button", { name: "Drop" })).toBeNull();
    });

    it("restores once without a dialog, says approval is needed and moves focus to the title", async () => {
      vi.mocked(hub.getWorkPackage).mockResolvedValue(pkg("dropped"));
      let finish!: (entry: Entry) => void;
      vi.mocked(hub.restoreEntry).mockReturnValue(new Promise((resolve) => { finish = resolve; }));
      await mount();
      restoreButton()!.focus();
      await userEvent.keyboard("{Enter}");
      expect(document.activeElement).toBe(restoreButton());
      await userEvent.keyboard("{Enter}");
      expect(hub.restoreEntry).toHaveBeenCalledExactlyOnceWith("w1", "W-2");
      expect(screen.queryByRole("dialog")).toBeNull();

      // Even if the reread fails, the page shows the draft the hub returned.
      vi.mocked(hub.getWorkPackage).mockRejectedValue(new Error("offline"));
      await act(async () => finish(pkg("draft").entry));
      expect(restoreButton()).toBeNull();
      for (const name of ["Approve", "Regenerate", "Drop"]) expect(screen.getByRole("button", { name })).toBeTruthy();
      expect(screen.getByRole("status").textContent).toBe("Restored as a draft; approve it again.");
      expect(document.activeElement).toBe(title());

      await userEvent.click(screen.getByRole("button", { name: "Approve" }));
      expect(screen.queryByRole("status")).toBeNull();
    });

    it("a failure shows a localised error and keeps the focused button", async () => {
      vi.mocked(hub.getWorkPackage).mockResolvedValue(pkg("dropped"));
      vi.mocked(hub.restoreEntry).mockRejectedValue(new Error("restore exploded"));
      await mount();
      await userEvent.click(restoreButton()!);
      expect(screen.getByRole("alert").textContent).toBe("Could not restore this entry.");
      expect(screen.queryByText(/exploded/)).toBeNull();
      expect(document.activeElement).toBe(restoreButton());
    });

    it("says to upgrade a hub that cannot restore a package, and keeps Restore (#450)", async () => {
      vi.mocked(hub.getWorkPackage).mockResolvedValue(pkg("dropped"));
      vi.mocked(hub.restoreEntry).mockRejectedValue(Object.assign(new Error("diagram W-2 not found"), { code: "hub.outdated" }));
      await mount();
      await userEvent.click(restoreButton()!);
      expect(screen.getByRole("alert").textContent).toBe("The hub is too old for this action. Upgrade the hub.");
      expect(restoreButton()!.getAttribute("aria-disabled")).toBe("false");
    });

    it("ends with the real state when someone else restored it first", async () => {
      vi.stubGlobal("EventSource", FakeEventSource);
      FakeEventSource.reset();
      vi.mocked(hub.getWorkPackage).mockResolvedValueOnce(pkg("dropped")).mockResolvedValue(pkg("approved"));
      vi.mocked(hub.restoreEntry).mockRejectedValue(new Error("only dropped entries can be restored"));
      await mount();
      await userEvent.click(restoreButton()!);
      expect(restoreButton()).toBeNull();
      expect(screen.getAllByText("Approved").length).toBeGreaterThan(0);
      expect(screen.queryByRole("alert")).toBeNull();
      expect(screen.queryByRole("status")).toBeNull();
      expect(document.activeElement).toBe(title());

      // A later drop elsewhere must not bring the old failure back.
      vi.mocked(hub.getWorkPackage).mockResolvedValue(pkg("dropped"));
      await act(async () => FakeEventSource.instances[0]!.send({ type: "knowledge.changed", entryId: "W-2" }));
      expect(restoreButton()).toBeTruthy();
      expect(screen.queryByRole("alert")).toBeNull();
    });

    it("without a refreshKey, follows a restore done elsewhere", async () => {
      vi.stubGlobal("EventSource", FakeEventSource);
      FakeEventSource.reset();
      vi.mocked(hub.getWorkPackage).mockResolvedValueOnce(pkg("dropped")).mockResolvedValue(pkg("draft"));
      await mount();
      await act(async () => FakeEventSource.instances[0]!.send({ type: "knowledge.changed", entryId: "W-2" }));
      expect(restoreButton()).toBeNull();
      expect(screen.getByRole("button", { name: "Drop" })).toBeTruthy();
    });
  });
});
