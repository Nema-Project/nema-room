import { render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { SharePage } from "@/components/SharePage";
import { ShareView } from "@/components/ShareView";
import { I18nProvider, LOCALE_STORAGE_KEY, LOCALES } from "@/lib/i18n";

vi.mock("next/head", () => ({ default: ({ children }: { children: React.ReactNode }) => children }));
vi.mock("@/app/icon.png", () => ({ default: { src: "/_next/static/media/icon.abc.png" } }));

const token = "b".repeat(43);

afterEach(() => localStorage.clear());

describe("ShareView", () => {
  it("renders one entry as a read-only link", () => {
    render(
      <I18nProvider>
        <ShareView
          token={token}
          workspaceName="Alpha"
          entries={[{ id: "D-1", title: "Ship it" }]}
          entry={{ id: "D-1", title: "Ship it", body: "See [D-1].", quotes: [{ text: "public quote" }] }}
        />
      </I18nProvider>,
    );
    expect(screen.queryByRole("textbox")).toBeNull();
    expect(screen.queryByRole("button", { name: /send|confirm|edit|发送|确认|编辑/i })).toBeNull();
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("Ship it");
    expect(screen.getByText("public quote")).toBeTruthy();
  });

  it("shows the entry without the list, and names the workspace (#537)", () => {
    const { container } = render(<I18nProvider><ShareView token={token} workspaceName="Alpha" entries={[{ id: "D-1", title: "Ship it" }, { id: "D-2", title: "Other" }]} entry={{ id: "D-1", title: "Ship it", tags: ["db"], body: "Body", quotes: [] }} /></I18nProvider>);
    expect(screen.queryByText("Other")).toBeNull();
    expect(screen.getByText("Alpha")).toBeTruthy();
    expect(screen.getByRole("link", { name: "#db" }).getAttribute("href")).toBe(`/s/${token}?tag=db`);
    expect(screen.getByRole("link", { name: "Back to the list" }).getAttribute("href")).toBe(`/s/${token}`);
    expect(container.querySelector("article")?.compareDocumentPosition(screen.getByText("Back to the list"))).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
  });

  it("keeps the tag filter into an entry and back to the list (#537)", () => {
    const item = { id: "D-1", title: "Tagged", tags: ["支付"] };
    const query = "?tag=%E6%94%AF%E4%BB%98";
    const { unmount } = render(<I18nProvider><ShareView token={token} workspaceName="Alpha" entries={[item]} selectedTag="支付" /></I18nProvider>);
    expect(screen.getByRole("link", { name: "Tagged" }).getAttribute("href")).toBe(`/s/${token}/e/D-1${query}`);
    expect(screen.getByRole("link", { name: "Clear tag filter" }).getAttribute("href")).toBe(`/s/${token}`);
    unmount();
    render(<I18nProvider><ShareView token={token} workspaceName="Alpha" entries={[item]} entry={{ ...item, body: "", quotes: [] }} selectedTag="支付" /></I18nProvider>);
    expect(screen.getByRole("link", { name: "Back to the list" }).getAttribute("href")).toBe(`/s/${token}${query}`);
  });

  it("does not blame a tag when the list is empty without a filter (#537)", () => {
    const { rerender } = render(<I18nProvider><ShareView token={token} workspaceName="Alpha" entries={[]} /></I18nProvider>);
    expect(screen.getByText("Nothing recorded yet.")).toBeTruthy();
    rerender(<I18nProvider><ShareView token={token} workspaceName="Alpha" entries={[]} selectedTag="gone" /></I18nProvider>);
    expect(screen.getByText("No entries match this tag.")).toBeTruthy();
  });
  it("distinguishes user acceptance from checked commits and shows inferences", () => {
    const selected = { id: "W-1", title: "Work", body: "Body", status: "active", basis: "inferred", confirmedAt: "2026-11-10T20:34:41.000Z", implementationStatus: "verified", implementationAccepted: false, implementationInferred: true, quotes: [], workpackage: { blockedOn: null, taskCount: 1, tasks: [{ n: 1, title: "Do work", status: "verified", inferred: true }] } };
    render(<I18nProvider><ShareView token={token} workspaceName="Alpha" entries={[]} entry={selected} /></I18nProvider>);
    expect(screen.getByText("Active")).toBeTruthy();
    expect(screen.getAllByText("Inferred").length).toBeGreaterThanOrEqual(2);
    expect(screen.getAllByText("Commits checked only").length).toBeGreaterThanOrEqual(1);
    expect(screen.queryByText("Accepted by user")).toBeNull();
    expect(screen.getByText(/^Tue, November 10 08:34\sPM UTC$/).getAttribute("datetime")).toBe("2026-11-10T20:34:41.000Z");
    expect(screen.getByText(/Do work/)).toBeTruthy();
  });

  it("says when nobody confirmed an entry, but not for a work package or a hub that sends no date (#408)", () => {
    const workpackage = { blockedOn: null, taskCount: 0 };
    render(<I18nProvider><ShareView token={token} workspaceName="Alpha" entries={[{ id: "D-1", title: "New", confirmedAt: null }, { id: "W-1", title: "Work", confirmedAt: null, workpackage }, { id: "D-2", title: "Old hub" }]} /></I18nProvider>);
    expect(screen.getAllByText("Not confirmed yet")).toHaveLength(1);
    expect(screen.getByText("Not confirmed yet").closest("li")?.textContent).toContain("New");
  });

  it("only labels implementation accepted when explicitly confirmed", () => {
    render(<I18nProvider><ShareView token={token} workspaceName="Alpha" entries={[{ id: "R-1", title: "Accepted", implementationStatus: "verified", implementationAccepted: true }]} /></I18nProvider>);
    expect(screen.getByText("Accepted by user")).toBeTruthy();
  });

  it("retains a changed check status alongside user acceptance", () => {
    render(<I18nProvider><ShareView token={token} workspaceName="Alpha" entries={[{ id: "R-1", title: "Review", implementationStatus: "mismatch", implementationAccepted: true }]} /></I18nProvider>);
    expect(screen.getByText("Mismatch")).toBeTruthy();
    expect(screen.getByText(/Accepted by user/)).toBeTruthy();
  });

  it("translates work-package statuses with the existing work-package keys", () => {
    render(<I18nProvider><ShareView token={token} workspaceName="Alpha" entries={[{ id: "W-1", title: "Work", status: "draft", basis: null }]} /></I18nProvider>);
    expect(screen.getByText("Draft")).toBeTruthy();
  });

});


it("renders tag chips as plain navigation links", () => {
  render(<I18nProvider><ShareView token={token} workspaceName="Alpha" entries={[{ id: "D-1", title: "Tagged", tags: ["支付"] }]} /></I18nProvider>);
  expect(screen.getByRole("link", { name: "#支付" }).getAttribute("href")).toBe(`/s/${token}?tag=%E6%94%AF%E4%BB%98`);
});

it.each(LOCALES)("says in %s that a closed link does not work and whom to ask", (locale) => {
  localStorage.setItem(LOCALE_STORAGE_KEY, locale);
  const { container } = render(<I18nProvider><SharePage token="" workspaceName="" entries={[]} unavailable /></I18nProvider>);
  expect(container.textContent).toBe({
    en: "This link does not work. Ask the person who sent it to you for a new one.",
    zh: "这个链接打不开。请让发给你的人再发一个新链接。",
    ja: "このリンクは使えません。送ってくれた人に、新しいリンクを頼んでください。",
  }[locale]);
});

it("names an icon among the build assets, which readers may fetch without a session (#519)", () => {
  render(<I18nProvider><SharePage token={token} workspaceName="Alpha" entries={[]} /></I18nProvider>);
  expect(document.querySelector('link[rel="icon"]')?.getAttribute("href")).toBe("/_next/static/media/icon.abc.png");
});
