"use client";

import { Fragment, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type ClipboardEvent, type DragEvent, type KeyboardEvent } from "react";
import { MENTION_LIMITS, messageHasBody, type MessageMention } from "@nema/shared";
import { AccountPicker } from "@/components/AccountPicker";
import { AttachmentTray } from "@/components/AttachmentTray";
import { messageRoleLabel } from "@/components/MessageItem";
import { useAttachmentTray } from "@/lib/attachments";
import { applyFormat, type FormatKind } from "@/lib/markdownFormat";
import { applySlash, matchingItems, slashToken, type SkillRow, type SlashItem } from "@/lib/slash";
import { MentionMenu, MentionTray, type MentionChip } from "@/components/MentionMenu";
import { expandTag, groupCandidates, mentionToken, syncMentions, type MentionCandidate, type MentionContextResponse } from "@/lib/mentions";
import { searchMentionContext, tagEntries } from "@/lib/hub";
import { useAccounts, type AccountsState } from "@/lib/useAccounts";
import { boundAccount } from "@/lib/accounts";
import { AgentReadinessHintContext, type AgentReadinessHint } from "@/lib/agentReadinessHint";
import { useSkillRows } from "@/lib/skillMenu";
import { skillLimitLines } from "@/lib/skillLimits";
import { useSendKey } from "@/lib/sendKey";
import { useDraft } from "@/lib/drafts";
import { useT } from "@/lib/i18n";
import type { Message } from "@/lib/types";
import { hubErrorText } from "@/lib/errorText";
import { quoteText } from "@/lib/noticeText";

/** How long typing in an `@` token waits before asking the hub, and how long an answer is reused. */
const MENTION_DEBOUNCE_MS = 150;
const MENTION_CACHE_MS = 30_000;
/** Matches the hub's own limit on a mention query. */
const EMPTY_CONTEXT: MentionContextResponse = { status: "ok", entries: [], tags: [], attachments: [], threads: [], members: [], truncated: false, attachmentBudgetExhausted: false };

/**
 * The in-place readiness hint (#302 task 11; spec D-2 supplement): which copy to show, or none. It shows only when
 * the overall state is `needs_setup`, the person has no first-run mark, and this message takes the default branch:
 * no account or "automatic" chosen on the message, and no binding on its thread or workspace (any stored value,
 * `auto` included, routes it elsewhere even while automatic routing is off). Without an accounts route the bindings
 * are unknowable, so a conditional sentence is used. It never blocks sending.
 */
function readinessHintKey(
  hint: AgentReadinessHint | null,
  accounts: Pick<AccountsState, "loaded" | "supported" | "bindings">,
  route: { accountId: string | null; threadId?: string; workspaceId?: string },
): string | null {
  if (!hint || hint.overall !== "needs_setup" || hint.firstReadyDone !== false) return null;
  if (route.accountId !== null || !accounts.loaded) return null;
  if (!accounts.supported) return "agentReadiness.composer.conditional";
  const bound = (route.threadId !== undefined && boundAccount(accounts.bindings, `thread:${route.threadId}`) !== null)
    || (route.workspaceId !== undefined && boundAccount(accounts.bindings, `ws:${route.workspaceId}`) !== null);
  return bound ? null : "agentReadiness.composer.default";
}

function availableItems(value: string, token: { query: string; start: number }, skills: readonly SkillRow[], threadMode: boolean): SlashItem[] {
  // Skills only when the `/` starts the whole message; other lines keep just the built-in commands.
  return matchingItems(token.query, { atMessageStart: value.slice(0, token.start).trim() === "", skills, threadMode });
}

