import { act, fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AttachmentView } from "@nema/shared";
import { Composer } from "@/components/Composer";
import * as hub from "@/lib/hub";
import { I18nProvider } from "@/lib/i18n";
import type { MentionContextResponse } from "@/lib/mentions";
import { resetSkillMenuCache } from "@/lib/skillMenu";
import { AgentReadinessHintContext } from "@/lib/agentReadinessHint";

vi.mock("@/lib/hub", () => ({
  uploadAttachment: vi.fn(),
  deleteAttachment: vi.fn(),
  attachmentCapabilities: vi.fn(),
  listSkills: vi.fn(),
  searchMentionContext: vi.fn(),
  tagEntries: vi.fn(),
  HubError: class HubError extends Error {
    status: number;
    constructor(status: number, message: string) {
      super(message);
      this.status = status;
    }
  },
}));

const mount = (onSend: (c: string, ids: string[]) => Promise<void>) =>
  render(
    <I18nProvider>
      <Composer onSend={onSend} />
    </I18nProvider>,
  );
const box = () => screen.getByRole("textbox") as HTMLTextAreaElement;

describe("Composer", () => {
  it("shows a quoted notice in the page's language, not as stored (#507)", () => {
    const quote = { role: "system" as const, content: "Processing failed: 出错了", meta: { notice: { code: "task.failed", params: { reason: "model.stream-interrupted" } } } };
    const { container } = render(<I18nProvider><Composer onSend={vi.fn()} quote={quote} /></I18nProvider>);
    expect(container.querySelector(".quote-bar")!.textContent).toContain("Processing failed: The model's answer broke off before it was complete.");
    expect(container.textContent).not.toContain("出错了");
  });
  it("marks a long quoted message as cut (#507)", () => {
    const { container } = render(<I18nProvider><Composer onSend={vi.fn()} quote={{ role: "user", content: "x".repeat(201), meta: null }} /></I18nProvider>);
    expect(container.querySelector(".quote-bar")!.textContent).toContain(`${"x".repeat(200)}…`);
  });
  it("/thread text posts a new thread", async () => {
    const onThread = vi.fn().mockResolvedValue(undefined);
    render(<I18nProvider><Composer onSend={vi.fn()} onThread={onThread} /></I18nProvider>);
    await userEvent.type(box(), "/thr");
    await userEvent.click(screen.getByRole("option", { name: /thread/i }));
    await userEvent.type(box(), "need details{Shift>}{Enter}{/Shift}");
    expect(onThread).toHaveBeenCalledWith("need details", [], []);
  });
  it("thread mode selects only visible slash commands by keyboard", async () => {
    const onSend = vi.fn().mockResolvedValue(undefined);
    render(<I18nProvider><Composer onSend={onSend} threadMode /></I18nProvider>);
    await userEvent.type(box(), "/");
    await userEvent.keyboard("{Enter}");
    expect(box().value).toContain("Say how far this is, based on the code");
    expect(box().value).not.toContain("/thread");
    expect(onSend).not.toHaveBeenCalled();
  });
  it("thread mode does not offer a typed /thread command", async () => {
    const onSend = vi.fn().mockResolvedValue(undefined);
    render(<I18nProvider><Composer onSend={onSend} threadMode /></I18nProvider>);
    await userEvent.type(box(), "/thread");
    expect(screen.queryByRole("option", { name: /thread/i })).toBeNull();
    await userEvent.keyboard("{Enter}");
    expect(onSend).not.toHaveBeenCalled();
  });
  it("Enter inserts a newline and does not send", async () => {
    const onSend = vi.fn().mockResolvedValue(undefined);
    mount(onSend);
    await userEvent.type(box(), "a{Enter}");
    expect(box().value).toBe("a\n");
    expect(onSend).not.toHaveBeenCalled();
  });
  it("Shift+Enter sends and clears", async () => {
    const onSend = vi.fn().mockResolvedValue(undefined);
    mount(onSend);
    await userEvent.type(box(), "a{Shift>}{Enter}{/Shift}");
    expect(onSend).toHaveBeenCalledWith("a", [], []);
    await vi.waitFor(() => expect(box().value).toBe(""));
  });
  it("keeps text typed while a send is in flight", async () => {
    let resolve!: () => void;
    const onSend = vi.fn(() => new Promise<void>((r) => (resolve = r)));
    mount(onSend);
    await userEvent.type(box(), "hello{Shift>}{Enter}{/Shift}");
    expect(onSend).toHaveBeenCalledWith("hello", [], []);
    await userEvent.type(box(), " world");
    resolve();
    await vi.waitFor(() => expect((screen.getByRole("button", { name: /送信|发送|Send/ }) as HTMLButtonElement).disabled).toBe(false));
    expect(box().value).toBe("world");
  });
  it("keeps the whole draft if the sent text was edited during the send", async () => {
    let resolve!: () => void;
    const onSend = vi.fn(() => new Promise<void>((r) => (resolve = r)));
    mount(onSend);
    await userEvent.type(box(), "abc{Shift>}{Enter}{/Shift}");
    await userEvent.clear(box());
    await userEvent.type(box(), "xyz");
    resolve();
    await vi.waitFor(() => expect(onSend).toHaveBeenCalledTimes(1));
    await new Promise((r) => setTimeout(r, 20));
    expect(box().value).toBe("xyz");
  });
  it("does not send during IME composition", async () => {
    const onSend = vi.fn().mockResolvedValue(undefined);
    mount(onSend);
    await userEvent.type(box(), "a");
    fireEvent.compositionStart(box());
    fireEvent.keyDown(box(), { key: "Enter", shiftKey: true, isComposing: true });
    expect(onSend).not.toHaveBeenCalled();
  });
  it("does not send on keyCode 229 without compositionstart (Safari)", async () => {
    const onSend = vi.fn().mockResolvedValue(undefined);
    mount(onSend);
    await userEvent.type(box(), "a");
    fireEvent.keyDown(box(), { key: "Enter", shiftKey: true, keyCode: 229 });
    expect(onSend).not.toHaveBeenCalled();
  });
  it("does not send when isComposing is set without compositionstart", async () => {
    const onSend = vi.fn().mockResolvedValue(undefined);
    mount(onSend);
    await userEvent.type(box(), "a");
    fireEvent.keyDown(box(), { key: "Enter", shiftKey: true, isComposing: true });
    expect(onSend).not.toHaveBeenCalled();
  });
  it("sends again after compositionend", async () => {
    const onSend = vi.fn().mockResolvedValue(undefined);
    mount(onSend);
    await userEvent.type(box(), "a");
    fireEvent.compositionStart(box());
    fireEvent.compositionEnd(box());
    fireEvent.keyDown(box(), { key: "Enter", shiftKey: true });
    expect(onSend).toHaveBeenCalledWith("a", [], []);
  });
  it("does not send whitespace-only content", async () => {
    const onSend = vi.fn().mockResolvedValue(undefined);
    mount(onSend);
    await userEvent.type(box(), "   {Shift>}{Enter}{/Shift}");
    expect(onSend).not.toHaveBeenCalled();
  });
  it("lists diagram types and Enter fills the one the typed prefix matches", async () => {
    mount(vi.fn().mockResolvedValue(undefined));
    await userEvent.type(box(), "/");
    expect(screen.getAllByRole("option")).toHaveLength(13);
    await userEvent.type(box(), "diagram:s");
    expect(screen.getAllByRole("option").map((o) => o.textContent)).toEqual(["/diagram:sequenceSequence"]);
    await userEvent.keyboard("{Enter}");
    expect(box().value).toBe("Draw a sequence code diagram.");
    expect(screen.queryByRole("listbox")).toBeNull();
  });
  it("Escape closes the slash menu until the query changes", async () => {
    mount(vi.fn().mockResolvedValue(undefined));
    await userEvent.type(box(), "/");
    await userEvent.keyboard("{Escape}");
    expect(screen.queryByRole("listbox")).toBeNull();
    await userEvent.type(box(), "p");
    expect(screen.getByRole("option", { name: /\/progress/ })).toBeTruthy();
  });
  it("keeps content and shows an error when sending fails", async () => {
    const onSend = vi.fn().mockRejectedValue(new Error("boom"));
    mount(onSend);
    await userEvent.type(box(), "keep{Shift>}{Enter}{/Shift}");
    expect((await screen.findByRole("alert")).textContent).toContain("boom");
    expect(box().value).toBe("keep");
  });
});

