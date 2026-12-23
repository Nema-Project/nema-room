import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { Composer } from "@/components/Composer";
import { DRAFT_MAX_AGE_MS, clearDrafts, draftKey } from "@/lib/drafts";
import * as hub from "@/lib/hub";
import { I18nProvider } from "@/lib/i18n";

vi.mock("@/lib/hub", () => ({ hubUrl: () => "http://hub.test", getMe: vi.fn(), attachmentCapabilities: vi.fn(async () => null) }));
const box = () => screen.getByRole("textbox") as HTMLTextAreaElement;
const type = (value: string) => fireEvent.change(box(), { target: { value } });
const send = () => act(async () => { fireEvent.click(screen.getByRole("button", { name: /^Send/ })); });
/** Opens a conversation as after a reload, and returns its text once the draft was looked up. */
async function open(threadId?: string, { ws = "w1", user = "u1", onSend = vi.fn(async () => {}), quote = null as { role: "user"; content: string } | null } = {}) {
  document.body.innerHTML = "";
  vi.mocked(hub.getMe).mockResolvedValue({ userId: user, displayName: null });
  const view = render(<I18nProvider><Composer workspaceId={ws} threadId={threadId} onSend={onSend} quote={quote} /></I18nProvider>);
  await act(async () => {});
  return { ...view, text: box().value };
}
afterEach(() => { vi.restoreAllMocks(); localStorage.clear(); });

it("brings text back only in its own conversation, for its own user", async () => {
  await open("t1"); type("half a thought");
  for (const [thread, opts] of [[undefined, {}], ["t2", {}], ["t1", { ws: "w2" }]] as const) expect((await open(thread, opts)).text).toBe("");
  expect((await open("t1")).text).toBe("half a thought");
  expect((await open("t1", { user: "u2" })).text).toBe("");
  expect(localStorage.length).toBe(0); // the other person's drafts are removed, not just hidden
});
it("forgets a sent draft, keeps one whose send failed, and never sends by itself", async () => {
  const onSend = vi.fn(async () => {}).mockRejectedValueOnce(new Error("offline"));
  await open(undefined, { onSend }); type("ship it"); await send();
  expect((await open(undefined, { onSend })).text).toBe("ship it");
  expect(onSend).toHaveBeenCalledTimes(1);
  await send();
  expect((await open()).text).toBe("");
});
it("names what could not be kept", async () => {
  await open("t1", { quote: { role: "user", content: "the old plan" } }); type("about this");
  expect((await open("t1")).getByRole("status").textContent).toContain("“the old plan”");
});
it("does not remove another window's newer draft, and drops old ones", async () => {
  const other = (at = Date.now()) => localStorage.setItem(draftKey("u1", "w1"), JSON.stringify({ text: "theirs", chips: [], lost: [], at }));
  await open(); type("mine"); other(); type("");
  expect((await open()).text).toBe("theirs");
  other(Date.now() - DRAFT_MAX_AGE_MS);
  expect((await open()).text).toBe("");
});
it("works without storage, and does not write a cleared workspace back", async () => {
  const set = vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => { throw new Error("full"); });
  const onSend = vi.fn(async () => {});
  await open("t1", { onSend }); type("still works"); await send();
  expect(onSend).toHaveBeenCalledTimes(1);
  set.mockRestore();
  const view = await open("t1", { ws: "gone" }); type("draft"); clearDrafts("gone"); type("draft 2"); view.unmount();
  expect(localStorage.length).toBe(0);
});
