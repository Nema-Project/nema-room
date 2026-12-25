import { describe, expect, test } from "vitest";
import { expandTag, groupCandidates, mentionToken, syncMentions, type MentionContextResponse } from "@/lib/mentions";

const context = (over: Partial<MentionContextResponse> = {}): MentionContextResponse => ({
  status: "ok",
  entries: [
    { id: "D-12", kind: "decision", title: "发布流程", status: "active" },
    { id: "R-3", kind: "requirement", title: "支持导出", status: "active" },
  ],
  attachments: [{ id: "att_1", name: "发布会截图.png", kind: "image", size: 100, messageId: "m_1", createdAt: "2026-10-30T00:00:00.000Z" }],
  threads: [{ id: "m_2", title: "发布流程讨论", lastReplyAt: null }],
  truncated: false,
  ...over,
});

describe("mentionToken", () => {
  test("opens at the start of a line, after a space, and after an opening bracket or comma", () => {
    for (const text of ["@d", "看 @d", "（@d", "，@d", "「@d", "『@d", "。@d", "、@d", "：@d"]) {
      expect(mentionToken(text, text.length), text).toEqual({ query: "d", start: text.length - 2, end: text.length });
    }
  });

  test("does not open inside a word, an email, across a space, or in a code block", () => {
    expect(mentionToken("a@b", 3)).toBeNull();
    expect(mentionToken("看 @d 再说", 8)).toBeNull();
    expect(mentionToken("```\n@d\n```", 6)).toBeNull();
    expect(mentionToken("@", 1)).toMatchObject({ query: "" });
    // A caret placed before the @ is outside the token.
    expect(mentionToken("看 @d", 1)).toBeNull();
  });

  test("stops at 100 characters after the @", () => {
    const ok = `@${"x".repeat(99)}`;
    expect(mentionToken(ok, ok.length)).not.toBeNull();
    const long = `@${"x".repeat(100)}`;
    expect(mentionToken(long, long.length)).toBeNull();
  });

  test("a line break before the caret ends the token", () => {
    expect(mentionToken("看 @d\n第二行", 7)).toBeNull();
  });

  test("the token covers the whole run, even past the caret", () => {
    // Caret between "d" and "1": choosing a row must replace "d12", not leave "12" behind.
    expect(mentionToken("@d12", 2)).toEqual({ query: "d12", start: 0, end: 4 });
    expect(mentionToken("看 @d12 再说", 4)).toEqual({ query: "d12", start: 2, end: 6 });
  });
});