const png = (name = "shot.png") => new File([Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0])], name, { type: "image/png" });
const pdf = (name = "spec.pdf") => new File(["%PDF-1.7\n"], name, { type: "application/pdf" });
const staged = (file: File, id: string): AttachmentView => ({
  id, kind: file.type === "application/pdf" ? "pdf" : "image", mime: file.type, name: file.name, size: file.size, sha256: "a".repeat(64), messageId: null, status: "staged", deletedAt: null,
});
const allNative = { adapter: "codex-direct", image: "native", pdf: "native", text: "text" } as const;

describe("Composer attachments", () => {
  beforeEach(() => {
    vi.mocked(hub.attachmentCapabilities).mockResolvedValue(allNative);
    let n = 0;
    vi.mocked(hub.uploadAttachment).mockImplementation(async (_w, file) => staged(file as File, `att${++n}`));
    vi.mocked(hub.deleteAttachment).mockImplementation(async (_w, id) => ({ ...staged(png(), id), status: "deleted", deletedAt: "2026-10-30T00:00:00.000Z" }));
    vi.stubGlobal("URL", Object.assign(URL, { createObjectURL: vi.fn(() => "blob:preview"), revokeObjectURL: vi.fn() }));
  });
  afterEach(() => {
    vi.mocked(hub.uploadAttachment).mockReset();
    vi.mocked(hub.attachmentCapabilities).mockReset();
    vi.mocked(hub.deleteAttachment).mockReset();
    vi.unstubAllGlobals();
  });
  const mountWs = async (onSend: (c: string, ids: string[]) => Promise<void> = vi.fn().mockResolvedValue(undefined), onThread?: (c: string, ids: string[]) => Promise<void>) => {
    render(<I18nProvider><Composer workspaceId="w1" onSend={onSend} onThread={onThread} /></I18nProvider>);
    await act(async () => {});
    return onSend;
  };
  const picker = () => screen.getByLabelText("Choose files to attach") as HTMLInputElement;
  const sendButton = () => screen.getByRole("button", { name: /Send/ }) as HTMLButtonElement;

  it("hides the attachment entry when the hub has no attachment support", async () => {
    vi.mocked(hub.attachmentCapabilities).mockResolvedValue(null);
    await mountWs();
    expect(screen.queryByRole("button", { name: "Attach files" })).toBeNull();
    expect(screen.queryByLabelText("Choose files to attach")).toBeNull();
  });

  it("uploads a chosen file, previews it, and sends an attachment-only message", async () => {
    const onSend = await mountWs();
    expect(screen.getByRole("button", { name: "Attach files" })).toBeTruthy();
    const file = png();
    await userEvent.upload(picker(), file);
    await vi.waitFor(() => expect(hub.uploadAttachment).toHaveBeenCalledWith("w1", file, expect.stringMatching(/^[0-9a-f-]{36}$/)));
    expect((await screen.findByRole("img", { name: "shot.png" }) as HTMLImageElement).src).toBe("blob:preview");
    await vi.waitFor(() => expect(sendButton().disabled).toBe(false));
    await userEvent.click(sendButton());
    expect(onSend).toHaveBeenCalledWith("", ["att1"], []);
    await vi.waitFor(() => expect(screen.queryByRole("img", { name: "shot.png" })).toBeNull());
    expect(URL.revokeObjectURL).toHaveBeenCalledWith("blob:preview");
  });

  it("uploads pasted files", async () => {
    await mountWs();
    const file = png("pasted.png");
    fireEvent.paste(box(), { clipboardData: { files: [file], types: ["Files"], getData: () => "" } });
    await vi.waitFor(() => expect(hub.uploadAttachment).toHaveBeenCalledWith("w1", file, expect.any(String)));
  });

  it("pastes text, not an attachment, when the clipboard also holds a picture of it", async () => {
    await mountWs();
    fireEvent.paste(box(), { clipboardData: { files: [png("render.png")], types: ["text/plain", "Files"], getData: (t: string) => (t === "text/plain" ? "copied words" : "") } });
    await act(async () => {});
    expect(hub.uploadAttachment).not.toHaveBeenCalled();
  });

  it("uploads dropped files", async () => {
    await mountWs();
    const file = pdf();
    fireEvent.drop(box().closest(".composer")!, { dataTransfer: { files: [file], types: ["Files"] } });
    await vi.waitFor(() => expect(hub.uploadAttachment).toHaveBeenCalledWith("w1", file, expect.any(String)));
    expect(await screen.findByText("spec.pdf")).toBeTruthy();
  });

  it("cannot send while an upload is in flight", async () => {
    let finish!: (v: AttachmentView) => void;
    vi.mocked(hub.uploadAttachment).mockImplementation(() => new Promise((r) => (finish = r)));
    const onSend = await mountWs();
    const file = png();
    await userEvent.upload(picker(), file);
    expect(await screen.findByRole("progressbar", { name: "Uploading shot.png" })).toBeTruthy();
    expect(sendButton().disabled).toBe(true);
    fireEvent.keyDown(box(), { key: "Enter", shiftKey: true });
    expect(onSend).not.toHaveBeenCalled();
    await act(async () => finish(staged(file, "late")));
    await vi.waitFor(() => expect(sendButton().disabled).toBe(false));
  });

  it("refuses an oversize file before uploading it", async () => {
    await mountWs();
    const big = pdf("big.pdf");
    Object.defineProperty(big, "size", { value: 21 * 1024 * 1024 });
    await userEvent.upload(picker(), big);
    expect((await screen.findByRole("alert")).textContent).toContain("big.pdf");
    expect(hub.uploadAttachment).not.toHaveBeenCalled();
  });

  it("refuses a file whose extension does not match its content", async () => {
    await mountWs();
    await userEvent.upload(picker(), new File(["%PDF-1.7"], "fake.png"));
    expect((await screen.findByRole("alert")).textContent).toContain("fake.png");
    expect(hub.uploadAttachment).not.toHaveBeenCalled();
  });

  it("blocks sending a type the adapter cannot read, with the reason", async () => {
    vi.mocked(hub.attachmentCapabilities).mockResolvedValue({ adapter: "claude-code", image: "native", pdf: "unknown", text: "text" });
    const onSend = await mountWs();
    await userEvent.upload(picker(), pdf());
    expect((await screen.findByText(/claude-code/)).textContent).toContain("spec.pdf");
    await userEvent.type(box(), "read this");
    expect(sendButton().disabled).toBe(true);
    fireEvent.keyDown(box(), { key: "Enter", shiftKey: true });
    expect(onSend).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole("button", { name: "Remove spec.pdf" }));
    await vi.waitFor(() => expect(sendButton().disabled).toBe(false));
  });

  it("still allows attachments when the daemon cannot be asked, and says the daemon will check", async () => {
    vi.mocked(hub.attachmentCapabilities).mockRejectedValue(new hub.HubError(503, "daemon offline"));
    const onSend = await mountWs();
    await userEvent.upload(picker(), pdf());
    expect(await screen.findByText(/the daemon checks/i)).toBeTruthy();
    await vi.waitFor(() => expect(sendButton().disabled).toBe(false));
    await userEvent.click(sendButton());
    expect(onSend).toHaveBeenCalledWith("", ["att1"], []);
  });

  it("keeps text and attachments when sending fails", async () => {
    const onSend = await mountWs(vi.fn().mockRejectedValue(new Error("boom")));
    await userEvent.upload(picker(), png());
    await userEvent.type(box(), "look");
    await vi.waitFor(() => expect(sendButton().disabled).toBe(false));
    await userEvent.click(sendButton());
    expect(onSend).toHaveBeenCalledWith("look", ["att1"], []);
    expect((await screen.findByRole("alert")).textContent).toContain("boom");
    expect(box().value).toBe("look");
    expect(screen.getByRole("img", { name: "shot.png" })).toBeTruthy();
  });

  it("blocks sending after a failed upload and retries with the same upload key", async () => {
    vi.mocked(hub.uploadAttachment).mockRejectedValueOnce(new hub.HubError(507, "attachment storage is full"));
    const onSend = await mountWs();
    await userEvent.upload(picker(), png());
    expect(await screen.findByText(/attachment storage is full/)).toBeTruthy();
    await userEvent.type(box(), "x");
    expect(sendButton().disabled).toBe(true);
    await userEvent.click(screen.getByRole("button", { name: "Retry shot.png" }));
    await vi.waitFor(() => expect(hub.uploadAttachment).toHaveBeenCalledTimes(2));
    const keys = vi.mocked(hub.uploadAttachment).mock.calls.map((c) => c[2]);
    expect(keys[0]).toBe(keys[1]);
    await vi.waitFor(() => expect(sendButton().disabled).toBe(false));
    await userEvent.click(sendButton());
    expect(onSend).toHaveBeenCalledWith("x", ["att1"], []);
  });

  it("passes attachments to a /thread command", async () => {
    const onThread = vi.fn().mockResolvedValue(undefined);
    await mountWs(vi.fn(), onThread);
    await userEvent.upload(picker(), png());
    await vi.waitFor(() => expect(sendButton().disabled).toBe(false));
    await userEvent.type(box(), "/thread look here");
    fireEvent.keyDown(box(), { key: "Escape" });
    fireEvent.keyDown(box(), { key: "Enter", shiftKey: true });
    await vi.waitFor(() => expect(onThread).toHaveBeenCalledWith("look here", ["att1"], []));
  });

  it("waits for a fresh capability answer before sending", async () => {
    let answer!: (v: Awaited<ReturnType<typeof hub.attachmentCapabilities>>) => void;
    const onSend = await mountWs();
    vi.mocked(hub.attachmentCapabilities).mockImplementation(() => new Promise((r) => (answer = r)));
    await userEvent.upload(picker(), pdf());
    await screen.findByText("spec.pdf");
    await vi.waitFor(() => expect(vi.mocked(hub.uploadAttachment)).toHaveBeenCalled());
    await act(async () => {});
    expect(sendButton().disabled).toBe(true);
    fireEvent.keyDown(box(), { key: "Enter", shiftKey: true });
    expect(onSend).not.toHaveBeenCalled();
    await act(async () => answer({ adapter: "claude-code", image: "native", pdf: "unknown", text: "text" }));
    expect(await screen.findByText(/claude-code/)).toBeTruthy();
    expect(sendButton().disabled).toBe(true);
  });

  it("does not send text while a picked file is still being read", async () => {
    const onSend = await mountWs();
    const file = png();
    let release!: (b: ArrayBuffer) => void;
    vi.spyOn(file, "arrayBuffer").mockReturnValue(new Promise((r) => (release = r)));
    await userEvent.type(box(), "with file");
    fireEvent.change(picker(), { target: { files: [file] } });
    await act(async () => {});
    expect(sendButton().disabled).toBe(true);
    fireEvent.keyDown(box(), { key: "Enter", shiftKey: true });
    expect(onSend).not.toHaveBeenCalled();
    await act(async () => release(Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0]).buffer));
    await vi.waitFor(() => expect(sendButton().disabled).toBe(false));
    await userEvent.click(sendButton());
    expect(onSend).toHaveBeenCalledWith("with file", ["att1"], []);
  });

  it("says when a file cannot be read", async () => {
    await mountWs();
    const file = png("locked.png");
    vi.spyOn(file, "arrayBuffer").mockRejectedValue(new DOMException("NotReadableError"));
    await userEvent.upload(picker(), file);
    expect((await screen.findByRole("alert")).textContent).toContain("locked.png");
    expect(hub.uploadAttachment).not.toHaveBeenCalled();
  });

  it("keeps the eight-file limit across overlapping adds", async () => {
    await mountWs();
    const target = box().closest(".composer")!;
    const batch = (from: number) => Array.from({ length: 5 }, (_, i) => png(`q${from + i}.png`));
    fireEvent.drop(target, { dataTransfer: { files: batch(0), types: ["Files"] } });
    fireEvent.drop(target, { dataTransfer: { files: batch(5), types: ["Files"] } });
    await vi.waitFor(() => expect(hub.uploadAttachment).toHaveBeenCalledTimes(8));
    await act(async () => {});
    expect(hub.uploadAttachment).toHaveBeenCalledTimes(8);
  });

  it("gives back a staged upload that is removed from the tray", async () => {
    await mountWs();
    await userEvent.upload(picker(), png());
    await vi.waitFor(() => expect(sendButton().disabled).toBe(false));
    await userEvent.click(screen.getByRole("button", { name: "Remove shot.png" }));
    await vi.waitFor(() => expect(hub.deleteAttachment).toHaveBeenCalledWith("w1", "att1"));
  });

  it("gives back an upload that finishes after its item was removed", async () => {
    let finish!: (v: AttachmentView) => void;
    vi.mocked(hub.uploadAttachment).mockImplementation(() => new Promise((r) => (finish = r)));
    await mountWs();
    const file = png();
    await userEvent.upload(picker(), file);
    await screen.findByRole("progressbar", { name: "Uploading shot.png" });
    await userEvent.click(screen.getByRole("button", { name: "Remove shot.png" }));
    expect(hub.deleteAttachment).not.toHaveBeenCalled();
    await act(async () => finish(staged(file, "late")));
    await vi.waitFor(() => expect(hub.deleteAttachment).toHaveBeenCalledWith("w1", "late"));
    expect(screen.queryByText("shot.png")).toBeNull();
  });

  it("gives back staged uploads when the composer goes away, but not sent ones", async () => {
    const { unmount } = render(<I18nProvider><Composer workspaceId="w1" onSend={vi.fn().mockResolvedValue(undefined)} /></I18nProvider>);
    await act(async () => {});
    await userEvent.upload(picker(), png("sent.png"));
    await vi.waitFor(() => expect(sendButton().disabled).toBe(false));
    await userEvent.click(sendButton());
    await vi.waitFor(() => expect(screen.queryByText("sent.png")).toBeNull());
    await userEvent.upload(picker(), png("draft.png"));
    await vi.waitFor(() => expect(sendButton().disabled).toBe(false));
    unmount();
    await vi.waitFor(() => expect(hub.deleteAttachment).toHaveBeenCalledTimes(1));
    expect(hub.deleteAttachment).toHaveBeenCalledWith("w1", "att2");
  });

  it("allows at most eight attachments", async () => {
    await mountWs();
    const files = Array.from({ length: 9 }, (_, i) => png(`p${i}.png`));
    await userEvent.upload(picker(), files);
    expect((await screen.findByRole("alert")).textContent).toContain("p8.png");
    await vi.waitFor(() => expect(hub.uploadAttachment).toHaveBeenCalledTimes(8));
  });
});