export function Composer({
  workspaceId,
  onSend,
  quote,
  onClearQuote,
  onThread,
  threadMode = false,
  threadId,
  disabled = false,
  fill,
}: {
  /** Enables attachments: uploads are staged in this workspace. */
  workspaceId?: string;
  onSend: (content: string, attachmentIds: string[], mentions?: MessageMention[], accountId?: string | null) => Promise<void>;
  quote?: Pick<Message, "role" | "content"> & { meta?: Message["meta"] } | null;
  onClearQuote?: () => void;
  onThread?: (content: string, attachmentIds: string[], mentions?: MessageMention[], accountId?: string | null) => Promise<void>;
  threadMode?: boolean;
  /** The thread this composer posts into, when it posts into one. */
  threadId?: string;
  disabled?: boolean;
  /** Text to put in the input, replacing the draft; a new `n` fills again. Never sends (#401). */
  fill?: { text: string; n: number };
}) {
  const t = useT();
  const enterSends = useSendKey() === "enter";
  const [value, setValue] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const composing = useRef(false);
  const ref = useRef<HTMLTextAreaElement>(null);
  const pendingSel = useRef<[number, number] | null>(null);
  const [cursor, setCursor] = useState(0);
  const [active, setActive] = useState(0);
  const [closedFor, setClosedFor] = useState<string | null>(null);
  const [dragging, setDragging] = useState(false);
  const picker = useRef<HTMLInputElement>(null);
  const tray = useAttachmentTray(workspaceId);
  // The per-message account choice lives only here: it travels with this send and is stored nowhere (spec
  // §1.2). `null` means "not chosen", which the daemon resolves from the thread's and then the workspace's
  // binding, then the global default.
  const accountsState = useAccounts();
  const [accountId, setAccountId] = useState<string | null>(null);
  const hintKey = readinessHintKey(useContext(AgentReadinessHintContext), accountsState, { accountId, threadId, workspaceId });
  const token = slashToken(value, cursor);
  // `@` owns the menu whenever the caret sits in a mention token; the `/` menu keeps its line-start rule and
  // only yields while a mention token is open, so the two can never show at once.
  const at = slashToken(value, cursor) === null ? mentionToken(value, cursor) : null;
  const skills = useSkillRows(workspaceId, token !== null);
  const matches = token ? availableItems(value, token, skills, threadMode) : [];
  const tokenKey = token ? `${token.start}:${token.query}` : "";
  const menuOpen = token !== null && matches.length > 0 && closedFor !== tokenKey;
  const highlighted = matches.length === 0 ? 0 : active % matches.length;

  // --- @ mentions -----------------------------------------------------------------------------------------
  // The chips are the message's mentions. They follow the body: a chip whose text is gone from the body goes too.
  const [chips, setChips] = useState<MentionChip[]>([]);
  const [context, setContext] = useState<MentionContextResponse>(EMPTY_CONTEXT);
  /** Whether the menu's answer is still on its way, failed, or a real (possibly empty) result. */
  const [contextState, setContextState] = useState<"idle" | "loading" | "ok" | "failed">("idle");
  const [mentionActive, setMentionActive] = useState(0);
  const [mentionClosedFor, setMentionClosedFor] = useState<string | null>(null);
  const cache = useRef(new Map<string, { at: number; ctx: MentionContextResponse }>());
  const atKey = at ? `${at.start}:${at.query}` : "";
  const mentionQuery = at?.query ?? null;
  const browseKey = `${workspaceId}\n${mentionQuery}`;
  const [browsePage, setBrowsePage] = useState<{ key: string; cursor: string } | null>(null);
  const browseCursor = browsePage?.key === browseKey ? browsePage.cursor : undefined;
  // Reset during render so returning to a query starts at its first page.
  if (browsePage && browsePage.key !== browseKey) setBrowsePage(null);
  function nextMentionPage() {
    if (!context.nextCursor || contextState !== "ok") return;
    setBrowsePage({ key: browseKey, cursor: context.nextCursor });
    setMentionActive(0);
  }
  const meLabel = t("mention.me");
  const threadLabel = t("mention.thread");
  const groups = useMemo(() => (mentionQuery !== null ? groupCandidates(mentionQuery, context, { me: meLabel, thread: threadLabel }) : []), [mentionQuery, context, meLabel, threadLabel]);
  const mentionRows = useMemo(() => groups.flatMap((g) => g.items), [groups]);
  const mentionOpen = at !== null && workspaceId !== undefined && mentionClosedFor !== atKey;

  useEffect(() => {
    if (mentionQuery === null || workspaceId === undefined) return;
    const query = mentionQuery.trim();
    const cacheKey = `${workspaceId}\n${query}\n${browseCursor ?? ""}`;
    const hit = browseCursor ? undefined : cache.current.get(cacheKey);
    if (hit && Date.now() - hit.at < MENTION_CACHE_MS) {
      setContext(hit.ctx);
      setContextState("ok");
      return;
    }
    // The previous answer belongs to another query. Enter must not pick it while this one is in flight.
    setContext(EMPTY_CONTEXT);
    setContextState("loading");
    const controller = new AbortController();
    let live = true;
    const timer = setTimeout(() => {
      const request = browseCursor
        ? searchMentionContext(workspaceId, query, controller.signal, browseCursor)
        : searchMentionContext(workspaceId, query, controller.signal);
      request
        .then((ctx) => {
          // A later keystroke or another workspace may have moved on; that request owns the menu now.
          if (!live) return;
          if (!browseCursor && ctx.attachmentBudgetExhausted !== true) cache.current.set(cacheKey, { at: Date.now(), ctx });
          setContext(ctx);
          setContextState("ok");
        })
        .catch((error: unknown) => {
          if (!live || (error instanceof DOMException && error.name === "AbortError")) return;
          setContext(EMPTY_CONTEXT);
          setContextState("failed"); // the menu says it could not look; typing and sending still work
        });
    }, MENTION_DEBOUNCE_MS);
    return () => {
      live = false;
      clearTimeout(timer);
      controller.abort();
    };
  }, [mentionQuery, workspaceId, browseCursor]);

  const syncChips = useCallback((content: string) => {
    setChips((cur) => {
      const kept = syncMentions(content, cur.map((c) => c.mention));
      return kept.map((mention) => cur.find((c) => c.mention === mention) ?? cur.find((c) => c.mention.type === mention.type && c.mention.id === mention.id)!);
    });
  }, []);

  const tagRequest = useRef(0);
  const draft = useRef({ workspaceId, value, chips });
  useLayoutEffect(() => { draft.current = { workspaceId, value, chips }; }, [workspaceId, value, chips]);

  // Files and the quote cannot be restored with the text (#444), so the draft keeps their names to say so.
  const quoted = quote ? quoteText(quote.role, quote.meta, quote.content, t) : "";
  const unkept = [...tray.items.map((i) => i.name), ...(quote ? [`“${Array.from(quoted).slice(0, 40).join("")}”`] : [])];
  const saved = useDraft(workspaceId, threadId, { text: value, chips, lost: unkept }, () => composing.current || sending, (d) => {
    const typed = draft.current.value;
    const el = ref.current;
    // Text typed before the draft arrived stays, after it, and so does the caret.
    if (typed !== "" && d.text !== "" && el && document.activeElement === el) pendingSel.current = [el.selectionStart + d.text.length + 1, el.selectionEnd + d.text.length + 1];
    const text = typed === "" || d.text === "" ? d.text + typed : `${d.text}\n${typed}`;
    setValue(text);
    setChips((cur) => [...d.chips, ...cur]);
    syncChips(text);
  });

  async function chooseMention(item: MentionCandidate) {
    const el = ref.current;
    const caret = el?.selectionStart ?? cursor;
    const current = mentionToken(el?.value ?? value, caret);
    if (!current) return;
    const text = el?.value ?? value;
    if (item.type === "tag") {
      if (!workspaceId) return;
      const remaining = MENTION_LIMITS.perMessage - chips.length;
      if ((item.active ?? 0) > remaining) { setError(t("tags.tooMany", { count: item.active!, remaining })); return; }
      const request = ++tagRequest.current;
      try {
        const result = await tagEntries(workspaceId, item.id);
        // A late response must not overwrite typing, a different room, or a later selection.
        if (request !== tagRequest.current || draft.current.workspaceId !== workspaceId || ref.current?.value !== text) return;
        const slots = MENTION_LIMITS.perMessage - draft.current.chips.length;
        const expanded = expandTag(item.id, result.entries, slots);
        if ("error" in expanded) { setError(t("tags.tooMany", { count: expanded.count, remaining: slots })); return; }
        const insert = expanded.text + " ";
        setChips(cur => [...cur, ...expanded.mentions.map(mention => ({ mention, label: mention.text }))]);
        place(text.slice(0, current.start) + insert + text.slice(current.end), current.start + insert.length);
        setMentionActive(0);
      } catch (error) { setError(hubErrorText(error, t)); }
      return;
    }
    // A message carries at most MENTION_LIMITS.perMessage mentions; refuse the extra one instead of failing the send.
    if (chips.length >= MENTION_LIMITS.perMessage) {
      setError(t("mention.tooMany", { max: MENTION_LIMITS.perMessage }));
      return;
    }
    const insert = `${item.text} `;
    const next = { text: text.slice(0, current.start) + insert + text.slice(current.end), cursor: current.start + insert.length };
    setChips((cur) => [...cur, { mention: { type: item.type, id: item.id, text: item.text } as MessageMention, label: item.type === "entry" ? `[${item.id}]` : item.label }]);
    place(next.text, next.cursor);
    setMentionActive(0);
  }

  function removeMention(index: number) {
    const el = ref.current;
    const text = el?.value ?? value;
    const chip = chips[index];
    if (!chip) return;
    // Which occurrence this chip owns: the same text may have been inserted more than once on purpose, so the
    // k-th chip with a given text takes the k-th occurrence in the body, not always the first one.
    const k = chips.slice(0, index).filter((c) => c.mention.text === chip.mention.text).length;
    let at2 = -1;
    for (let seen = 0, i = text.indexOf(chip.mention.text); i !== -1; i = text.indexOf(chip.mention.text, i + chip.mention.text.length)) {
      if (seen++ === k) {
        at2 = i;
        break;
      }
    }
    // The insertion adds one space after the text; taking the chip out takes that space too.
    const end = at2 < 0 ? -1 : at2 + chip.mention.text.length + (text[at2 + chip.mention.text.length] === " " ? 1 : 0);
    const next = at2 < 0 ? text : text.slice(0, at2) + text.slice(end);
    setChips((cur) => cur.filter((_, i) => i !== index));
    place(next, Math.max(0, Math.min((el?.selectionStart ?? cursor), next.length)));
  }

  useLayoutEffect(() => {
    if (pendingSel.current && ref.current) {
      ref.current.focus();
      ref.current.setSelectionRange(...pendingSel.current);
      pendingSel.current = null;
    }
  });
  const highlightedId = matches[highlighted]?.id;
  useLayoutEffect(() => {
    if (!menuOpen || !highlightedId) return;
    document.getElementById(`slash-${highlightedId}`)?.scrollIntoView?.({ block: "nearest" });
  }, [menuOpen, highlightedId]);

  async function send() {
    const sent = value;
    const content = sent.trim();
    const attached = tray.ready;
    const ids = attached.map((a) => a.id);
    const mentions = chips.map((c) => c.mention);
    // Attachments still uploading, failed, or unreadable by the adapter (D-2) hold the message back.
    if (sending || tray.blocker || !messageHasBody(content, ids)) return;
    setSending(true);
    setError(null);
    const chosen = accountId;
    try {
      const threadText = content.match(/^\/thread\s+([\s\S]+)$/);
      // With no choice the callback is invoked exactly as it was before accounts existed: three arguments,
      // no `null`. A wrapper that ignores the new parameter therefore behaves identically, and only a send
      // that actually names an account carries one.
      if (threadText && onThread) {
        if (accountId === null) await onThread(threadText[1]!.trim(), ids, mentions);
        else await onThread(threadText[1]!.trim(), ids, mentions, accountId);
      } else if (accountId === null) {
        await onSend(content, ids, mentions);
      } else {
        await onSend(content, ids, mentions, accountId);
      }
      saved.markSent(sent);
      tray.clear(attached.map((a) => a.key));
      // Only the chips this send carried go; one added while it was in flight belongs to the text kept below.
      const sentChips = new Set(chips);
      setChips((cur) => cur.filter((c) => !sentChips.has(c)));
      // Text typed while the send was in flight stays: drop only what was sent.
      if (content !== "") setValue((cur) => (cur === sent ? "" : cur.startsWith(sent) ? cur.slice(sent.length).trimStart() : cur));
      // The choice belonged to the message that just went (spec §1.2: "this message's account"), so the
      // next one starts from the default again. A pick made while the send was in flight is left alone:
      // it is the next message's choice, not this one's.
      setAccountId((cur) => (cur === chosen ? null : cur));
    } catch (e) {
      setError(hubErrorText(e, t)); // keep the draft
    } finally {
      setSending(false);
    }
  }

  function place(text: string, caret: number) {
    pendingSel.current = [caret, caret];
    setValue(text);
    setCursor(caret);
    setActive(0);
    setClosedFor(null);
  }

  // An example from the empty chat (#401). It never replaces or rewrites what the person already typed: it is
  // appended (on a new line unless the draft already ends in whitespace), so a send in flight still finds its
  // exact prefix and drops only what it sent.
  useEffect(() => {
    if (!fill) return;
    const cur = draft.current.value;
    const text = cur === "" ? fill.text : /\s$/.test(cur) ? `${cur}${fill.text}` : `${cur}\n${fill.text}`;
    place(text, text.length);
    ref.current?.focus();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- only a new fill request should run this
  }, [fill?.n]);

  function choose(item: SlashItem) {
    const el = ref.current;
    const caret = el?.selectionStart ?? cursor;
    const current = slashToken(el?.value ?? value, caret);
    if (!current) return;
    const insert = item.skill ? item.insert : item.type ? t(item.insert, { type: item.type }) : t(item.insert);
    const next = applySlash(el?.value ?? value, current, insert);
    place(next.text, next.cursor);
  }

  function onKeyDown(e: KeyboardEvent<HTMLTextAreaElement>) {
    if (composing.current || e.nativeEvent.isComposing || e.keyCode === 229) return;
    const caret = e.currentTarget.selectionStart;
    // The @ menu, when it owns the caret. Same keys as the / menu; Esc closes until the token changes.
    const atNow = slashToken(e.currentTarget.value, caret) === null ? mentionToken(e.currentTarget.value, caret) : null;
    const atNowKey = atNow ? `${atNow.start}:${atNow.query}` : "";
    if (atNow && mentionClosedFor !== atNowKey) {
      if (e.key === "PageDown" && context.nextCursor) {
        e.preventDefault();
        nextMentionPage();
        return;
      }
      const rows = groupCandidates(atNow.query, context, { me: meLabel, thread: threadLabel }).flatMap((g) => g.items);
      if (rows.length > 0 && (e.key === "ArrowDown" || e.key === "ArrowUp")) {
        e.preventDefault();
        setMentionActive((i) => (e.key === "ArrowDown" ? (i + 1) % rows.length : (i - 1 + rows.length) % rows.length));
        return;
      }
      if (rows.length > 0 && (e.key === "Enter" || e.key === "Tab") && !e.shiftKey) {
        e.preventDefault();
        chooseMention(rows[mentionActive % rows.length]!);
        return;
      }
      if (e.key === "Escape") {
        e.preventDefault();
        setMentionClosedFor(atNowKey);
        return;
      }
      // The menu is still looking: Enter was meant for its first row, not to send a half-typed mention.
      if (enterSends && workspaceId !== undefined && contextState === "loading" && e.key === "Enter" && !e.shiftKey) {
        e.preventDefault();
        return;
      }
    }
    const current = slashToken(e.currentTarget.value, caret);
    const shown = current ? availableItems(e.currentTarget.value, current, skills, threadMode) : [];
    const open = current !== null && shown.length > 0 && closedFor !== `${current.start}:${current.query}`;
    if (open && (e.key === "ArrowDown" || e.key === "ArrowUp")) {
      e.preventDefault();
      setActive((i) => {
        const n = shown.length;
        const cur = i % n;
        return e.key === "ArrowDown" ? (cur + 1) % n : (cur - 1 + n) % n;
      });
      return;
    }
    if (open && (e.key === "Enter" || e.key === "Tab") && !e.shiftKey) {
      e.preventDefault();
      choose(shown[highlighted % shown.length]!);
      return;
    }
    if (open && e.key === "Escape") {
      e.preventDefault();
      setClosedFor(`${current.start}:${current.query}`);
      return;
    }
    if (e.key === "Enter" && (enterSends ? !e.shiftKey && !e.ctrlKey && !e.metaKey && !e.altKey : e.shiftKey)) {
      e.preventDefault();
      // A held key repeats: it must not send again, nor send right after picking a menu item or confirming an IME.
      if (!e.repeat) void send();
    }
    // The other one of Enter / Shift+Enter keeps the textarea default: a newline.
  }

  function onPaste(e: ClipboardEvent<HTMLTextAreaElement>) {
    const files = Array.from(e.clipboardData?.files ?? []);
    // Office apps put a picture of copied text next to the text itself; pasting text wins.
    if (!tray.enabled || files.length === 0 || (e.clipboardData.getData("text/plain") ?? "") !== "") return;
    e.preventDefault();
    void tray.add(files);
  }

  const hasFiles = (e: DragEvent) => tray.enabled && Array.from(e.dataTransfer?.types ?? []).includes("Files");
  function onDragOver(e: DragEvent<HTMLDivElement>) {
    if (!hasFiles(e)) return;
    e.preventDefault();
    setDragging(true);
  }
  function onDrop(e: DragEvent<HTMLDivElement>) {
    setDragging(false);
    const files = Array.from(e.dataTransfer?.files ?? []);
    if (!tray.enabled || files.length === 0) return;
    e.preventDefault();
    void tray.add(files);
  }

  function format(kind: FormatKind) {
    const el = ref.current;
    if (!el) return;
    const r = applyFormat(value, el.selectionStart, el.selectionEnd, kind);
    pendingSel.current = [r.selStart, r.selEnd];
    setValue(r.text);
  }

  return (
    <div className={dragging ? "composer att-drop" : "composer"} onDragOver={onDragOver} onDragLeave={() => setDragging(false)} onDrop={onDrop}>
      {quote && (
        <div className="quote-bar">
          <span>
            <b>{messageRoleLabel(t, quote.role)}</b> {quoted}
          </span>
          <button type="button" onClick={onClearQuote}>{t("chat.quoteRemove")}</button>
        </div>
      )}
      {mentionOpen && !menuOpen && (
        <MentionMenu
          groups={groups}
          remaining={MENTION_LIMITS.perMessage - chips.length}
          active={mentionRows.length === 0 ? 0 : mentionActive % mentionRows.length}
          onChoose={chooseMention}
          onHover={setMentionActive}
          onNext={contextState === "ok" && context.nextCursor ? nextMentionPage : undefined}
          empty={{
            entries: context.entries.length > 0,
            attachments: context.attachments.length > 0,
            state: contextState,
            query: at?.query ?? "",
            attachmentBudgetExhausted: context.attachmentBudgetExhausted === true,
          }}
        />
      )}
      {menuOpen && (
        <div className="cmdmenu" id="slash-commands" role="listbox" aria-label={t("cmd.menu")}>
          {matches.map((item, i) => {
            const limits = item.skill ? skillLimitLines(item.skill, t) : [];
            return (
            <Fragment key={item.id}>
            {item.skill && !matches[i - 1]?.skill && (
              <div className="cmdgroup" role="presentation">
                {t("cmd.skills")}
              </div>
            )}
            <button
              type="button"
              role="option"
              id={`slash-${item.id}`}
              aria-selected={i === highlighted}
              className={[i === highlighted ? "on" : "", limits.length > 0 ? "has-limits" : ""].filter(Boolean).join(" ")}
              onMouseDown={(e) => e.preventDefault()}
              onMouseEnter={() => setActive(i)}
              onClick={() => choose(item)}
            >
              <span className="name">{item.skill ? item.skill.command : `/${item.id}`}</span>
              <span className="hint">{item.skill ? item.hint : t(item.hint)}</span>
              {limits.length > 0 && <span className="limits">{limits.join(" · ")}</span>}
            </button>
            </Fragment>
            );
          })}
        </div>
      )}
      <textarea
        ref={ref}
        className="in"
        rows={3}
        value={value}
        disabled={disabled}
        placeholder={t(threadMode ? "composer.threadPlaceholder" : "composer.placeholder")}
        aria-controls={menuOpen ? "slash-commands" : undefined}
        aria-activedescendant={menuOpen ? `slash-${matches[highlighted]?.id}` : undefined}
        aria-label={t(threadMode ? "composer.threadPlaceholder" : "composer.placeholder")}
        onChange={(e) => {
          const nextCursor = e.target.selectionStart;
          const prev = slashToken(value, cursor);
          const next = slashToken(e.target.value, nextCursor);
          setValue(e.target.value);
          setCursor(nextCursor);
          if (prev?.query !== next?.query) setActive(0);
          const nextKey = next ? `${next.start}:${next.query}` : "";
          if (closedFor && nextKey !== closedFor) setClosedFor(null);
          const prevAt = mentionToken(value, cursor);
          const nextAt = mentionToken(e.target.value, nextCursor);
          if (prevAt?.query !== nextAt?.query) setMentionActive(0);
          if (mentionClosedFor && (nextAt ? `${nextAt.start}:${nextAt.query}` : "") !== mentionClosedFor) setMentionClosedFor(null);
          syncChips(e.target.value);
        }}
        onSelect={(e) => setCursor(e.currentTarget.selectionStart)}
        onKeyDown={onKeyDown}
        onCompositionStart={() => (composing.current = true)}
        onCompositionEnd={() => (composing.current = false)}
        onPaste={onPaste}
      />
      <MentionTray chips={chips} onRemove={removeMention} />
      <AttachmentTray items={tray.items} caps={tray.caps} notices={tray.notices} onRemove={tray.remove} onRetry={tray.retry} />
      {saved.lost.length > 0 && (
        <div className="att-tray" role="status">
          {t("composer.draftLost", { items: saved.lost.join(", ") })}{" "}
          <button type="button" className="fmt" onClick={saved.dismissLost}><u>{t("agentReadiness.banner.dismiss")}</u></button>
        </div>
      )}
      {error && (
        <p className="error" role="alert">
          {t("composer.sendFailed", { message: error })}
        </p>
      )}
      {workspaceId !== undefined && (
        <AccountPicker
          scope="message"
          accounts={accountsState.accounts}
          value={accountId}
          onChange={setAccountId}
          supported={accountsState.supported}
          autoRouting={accountsState.autoRouting}
          threadId={threadId}
          disabled={disabled}
        />
      )}
      {hintKey && <p className="readiness-hint" role="note">{t(hintKey)}</p>}
      <div className="tb">
        <button type="button" className="fmt" style={{ fontWeight: 700 }} aria-label={t("composer.bold")} onClick={() => format("bold")}>
          B
        </button>
        <button type="button" className="fmt" style={{ fontStyle: "italic" }} aria-label={t("composer.italic")} onClick={() => format("italic")}>
          I
        </button>
        <button type="button" className="fmt" style={{ fontFamily: "var(--mono)" }} aria-label={t("composer.code")} onClick={() => format("code")}>
          {"</>"}
        </button>
        <button type="button" className="fmt" onClick={() => format("list")}>
          {t("composer.list")}
        </button>
        <button type="button" className="fmt" onClick={() => format("link")}>
          {t("composer.link")}
        </button>
        {tray.enabled && (
          <>
            <button type="button" className="fmt att-add" aria-label={t("attach.add")} disabled={disabled} onClick={() => picker.current?.click()}>
              {t("attach.button")}
            </button>
            <input
              ref={picker}
              type="file"
              multiple
              hidden
              aria-label={t("attach.choose")}
              onChange={(e) => {
                const files = Array.from(e.currentTarget.files ?? []);
                e.currentTarget.value = "";
                void tray.add(files);
              }}
            />
          </>
        )}
        <span className="sep">|</span>
        <span>{t(enterSends ? "composer.hintEnter" : "composer.hint")}</span>
        <button type="button" className="send" disabled={sending || disabled || tray.blocker !== null} onClick={() => void send()}>
          {t(enterSends ? "composer.sendEnter" : "composer.send")}
        </button>
      </div>
    </div>
  );
}
