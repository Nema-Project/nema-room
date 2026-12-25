import { render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { SharePage } from "@/components/SharePage";
import { ShareView } from "@/components/ShareView";
import { I18nProvider, LOCALE_STORAGE_KEY, LOCALES } from "@/lib/i18n";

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
    expect(screen.getByRole("link", { name: "Ship it" }).getAttribute("href")).toBe(`/s/${token}/e/D-1`);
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
  expect(screen.getByRole("link", { name: "#支付" }).getAttribute("href")).toBe("?tag=%E6%94%AF%E4%BB%98");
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