describe("Composer Skills menu", () => {
  const rows = [
    { id: "tdd", name: "tdd", description: "Write the test first.", command: "/tdd", invocation: "model-and-user", repoId: null },
    { id: "thread", name: "thread", description: "Shares a built-in name.", command: "/skill:thread", invocation: "model-and-user", repoId: null },
  ];
  beforeEach(() => {
    resetSkillMenuCache();
    vi.mocked(hub.attachmentCapabilities).mockResolvedValue({ adapter: "codex-direct", image: "native", pdf: "native", text: "text" });
    vi.mocked(hub.listSkills).mockResolvedValue({ supported: true, skills: rows });
    vi.stubGlobal("URL", Object.assign(URL, { createObjectURL: vi.fn(() => "blob:preview"), revokeObjectURL: vi.fn() }));
  });
  afterEach(() => {
    vi.mocked(hub.listSkills).mockReset();
    vi.mocked(hub.attachmentCapabilities).mockReset();
    vi.mocked(hub.uploadAttachment).mockReset();
    vi.unstubAllGlobals();
  });
  const mountWs = async (onSend = vi.fn().mockResolvedValue(undefined), onThread?: (c: string, ids: string[]) => Promise<void>) => {
    render(<I18nProvider><Composer workspaceId="w1" onSend={onSend} onThread={onThread} /></I18nProvider>);
    await act(async () => {});
    return onSend;
  };

  it("offers Skills after the commands when / starts the message, and inserts the command", async () => {
    await mountWs();
    await userEvent.type(box(), "/td");
    expect(screen.getByText("Skills")).toBeTruthy();
    await userEvent.click(screen.getByRole("option", { name: /\/tdd/ }));
    expect(box().value).toBe("/tdd ");
    expect(hub.listSkills).toHaveBeenCalledWith("w1");
  });

  it("a Skill with a built-in name sits under Skills as /skill:name; Enter on the command still picks the command", async () => {
    const onThread = vi.fn().mockResolvedValue(undefined);
    await mountWs(vi.fn().mockResolvedValue(undefined), onThread);
    await userEvent.type(box(), "/thread");
    const options = screen.getAllByRole("option").map((o) => o.textContent);
    expect(options[0]).toMatch(/^\/thread/);
    expect(options[1]).toMatch(/^\/skill:thread/);
    await userEvent.click(screen.getAllByRole("option")[1]!);
    expect(box().value).toBe("/skill:thread ");
  });

  it("on a later line only the built-in commands show", async () => {
    await mountWs();
    await userEvent.type(box(), "hello{Enter}/td");
    expect(screen.queryByRole("option", { name: /\/tdd/ })).toBeNull();
  });

  it("says what a Skill is missing, and when its name does not match its folder", async () => {
    vi.mocked(hub.listSkills).mockResolvedValue({
      supported: true,
      skills: [{
        id: "notes",
        name: "other",
        description: "Take notes.",
        command: "/notes",
        invocation: "model-and-user",
        repoId: null,
        runtimes: [
          { adapter: "claude-code", support: "partial", missing: ["scripts"], notes: [] },
          { adapter: "codex-direct", support: "full", missing: [], notes: [] },
        ],
        diagnostics: ["name-folder-mismatch"],
      }],
    });
    resetSkillMenuCache();
    await mountWs();
    await userEvent.type(box(), "/notes");
    const option = screen.getByRole("option", { name: /\/notes/ });
    expect(option.textContent).toContain("Claude Code is missing scripts");
    expect(option.textContent).toContain("does not match the folder");
    expect(option.textContent).not.toContain("Codex is missing");
  });

  it("an older daemon leaves only the built-in commands", async () => {
    vi.mocked(hub.listSkills).mockResolvedValue({ supported: false, skills: [] });
    await mountWs();
    await userEvent.type(box(), "/");
    expect(screen.queryByText("Skills")).toBeNull();
    expect(screen.getByRole("option", { name: /\/thread/ })).toBeTruthy();
  });

  it("/tdd with an attachment sends both; an upload in flight still holds it back", async () => {
    let finish!: (v: AttachmentView) => void;
    vi.mocked(hub.uploadAttachment).mockImplementation(() => new Promise((r) => (finish = r)));
    const onSend = await mountWs();
    await userEvent.type(box(), "/td");
    await userEvent.keyboard("{Enter}");
    await userEvent.type(box(), "write it");
    const file = new File([new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])], "shot.png", { type: "image/png" });
    await userEvent.upload(screen.getByLabelText("Choose files to attach") as HTMLInputElement, file);
    await userEvent.keyboard("{Shift>}{Enter}{/Shift}");
    expect(onSend).not.toHaveBeenCalled();
    await act(async () => finish({ id: "att1", kind: "image", mime: "image/png", name: "shot.png", size: file.size, sha256: "a".repeat(64), messageId: null, status: "staged", deletedAt: null }));
    await vi.waitFor(() => expect((screen.getByRole("button", { name: /Send/ }) as HTMLButtonElement).disabled).toBe(false));
    await userEvent.click(screen.getByRole("button", { name: /Send/ }));
    expect(onSend).toHaveBeenCalledWith("/tdd write it", ["att1"], []);
  });
});