describe("groupCandidates", () => {
  test("groups are entries, tags, attachments, threads, at most 8 each", () => {
    const many = context({
      entries: Array.from({ length: 12 }, (_, i) => ({ id: `D-${i + 1}`, kind: "decision", title: `条目 ${i + 1}`, status: "active" })),
      attachments: Array.from({ length: 12 }, (_, i) => ({ id: `att_${i}`, name: `文件 ${i}.png`, kind: "image", size: 1, messageId: "m", createdAt: "" })),
      threads: Array.from({ length: 12 }, (_, i) => ({ id: `m_${i}`, title: `话题 ${i}`, lastReplyAt: null })),
    });
    const groups = groupCandidates("", many);
    expect(groups.map((g) => g.kind)).toEqual(["entry", "tag", "attachment", "thread", "member"]);
    for (const g of groups) expect(g.items.length).toBeLessThanOrEqual(8);
  });

  test("members come after threads, name a null-name local user with the localized me, and insert @name (#163)", () => {
    const groups = groupCandidates("", context({
      members: [
        { id: "usr_local", displayName: null, role: "owner" },
        { id: "usr_zhang", displayName: "张三", role: "member" },
      ],
    }), { me: "我", thread: "话题" });
    expect(groups.at(-1)!.kind).toBe("member");
    expect(groups.at(-1)!.items.map((i) => ({ type: i.type, id: i.id, label: i.label, text: i.text }))).toEqual([
      { type: "member", id: "usr_local", label: "我", text: "@我" },
      { type: "member", id: "usr_zhang", label: "张三", text: "@张三" },
    ]);
  });

  test("an older hub without members, or a single-member workspace, offers no member rows", () => {
    const old = context();
    delete (old as { members?: unknown }).members;
    expect(groupCandidates("", old).find((g) => g.kind === "member")!.items).toEqual([]);
    expect(groupCandidates("", context({ members: [] })).find((g) => g.kind === "member")!.items).toEqual([]);
  });

  test("keeps the hub order, including a row the old score would reject", () => {
    // Query İ, title i: SQL lower matches and JavaScript fuzzyScore does not. The menu must not drop it.
    const groups = groupCandidates("İ", context({
      entries: [
        { id: "D-1", kind: "decision", title: "i", status: "active" },
        { id: "D-2", kind: "decision", title: "İstanbul", status: "active" },
      ],
    }));
    expect(groups[0]!.items.map((i) => i.id)).toEqual(["D-1", "D-2"]);
  });

  test("does not filter or reorder rows the hub already chose", () => {
    const groups = groupCandidates("zzz", context());
    expect(groups.find((g) => g.kind === "entry")!.items.map((i) => i.id)).toEqual(["D-12", "R-3"]);
    expect(groups.find((g) => g.kind === "attachment")!.items.map((i) => i.id)).toEqual(["att_1"]);
    expect(groups.find((g) => g.kind === "thread")!.items.map((i) => i.id)).toEqual(["m_2"]);
  });

  test("gives each row the text it will write into the body", () => {
    const groups = groupCandidates("", context());
    expect(groups.find((g) => g.kind === "entry")!.items[0]).toMatchObject({ text: "[D-12]" });
    expect(groups.find((g) => g.kind === "attachment")!.items[0]).toMatchObject({ text: "`附件：发布会截图.png`" });
    expect(groups.find((g) => g.kind === "thread")!.items[0]).toMatchObject({ text: "[话题：发布流程讨论]" });
    // The hint follows the interface; the stored text does not.
    expect(groupCandidates("", context(), { me: "自分", thread: "スレッド" }).find((g) => g.kind === "thread")!.items[0])
      .toMatchObject({ hint: "スレッド", text: "[话题：发布流程讨论]" });
  });

  test("an empty query keeps the hub order and does not sort threads by last reply", () => {
    const groups = groupCandidates("", context({
      entries: [
        { id: "D-1", kind: "decision", title: "旧", status: "active" },
        { id: "D-2", kind: "decision", title: "新", status: "active" },
      ],
      threads: [
        { id: "m_1", title: "久未回复", lastReplyAt: "2026-10-01T00:00:00.000Z" },
        { id: "m_2", title: "刚回复", lastReplyAt: "2026-10-30T00:00:00.000Z" },
      ],
    }));
    expect(groups.find((g) => g.kind === "thread")!.items.map((i) => i.id)).toEqual(["m_1", "m_2"]);
    expect(groups.find((g) => g.kind === "entry")!.items.map((i) => i.id)).toEqual(["D-1", "D-2"]);
  });
});

describe("syncMentions", () => {
  const entry = { type: "entry", id: "D-12", text: "[D-12]" } as const;
  const att = { type: "attachment", id: "att_1", text: "`附件：发布会截图.png`" } as const;

  test("drops a mention whose text left the body", () => {
    expect(syncMentions("没有引用了", [entry])).toEqual([]);
  });

  test("two identical texts lose one mention when one occurrence goes", () => {
    expect(syncMentions("按 [D-12] 和 [D-12]", [entry, { ...entry }])).toHaveLength(2);
    expect(syncMentions("按 [D-12] 来", [entry, { ...entry }])).toHaveLength(1);
  });

  test("keeps a mention whose stored text survives even if the file was renamed", () => {
    expect(syncMentions("看 `附件：旧名字.png`", [{ ...att, text: "`附件：旧名字.png`" }])).toHaveLength(1);
  });
});


test("tag expansion is atomic and contains only entry mentions", () => {
  const entries = context().entries;
  expect(expandTag("支付", entries, 1)).toEqual({ error: "tooMany", count: 2 });
  expect(expandTag("支付", entries, 2)).toEqual({ text: "#支付：[D-12] [R-3]", mentions: [{ type: "entry", id: "D-12", text: "[D-12]" }, { type: "entry", id: "R-3", text: "[R-3]" }] });
  expect(groupCandidates("", context({ tags: [{ tag: "支付", active: 2, inactive: 1 }] })).map(g => g.kind)).toEqual(["entry", "tag", "attachment", "thread", "member"]);
});
