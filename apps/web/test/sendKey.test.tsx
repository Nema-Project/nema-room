import { act, fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, expect, it, vi } from "vitest";
import { Composer } from "@/components/Composer";
import { I18nProvider } from "@/lib/i18n";
import { setSendKey } from "@/lib/sendKey";
import * as hub from "@/lib/hub";

vi.mock("@/lib/hub", () => ({ attachmentCapabilities: vi.fn(async () => null), listSkills: vi.fn(async () => null), searchMentionContext: vi.fn() }));

const box = () => screen.getByRole("textbox") as HTMLTextAreaElement;
const sendText = () => screen.getByRole("button", { name: /Send|发送|送信/ }).textContent;
function mount(stored?: string, workspaceId?: string) {
  if (stored) localStorage.setItem("nema.sendKey", stored);
  const onSend = vi.fn().mockResolvedValue(undefined);
  render(<I18nProvider><Composer workspaceId={workspaceId} onSend={onSend} /></I18nProvider>);
  return onSend;
}
beforeEach(() => localStorage.clear());

it("Enter sends, Shift+Enter adds a line, and an empty composer sends nothing", async () => {
  const onSend = mount("enter");
  await userEvent.type(box(), "- a{Shift>}{Enter}{/Shift}- b");
  expect(box().value).toBe("- a\n- b");
  await userEvent.keyboard("{Enter}");
  await vi.waitFor(() => expect(box().value).toBe(""));
  await userEvent.keyboard("{Enter}");
  expect(box().value).toBe("");
  expect(onSend).toHaveBeenCalledExactlyOnceWith("- a\n- b", [], []);
});
it.each([["enter", false], ["shift-enter", true]])("%s: confirming an IME composition or holding the key never sends", async (key, shiftKey) => {
  const onSend = mount(key);
  await userEvent.type(box(), "你好");
  fireEvent.compositionStart(box());
  fireEvent.keyDown(box(), { key: "Enter", shiftKey, isComposing: true });
  fireEvent.compositionEnd(box());
  fireEvent.keyDown(box(), { key: "Enter", shiftKey, keyCode: 229 }); // Safari: after compositionend
  fireEvent.keyDown(box(), { key: "Enter", shiftKey, repeat: true });
  expect(onSend).not.toHaveBeenCalled();
  fireEvent.keyDown(box(), { key: "Enter", shiftKey });
  expect(onSend).toHaveBeenCalledTimes(1);
});
it("Enter picks from the / menu, and holding it does not go on to send", async () => {
  const onSend = mount("enter");
  await userEvent.type(box(), "/diagram:s{Enter}");
  expect(box().value).toBe("Draw a sequence code diagram.");
  fireEvent.keyDown(box(), { key: "Enter", repeat: true });
  expect(onSend).not.toHaveBeenCalled();
});
it("Enter waits for the @ menu, then picks from it", async () => {
  let answer!: (v: never) => void;
  vi.mocked(hub.searchMentionContext).mockImplementation(() => new Promise((r) => (answer = r)));
  const onSend = mount("enter", "w1");
  await userEvent.type(box(), "@csv{Enter}");
  expect(box().value).toBe("@csv");
  await vi.waitFor(() => expect(hub.searchMentionContext).toHaveBeenCalled());
  await act(async () => answer({ status: "ok", entries: [], tags: [], attachments: [], threads: [{ id: "t1", title: "csv columns" }], members: [], truncated: false } as never));
  await userEvent.keyboard("{Enter}");
  expect(box().value).toContain("csv columns");
  expect(onSend).not.toHaveBeenCalled();
});
it.each([
  ["en", "Shift+Enter for newline · Enter to send", "Send ↵", "Enter for newline · Shift+Enter to send", "Send ⇧↵"],
  ["zh", "Shift+Enter 换行 · Enter 发送", "发送 ↵", "Enter 换行 · Shift+Enter 发送", "发送 ⇧↵"],
  ["ja", "Shift+Enter で改行 · Enter で送信", "送信 ↵", "Enter で改行 · Shift+Enter で送信", "送信 ⇧↵"],
])("%s: an open composer follows a change here and in another window", async (locale, hint, send, defaultHint, defaultSend) => {
  localStorage.setItem("nema.locale", locale);
  const onSend = mount("not-a-key"); // an invalid stored value means the default
  await userEvent.type(box(), "draft{Enter}");
  expect(screen.getByText(defaultHint)).toBeTruthy();
  expect(sendText()).toBe(defaultSend);
  act(() => setSendKey("enter"));
  expect(screen.getByText(hint)).toBeTruthy();
  expect(sendText()).toBe(send);
  localStorage.setItem("nema.sendKey", "shift-enter"); // what another window does, then the event it causes
  act(() => { window.dispatchEvent(new StorageEvent("storage", { key: "nema.sendKey" })); });
  expect(sendText()).toBe(defaultSend);
  expect(box().value).toBe("draft\n");
  expect(onSend).not.toHaveBeenCalled();
});
it("still applies a choice that cannot be stored", () => {
  mount();
  const blocked = vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => { throw new Error("quota"); });
  act(() => setSendKey("enter"));
  blocked.mockRestore();
  expect(sendText()).toBe("Send ↵");
  act(() => setSendKey("shift-enter"));
  expect(sendText()).toBe("Send ⇧↵");
});