describe("Composer @ mentions", () => {
  const ctx: MentionContextResponse = {
    status: "ok",
    entries: [
      { id: "D-12", kind: "decision", title: "发布流程", status: "active" },
    ],
    attachments: [{ id: "att_1", name: "发布会截图.png", kind: "image", size: 100, messageId: "m_1", createdAt: "2026-10-30T00:00:00.000Z" }],
    threads: [{ id: "m_2", title: "发布流程讨论", lastReplyAt: null }],
    truncated: false,
  };

  beforeEach(() => {
    vi.mocked(hub.listSkills).mockResolvedValue({ supported: true, skills: [] });
    vi.mocked(hub.searchMentionContext).mockResolvedValue(ctx);
  });

  const mountWs = (onSend: (c: string, ids: string[], mentions?: unknown[]) => Promise<void>, extra: Record<string, unknown> = {}) =>
    render(<I18nProvider><Composer workspaceId="w1" onSend={onSend} {...extra} /></I18nProvider>);

  it.each([["en", "Topic"], ["zh", "话题"], ["ja", "スレッド"]])("names a thread in the interface language %s (#519)", async (locale, word) => {
    localStorage.setItem("nema.locale", locale);
    mountWs(vi.fn());
    await userEvent.type(box(), "@发布");
    expect((await screen.findByRole("option", { name: /发布流程讨论/ })).textContent).toBe(`发布流程讨论${word}`);
    localStorage.removeItem("nema.locale");
  });

  it("shows the three groups once the query settles, and chooses with Enter", async () => {
    const onSend = vi.fn().mockResolvedValue(undefined);
    mountWs(onSend);
    await userEvent.type(box(), "@发布");
    const menu = await screen.findByRole("listbox", { name: /mention|提及/i });
    expect(menu).toBeTruthy();
    expect(await screen.findByRole("option", { name: /D-12/ })).toBeTruthy();
    expect(screen.getByRole("option", { name: /发布会截图/ })).toBeTruthy();
    await vi.waitFor(() => expect(hub.searchMentionContext).toHaveBeenCalledWith("w1", "发布", expect.any(AbortSignal)));
    // Arrow down once and the active row really is the second one: the assertion below would fail if
    // navigation did nothing (the first row would be inserted instead).
    fireEvent.keyDown(box(), { key: "ArrowDown" });
    expect(screen.getByRole("option", { name: /发布会截图/ }).getAttribute("aria-selected")).toBe("true");
    expect(screen.getByRole("option", { name: /D-12/ }).getAttribute("aria-selected")).toBe("false");
    fireEvent.keyDown(box(), { key: "ArrowUp" });
    expect(screen.getByRole("option", { name: /D-12/ }).getAttribute("aria-selected")).toBe("true");
    fireEvent.keyDown(box(), { key: "Enter" });
    expect(box().value).toContain("[D-12] ");
    expect(screen.getByTestId("mention-chip").textContent).toContain("[D-12]");
    fireEvent.keyDown(box(), { key: "Enter", shiftKey: true });
    await vi.waitFor(() => expect(onSend).toHaveBeenCalledWith("[D-12]", [], [{ type: "entry", id: "D-12", text: "[D-12]" }]));
  });

  it("sends and clears a clicked entry mention after typing the message (#303)", async () => {
    const onSend = vi.fn().mockResolvedValue(undefined);
    mountWs(onSend);
    await userEvent.type(box(), "@D-12");
    await userEvent.click(await screen.findByRole("option", { name: /D-12/ }));
    await userEvent.type(box(), "check the release process");
    expect(screen.getByTestId("mention-chip").textContent).toContain("[D-12]");

    await userEvent.click(screen.getByRole("button", { name: /^Send\b/ }));

    expect(onSend).toHaveBeenCalledExactlyOnceWith("[D-12] check the release process", [], [
      { type: "entry", id: "D-12", text: "[D-12]" },
    ]);
    expect(box().value).toBe("");
    expect(screen.queryByTestId("mention-chip")).toBeNull();
  });

  it("keeps a mention added while a send is in flight (#303)", async () => {
    let resolveSend!: () => void;
    const onSend = vi.fn().mockImplementation(() => new Promise<void>((resolve) => { resolveSend = resolve; }));
    mountWs(onSend);
    await userEvent.type(box(), "@D-12");
    await userEvent.click(await screen.findByRole("option", { name: /D-12/ }));
    await userEvent.type(box(), "first");
    await userEvent.click(screen.getByRole("button", { name: /^Send\b/ }));
    expect(onSend).toHaveBeenCalledExactlyOnceWith("[D-12] first", [], [
      { type: "entry", id: "D-12", text: "[D-12]" },
    ]);

    // The same entry mentioned again while the first send is still pending:
    // this chip was not part of the send and must survive its cleanup.
    await userEvent.type(box(), " @D-12");
    await userEvent.click(await screen.findByRole("option", { name: /D-12/ }));
    expect(screen.getAllByTestId("mention-chip")).toHaveLength(2);

    resolveSend();
    await vi.waitFor(() => expect(screen.getAllByTestId("mention-chip")).toHaveLength(1));
    expect(screen.getByTestId("mention-chip").textContent).toContain("[D-12]");
    expect(box().value).toContain("[D-12]");
  });

  it("chooses a member: inserts @name, or the localized me for a null name, and sends a member mention (#163)", async () => {
    vi.mocked(hub.searchMentionContext).mockResolvedValue({
      ...ctx, entries: [], attachments: [], threads: [],
      members: [{ id: "usr_local", displayName: null, role: "owner" }, { id: "usr_zhang", displayName: "张三", role: "member" }],
    });
    const onSend = vi.fn().mockResolvedValue(undefined);
    mountWs(onSend);
    await userEvent.type(box(), "@");
    expect(await screen.findByRole("option", { name: /^Me/ })).toBeTruthy();
    await userEvent.click(screen.getByRole("option", { name: /张三/ }));
    fireEvent.keyDown(box(), { key: "Enter", shiftKey: true });
    await vi.waitFor(() => expect(onSend).toHaveBeenCalledWith("@张三", [], [{ type: "member", id: "usr_zhang", text: "@张三" }]));
  });

  it("browses the next bounded page and selects a target beyond the old pool", async () => {
    vi.mocked(hub.searchMentionContext).mockImplementation(async (_id, q, _signal, cursor) => {
      if (q !== "") return ctx;
      return cursor ? { ...ctx, entries: [{ id: "D-513", kind: "decision", title: "Late target", status: "active" }], nextCursor: undefined }
        : { ...ctx, nextCursor: "browse-next" };
    });
    const onSend = vi.fn().mockResolvedValue(undefined);
    mountWs(onSend);
    await userEvent.type(box(), "@");
    await userEvent.click(await screen.findByRole("button", { name: /Next mention candidates/ }));
    expect(await screen.findByRole("option", { name: /D-513/ })).toBeTruthy();
    expect(screen.queryByRole("option", { name: /D-12/ })).toBeNull();
    fireEvent.keyDown(box(), { key: "Enter" });
    fireEvent.keyDown(box(), { key: "Enter", shiftKey: true });
    await vi.waitFor(() => expect(onSend).toHaveBeenCalledWith("[D-513]", [], [{ type: "entry", id: "D-513", text: "[D-513]" }]));
  });

  it("resets browse continuation when the query changes and ignores a late browse response", async () => {
    let finish!: (ctx: MentionContextResponse) => void;
    vi.mocked(hub.searchMentionContext).mockImplementation(async (_id, q, _signal, cursor) => {
      if (cursor) return new Promise((resolve) => { finish = resolve; });
      return q === "" ? { ...ctx, nextCursor: "browse-next" } : ctx;
    });
    mountWs(vi.fn().mockResolvedValue(undefined));
    await userEvent.type(box(), "@");
    fireEvent.keyDown(box(), { key: "PageDown" });
    // Wait for the first page before using the browse keyboard shortcut.
    await screen.findByRole("button", { name: /Next mention candidates/ });
    fireEvent.keyDown(box(), { key: "PageDown" });
    await vi.waitFor(() => expect(finish).toEqual(expect.any(Function)));
    await userEvent.type(box(), "typed");
    expect(await screen.findByRole("option", { name: /D-12/ })).toBeTruthy();
    await act(async () => finish({ ...ctx, entries: [{ id: "D-513", kind: "decision", title: "Late", status: "active" }] }));
    expect(screen.queryByRole("option", { name: /D-513/ })).toBeNull();
    await userEvent.clear(box());
    await userEvent.type(box(), "@");
    expect(await screen.findByRole("button", { name: /Next mention candidates/ })).toBeTruthy();
  });

  it("inserts a file mention with the 附件 text and removes both text and chip from the chip's ×", async () => {
    const onSend = vi.fn().mockResolvedValue(undefined);
    mountWs(onSend);
    await userEvent.type(box(), "@截图");
    await (await screen.findByRole("option", { name: /发布会截图/ })).click();
    expect(box().value).toBe("`附件：发布会截图.png` ");
    const chip = screen.getByTestId("mention-chip");
    await userEvent.click(chip.querySelector("button")!);
    expect(box().value).toBe("");
    expect(screen.queryByTestId("mention-chip")).toBeNull();
  });

  it("drops the chip when its text is typed away", async () => {
    mountWs(vi.fn().mockResolvedValue(undefined));
    await userEvent.type(box(), "@D-12");
    await (await screen.findByRole("option", { name: /D-12/ })).click();
    expect(screen.getByTestId("mention-chip")).toBeTruthy();
    await userEvent.clear(box());
    await userEvent.type(box(), "别的");
    expect(screen.queryByTestId("mention-chip")).toBeNull();
  });

  it("an @ in the middle of a line opens only the mention menu, and / at the start still opens commands", async () => {
    mountWs(vi.fn().mockResolvedValue(undefined), { onThread: vi.fn().mockResolvedValue(undefined) });
    await userEvent.type(box(), "先说一句 @发");
    expect(await screen.findByRole("listbox", { name: /mention|提及/i })).toBeTruthy();
    expect(screen.queryByRole("listbox", { name: /commands|命令/i })).toBeNull();
    fireEvent.keyDown(box(), { key: "Escape" });
    await userEvent.clear(box());
    await userEvent.type(box(), "/thr");
    expect(await screen.findByRole("listbox", { name: /commands|命令/i })).toBeTruthy();
    expect(screen.queryByRole("listbox", { name: /mention|提及/i })).toBeNull();
  });

  it("does not open for an email-like a@b or inside a code fence", async () => {
    mountWs(vi.fn().mockResolvedValue(undefined));
    await userEvent.type(box(), "a@b");
    expect(screen.queryByRole("listbox", { name: /mention|提及/i })).toBeNull();
    await userEvent.clear(box());
    await userEvent.type(box(), "```");
    await userEvent.type(box(), "{Enter}@发");
    expect(screen.queryByRole("listbox", { name: /mention|提及/i })).toBeNull();
  });

  it("does not reuse a mention result cached for another workspace", async () => {
    vi.mocked(hub.searchMentionContext).mockResolvedValue(ctx);
    const view = render(<I18nProvider><Composer workspaceId="w1" onSend={vi.fn().mockResolvedValue(undefined)} /></I18nProvider>);
    await userEvent.type(box(), "@发布");
    await vi.waitFor(() => expect(hub.searchMentionContext).toHaveBeenCalledWith("w1", "发布", expect.any(AbortSignal)));
    view.rerender(<I18nProvider><Composer workspaceId="w2" onSend={vi.fn().mockResolvedValue(undefined)} /></I18nProvider>);
    await vi.waitFor(() => expect(hub.searchMentionContext).toHaveBeenCalledWith("w2", "发布", expect.any(AbortSignal)));
  });

  it("drops a slower older query and does not let it fill the cache", async () => {
    let resolveOld!: (value: MentionContextResponse) => void;
    let resolveNew!: (value: MentionContextResponse) => void;
    vi.mocked(hub.searchMentionContext).mockImplementation((_id, q) => {
      if (q === "aaaa") return new Promise((resolve) => { resolveOld = resolve; });
      return new Promise((resolve) => { resolveNew = resolve; });
    });
    mountWs(vi.fn().mockResolvedValue(undefined));
    await userEvent.type(box(), "@aaaa");
    await vi.waitFor(() => expect(hub.searchMentionContext).toHaveBeenCalledWith("w1", "aaaa", expect.any(AbortSignal)));
    await userEvent.clear(box());
    await userEvent.type(box(), "@bbbb");
    await vi.waitFor(() => expect(hub.searchMentionContext).toHaveBeenCalledWith("w1", "bbbb", expect.any(AbortSignal)));
    const newer: MentionContextResponse = { status: "ok", entries: [{ id: "D-2", kind: "decision", title: "新", status: "active" }], attachments: [], threads: [], truncated: false, attachmentBudgetExhausted: false };
    const older: MentionContextResponse = { status: "ok", entries: [{ id: "D-1", kind: "decision", title: "旧", status: "active" }], attachments: [], threads: [], truncated: false, attachmentBudgetExhausted: false };
    await act(async () => { resolveNew(newer); });
    expect(await screen.findByRole("option", { name: /D-2/ })).toBeTruthy();
    await act(async () => { resolveOld(older); });
    expect(screen.queryByRole("option", { name: /D-1/ })).toBeNull();
    await userEvent.clear(box());
    await userEvent.type(box(), "@aaaa");
    await vi.waitFor(() => expect(vi.mocked(hub.searchMentionContext).mock.calls.filter((call) => call[1] === "aaaa")).toHaveLength(2));
  });

  it("does not insert the previous row while the next query is still in flight", async () => {
    let resolveNext!: (value: MentionContextResponse) => void;
    vi.mocked(hub.searchMentionContext).mockImplementation((_id, q) => (
      q === "发" ? Promise.resolve(ctx) : new Promise((resolve) => { resolveNext = resolve; })
    ));
    mountWs(vi.fn().mockResolvedValue(undefined));
    await userEvent.type(box(), "@发");
    expect(await screen.findByRole("option", { name: /D-12/ })).toBeTruthy();
    await userEvent.type(box(), "布");
    await vi.waitFor(() => expect(hub.searchMentionContext).toHaveBeenCalledWith("w1", "发布", expect.any(AbortSignal)));
    fireEvent.keyDown(box(), { key: "Enter" });
    expect(box().value).toBe("@发布");
    resolveNext(ctx);
  });

  it("aborts the mention request that the next query replaced", async () => {
    const signals: AbortSignal[] = [];
    vi.mocked(hub.searchMentionContext).mockImplementation((_id, _q, signal?: AbortSignal) => {
      if (signal) signals.push(signal);
      return Promise.resolve(ctx);
    });
    mountWs(vi.fn().mockResolvedValue(undefined));
    await userEvent.type(box(), "@发");
    await vi.waitFor(() => expect(signals.length).toBeGreaterThan(0));
    await userEvent.type(box(), "布");
    await vi.waitFor(() => expect(signals.length).toBeGreaterThan(1));
    expect(signals[0]!.aborted).toBe(true);
    expect(signals.at(-1)!.aborted).toBe(false);
  });

  it("does not cache an unfinished attachment scan, and says the menu is not a finished empty result", async () => {
    vi.mocked(hub.searchMentionContext).mockResolvedValue({
      status: "ok", entries: [], attachments: [], threads: [], truncated: true, attachmentBudgetExhausted: true,
    });
    mountWs(vi.fn().mockResolvedValue(undefined));
    await userEvent.type(box(), "@zzzz");
    expect(await screen.findByText(/Checked 50 files and have not finished\. Please enter a more specific keyword\.|已检查 50 个文件，尚未查完，请输入更具体的关键词。/)).toBeTruthy();
    expect(screen.queryByText(/Nothing matches|没有与/)).toBeNull();
    await userEvent.clear(box());
    await userEvent.type(box(), "@zzzz");
    await vi.waitFor(() => expect(vi.mocked(hub.searchMentionContext).mock.calls.filter((call) => call[1] === "zzzz")).toHaveLength(2));
  });

  it("still caches a menu that is short only because more than eight rows matched", async () => {
    vi.mocked(hub.searchMentionContext).mockResolvedValue({ ...ctx, truncated: true, attachmentBudgetExhausted: false });
    mountWs(vi.fn().mockResolvedValue(undefined));
    await userEvent.type(box(), "@发布");
    expect(await screen.findByRole("option", { name: /D-12/ })).toBeTruthy();
    await userEvent.clear(box());
    await userEvent.type(box(), "@发布");
    expect(await screen.findByRole("option", { name: /D-12/ })).toBeTruthy();
    expect(vi.mocked(hub.searchMentionContext).mock.calls.filter((call) => call[1] === "发布")).toHaveLength(1);
  });

  it("says when there is nothing to mention yet", async () => {
    vi.mocked(hub.searchMentionContext).mockResolvedValue({ status: "ok", entries: [], attachments: [], threads: [], truncated: false });
    mountWs(vi.fn().mockResolvedValue(undefined));
    await userEvent.type(box(), "@x");
    // A real answer with nothing in it and a query typed: "no match", not "the workspace has no files".
    expect(await screen.findByText(/Nothing matches|没有与/)).toBeTruthy();
  });

  it("sends mentions from a /thread command too", async () => {
    const onThread = vi.fn().mockResolvedValue(undefined);
    mountWs(vi.fn(), { onThread });
    await userEvent.type(box(), "/thr");
    await userEvent.click(await screen.findByRole("option", { name: /^\/thread/ }));
    await userEvent.type(box(), "细节 @D-12");
    await (await screen.findByRole("option", { name: /D-12/ })).click();
    await userEvent.click(screen.getByRole("button", { name: /^Send\b/ }));
    await vi.waitFor(() => expect(onThread).toHaveBeenCalledWith("细节 [D-12]", [], [{ type: "entry", id: "D-12", text: "[D-12]" }]));
    expect(screen.queryByTestId("mention-chip")).toBeNull();
  });
});


it("expands tags to ordinary entry mentions for an old hub", async () => {
  vi.mocked(hub.searchMentionContext).mockResolvedValue({ status: "ok", entries: [], tags: [{ tag: "支付", active: 2, inactive: 1 }], attachments: [], threads: [], truncated: false });
  vi.mocked(hub.tagEntries).mockResolvedValue({ entries: [{ id: "D-3", kind: "decision", title: "Decision", status: "active" }, { id: "R-7", kind: "requirement", title: "Requirement", status: "active" }] });
  const onSend = vi.fn().mockResolvedValue(undefined);
  render(<I18nProvider><Composer workspaceId="tag-workspace" onSend={onSend} /></I18nProvider>);
  await userEvent.type(box(), "@支付");
  await userEvent.click(await screen.findByRole("option", { name: /#支付/ }));
  expect(box().value).toBe("#支付：[D-3] [R-7] ");
  await userEvent.keyboard("{Shift>}{Enter}{/Shift}");
  expect(onSend).toHaveBeenCalledWith("#支付：[D-3] [R-7]", [], [{ type: "entry", id: "D-3", text: "[D-3]" }, { type: "entry", id: "R-7", text: "[R-7]" }]);
});

it("disables an oversized tag and explains why without inserting", async () => {
  vi.mocked(hub.searchMentionContext).mockResolvedValue({ status: "ok", entries: [], tags: [{ tag: "large", active: 21, inactive: 0 }], attachments: [], threads: [], truncated: false });
  render(<I18nProvider><Composer workspaceId="large-workspace" onSend={vi.fn()} /></I18nProvider>);
  await userEvent.type(box(), "@large");
  const row = await screen.findByRole("option", { name: /#large/ });
  expect((row as HTMLButtonElement).disabled).toBe(true);
  expect(screen.getByText(/21.*20/)).toBeTruthy();
  expect(box().value).toBe("@large");
});

it("refuses a tag whose fetched entries outgrow the remaining slots", async () => {
  vi.mocked(hub.searchMentionContext).mockResolvedValue({ status: "ok", entries: [], tags: [{ tag: "growing", active: 1, inactive: 0 }], attachments: [], threads: [], truncated: false });
  vi.mocked(hub.tagEntries).mockResolvedValue({ entries: Array.from({ length: 21 }, (_, i) => ({ id: `R-${i + 1}`, kind: "requirement", title: "Growing", status: "active" })) });
  render(<I18nProvider><Composer workspaceId="growing-workspace" onSend={vi.fn()} /></I18nProvider>);
  await userEvent.type(box(), "@growing");
  await userEvent.click(await screen.findByRole("option", { name: /#growing/ }));
  expect(box().value).toBe("@growing");
  expect(screen.queryAllByTestId("mention-chip")).toHaveLength(0);
  expect(screen.getByText(/21.*20/)).toBeTruthy();
});

it("does not overwrite typing with a late tag expansion", async () => {
  vi.mocked(hub.searchMentionContext).mockResolvedValue({ status: "ok", entries: [], tags: [{ tag: "late", active: 1, inactive: 0 }], attachments: [], threads: [], truncated: false });
  let finish!: (value: Awaited<ReturnType<typeof hub.tagEntries>>) => void;
  vi.mocked(hub.tagEntries).mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
  render(<I18nProvider><Composer workspaceId="late-workspace" onSend={vi.fn()} /></I18nProvider>);
  await userEvent.type(box(), "@late");
  await userEvent.click(await screen.findByRole("option", { name: /#late/ }));
  await userEvent.type(box(), " more");
  await act(async () => finish({ entries: [{ id: "R-1", kind: "requirement", title: "Late", status: "active" }] }));
  expect(box().value).toBe("@late more");
  expect(screen.queryAllByTestId("mention-chip")).toHaveLength(0);
});

describe("Composer readiness hint (#302 task 11)", () => {
  // The hint reads the shell's readiness through context; the bindings come from `useAccounts()`.
  const accountRow = (id: string, name: string) => ({
    id, name, enabled: true, adapter: "codex-direct", authMode: "siwc", capabilities: {}, costTier: "standard", order: 0, credential: "missing", implicit: false,
  });
  const A = accountRow("acct_aaaaaaaaaa", "A");
  const B = accountRow("acct_bbbbbbbbbb", "B");
  const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
  type List = { bindings?: Record<string, string>; autoRouting?: boolean };
  const accounts = (list: List | "unsupported") => {
    vi.stubGlobal("fetch", vi.fn<typeof fetch>((input) => {
      const path = typeof input === "string" ? input : input instanceof URL ? input.pathname : input.url;
      if (path !== "/_nema/accounts") return Promise.resolve(json({}));
      if (list === "unsupported") return Promise.resolve(json({ error: "not_found" }, 404));
      return Promise.resolve(json({ accounts: [A, B], defaultAccountId: A.id, bindings: list.bindings ?? {}, autoRouting: list.autoRouting ?? false }));
    }));
  };
  const DEFAULT_HINT = "The default account is not set up on the machine running the daemon yet. Agent tasks run with it will fail; the discussion itself is still saved.";
  const hint = () => screen.queryByText(DEFAULT_HINT);
  const conditional = () => screen.queryByText(/^If this message runs on the default account/);
  type Hint = { overall: "ready" | "needs_setup" | "unknown"; firstReadyDone: boolean | null };
  const mountWith = (readiness: Hint | null, props: { threadId?: string } = {}) => {
    const onSend = vi.fn().mockResolvedValue(undefined);
    const tree = <Composer workspaceId="ws_1" onSend={onSend} {...props} />;
    render(<I18nProvider>{readiness ? <AgentReadinessHintContext.Provider value={readiness}>{tree}</AgentReadinessHintContext.Provider> : tree}</I18nProvider>);
    return onSend;
  };
  const NEEDS: Hint = { overall: "needs_setup", firstReadyDone: false };
  const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 0)); });
  const sendButton = () => screen.getByRole("button", { name: /Send/ }) as HTMLButtonElement;

  beforeEach(() => {
    localStorage.setItem("nema.locale", "en");
    vi.mocked(hub.attachmentCapabilities).mockResolvedValue(allNative);
  });
  afterEach(() => vi.unstubAllGlobals());

  it("shows on the default branch, and sending still works", async () => {
    accounts({});
    const onSend = mountWith(NEEDS);
    await vi.waitFor(() => expect(hint()).toBeTruthy());
    await userEvent.type(box(), "hello");
    expect(sendButton().disabled).toBe(false);
    await userEvent.click(sendButton());
    expect(onSend).toHaveBeenCalledWith("hello", [], []);
  });

  it("does not show before the account list has arrived", async () => {
    let answer!: (r: Response) => void;
    vi.stubGlobal("fetch", vi.fn<typeof fetch>(() => new Promise<Response>((r) => { answer = r; })));
    mountWith(NEEDS);
    await settle();
    expect(hint()).toBeNull();
    await act(async () => answer(json({ accounts: [A, B], defaultAccountId: A.id, bindings: { "ws:ws_1": B.id } })));
    await settle();
    expect(hint()).toBeNull();
  });

  it("does not show for a named or an automatic choice on this message", async () => {
    accounts({ autoRouting: true });
    mountWith(NEEDS);
    await vi.waitFor(() => expect(hint()).toBeTruthy());
    const picker = screen.getByLabelText("Account for this message");
    await userEvent.selectOptions(picker, B.id);
    expect(hint()).toBeNull();
    await userEvent.selectOptions(picker, "auto");
    expect(hint()).toBeNull();
    await userEvent.selectOptions(picker, "");
    expect(hint()).toBeTruthy();
  });

  it.each([
    ["a workspace binding to a named account", { "ws:ws_1": "acct_bbbbbbbbbb" }, false, undefined],
    ["a workspace auto binding with the switch off", { "ws:ws_1": "auto" }, false, undefined],
    ["a workspace auto binding with the switch on", { "ws:ws_1": "auto" }, true, undefined],
    ["a thread binding to a named account", { "thread:t_1": "acct_bbbbbbbbbb" }, false, "t_1"],
    ["a thread auto binding with the switch off", { "thread:t_1": "auto" }, false, "t_1"],
  ])("does not show for %s", async (_name, bindings, autoRouting, threadId) => {
    accounts({ bindings, autoRouting });
    mountWith(NEEDS, threadId ? { threadId } : {});
    await settle();
    await settle();
    expect(hint()).toBeNull();
    expect(conditional()).toBeNull();
    expect(sendButton().disabled).toBe(false);
  });

  it("a binding on another thread or workspace does not hide it", async () => {
    accounts({ bindings: { "thread:t_other": B.id, "ws:ws_other": B.id } });
    mountWith(NEEDS, { threadId: "t_1" });
    await vi.waitFor(() => expect(hint()).toBeTruthy());
  });

  it("shows the conditional copy when the daemon has no accounts route", async () => {
    accounts("unsupported");
    const onSend = mountWith(NEEDS);
    await vi.waitFor(() => expect(conditional()).toBeTruthy());
    expect(hint()).toBeNull();
    await userEvent.type(box(), "x{Shift>}{Enter}{/Shift}");
    expect(onSend).toHaveBeenCalledWith("x", [], []);
  });

  it.each([
    ["ready", { overall: "ready", firstReadyDone: false }],
    ["unknown", { overall: "unknown", firstReadyDone: false }],
    ["the first-run mark", { overall: "needs_setup", firstReadyDone: true }],
    ["a user not yet known", { overall: "needs_setup", firstReadyDone: null }],
    ["no readiness at all", null],
  ] as const)("does not show for %s", async (_name, readiness) => {
    accounts({});
    mountWith(readiness);
    await settle();
    await settle();
    expect(hint()).toBeNull();
    expect(conditional()).toBeNull();
    expect(sendButton().disabled).toBe(false);
  });
});
