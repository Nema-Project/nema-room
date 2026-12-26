"use client";

import { memo, useCallback, useEffect, useRef, useState } from "react";
import { BUILT_IN_ACCOUNT_NAME, GraphifyErrorSchema, LEGACY_TASK_FAILED_PREFIX, NOTICE, parseRouteDecision, readPartialAnswer, readSystemNotice, type MessageMention, type PartialAnswer, type SystemNotice } from "@nema/shared";
import { AttachmentList } from "@/components/AttachmentList";
import { LiveMarkdown, Markdown } from "@/components/Markdown";
import { SkillOfferCard } from "@/components/SkillOfferCard";
import { shortSubject } from "@/components/StopTaskButton";
import { editMessage, getEntry, HubError, listEntries, listMessageVersions, restoreEntry, retryTask, withdrawEntry } from "@/lib/hub";
import { accountName } from "@/lib/accountName";
import { graphifyErrorText } from "@/lib/graphifyText";
import { editDrafts, useKeepDraft } from "@/lib/editDrafts";
import { formatTime } from "@/lib/format";
import { useLocale, useT } from "@/lib/i18n";
import { syncMentions } from "@/lib/mentions";
import { authorLabel, memberName, removedMemberMentions, useWorkspaceRoster } from "@/lib/members";
import { useEscapeLayer } from "@/lib/useEscapeLayer";
import { useHubEvents } from "@/lib/useHubEvents";
import type { AgentMessageMeta, Entry, Message, MessageQuote, ReportMessageMeta, RouteDecision } from "@/lib/types";
import { codedErrorText, hubErrorText } from "@/lib/errorText";
import { hasRecoveryCommands, hiddenError, isFailureNotice, isInstructionNotice, noticeText, quoteText } from "@/lib/noticeText";

export function AgentAvatar() {
  return <div className="av ai">AI</div>;
}

type Props = {
  message: Message;
  /** Opens an entry in the knowledge column; a report's entry ids link to it. */
  onOpenEntry?: (entryId: string) => void;
  /** Sends a reply to one open follow-up. The question id is named in the chat message. */
  onAnswer?: (questionId: string, content: string) => Promise<void>;
  /** User messages after this one. A `回答 Q-n：` reply closes that question's box. */
  repliesAfter?: readonly string[];
  onQuote?: (message: Message) => void;
  /** Replaces the message in the chat after an edit succeeds. */
  onEdited?: (message: Message) => void;
  onJump?: (messageId: string) => void;
  onOpenHistory?: (entryId: string) => void;
};

export function messageRoleLabel(t: (key: string) => string, role: Message["role"]): string {
  if (role === "user") return t("chat.you");
  if (role === "system") return t("chat.role.system");
  if (role === "report") return t("chat.role.report");
  return "Nema";
}

function quoteOf(message: Message): MessageQuote | undefined {
  const meta = message.meta as { quote?: MessageQuote } | null;
  return meta?.quote;
}

/** Memoized: a chat renders again for every piece of a streamed answer (#407), so callers pass stable functions. */
export const MessageItem = memo(function MessageItem({ message, onOpenEntry, onQuote, onEdited, onJump, onOpenHistory }: Props) {
  const t = useT();
  const [locale] = useLocale();
  const time = formatTime(new Date(message.createdAt), locale);

  if (message.role === "system") {
    return <SystemMessage message={message} onOpenEntry={onOpenEntry} onQuote={onQuote} onJump={onJump} />;
  }

  if (message.role === "user") {
    return <UserMessage message={message} time={time} onQuote={onQuote} onEdited={onEdited} onJump={onJump} />;
  }

  if (message.role === "report") {
    return <ReportItem message={message} time={time} onOpenEntry={onOpenEntry} onQuote={onQuote} onJump={onJump} />;
  }

  const meta = message.meta as AgentMessageMeta | null;
  const quote = quoteOf(message);
  return (
    <div className="msg" id={`msg-${message.id}`}>
      <AgentAvatar />
      <div>
        <div className="who">
          Nema
          <time>{time}</time>
          <button type="button" className="quiet" onClick={() => onQuote?.(message)}>{t("chat.quote")}</button>
        </div>
        {quote && <QuoteBlock quote={quote} onJump={onJump} />}
        <Markdown source={message.content} />
        {meta && meta.changes.length > 0 && (
          <div className="changes">
            {meta.changes.map((c) => (
              <span className="chip" key={`${c.entryId}-${c.op}`}>
                <b>{c.entryId}</b>
                <button type="button" className="chip-link" onClick={() => onOpenEntry?.(c.entryId)}>{c.title}</button>
                {/* No-break spaces: the only place to break is after the "·", so the kind takes two lines at most (#519). */}
                <i>{[`${t(`kind.${c.kind}`)} ·`, t(c.kind === "source" && c.op === "add" ? "chip.register" : `chip.${c.op}`)].map((part) => part.replaceAll(" ", "\u00a0")).join(" ")}</i>
                {c.op === "add" && <WithdrawChip workspaceId={message.workspaceId} entryId={c.entryId} kind={c.kind} />}
                {c.op === "update" && <button type="button" onClick={() => onOpenHistory?.(c.entryId)}>{t("chip.history")}</button>}
              </span>
            ))}
          </div>
        )}
        {meta?.changes.filter((c) => c.kind === "workpackage").slice(0, 1).map((c) => (
          <WorkPackageCard key={c.entryId} workspaceId={message.workspaceId} entryId={c.entryId} onOpenEntry={onOpenEntry} />
        ))}
        {meta?.route && <RouteLine route={meta.route} />}
        {meta?.contextEntryIds && meta.contextEntryIds.length > 0 && <ContextEntries workspaceId={message.workspaceId} ids={meta.contextEntryIds} onOpenEntry={onOpenEntry} />}
        {meta?.skillOffers?.map((offer) => <SkillOfferCard key={offer.id} offer={offer} />)}
        {meta && (meta.askedQuestion || meta.changes.some((c) => c.kind === "question" && c.op === "add")) && (
          <AskedQuestion workspaceId={message.workspaceId} asked={meta.askedQuestion} added={meta.changes.filter((c) => c.kind === "question" && c.op === "add").map((c) => ({ id: c.entryId, title: c.title }))} />
        )}
      </div>
    </div>
  );
});

// Messages stored before #299 batch 2 (no `meta.notice`) are recognised by their Chinese text, as before.
// The hub stores the architecture request's repository only in this legacy text format.
const architectureRequest = /^为仓库 ([\s\S]+)（(repo_[\w-]+)）(画架构图：[\s\S]*)$/;
const indexFailure = /^仓库 [\s\S]+ 的代码索引没有完成，暂时还不能询问代码库。$/;
// Match complete recovery commands emitted by the hub/CLI. Other diagnostic text stays selectable prose.
const recoveryCommand = /(?<![\w./-])(nema auth (?:login|byok|claude|github)|nema config set model(?: <名称>|(?![ \t]+[\w<]))|nema config set proxyEnv forward|opencode auth login|codex login|claude setup-token|npm run build -w apps\/cli|nema daemon)(?![\w/-]|\.[\w-]|[ \t]+-)/g;
// Before #299 batch 2 the hub appended the answering account to a stored failure. Account names are
// user-chosen, so the suffix is rendered as plain text and never scanned for recovery commands.
const accountSuffix = /（账户「[\s\S]+）$/;

function SystemMessage({ message, onOpenEntry, onQuote, onJump }: Pick<Props, "message" | "onOpenEntry" | "onQuote" | "onJump">) {
  const notice = readSystemNotice(message.meta);
  return notice
    ? <NoticeSystemMessage message={message} notice={notice} onOpenEntry={onOpenEntry} onQuote={onQuote} onJump={onJump} />
    : <LegacySystemMessage message={message} onQuote={onQuote} />;
}

/** Splits recovery commands out of failure text so each can be copied; the rest stays prose. */
function withCommands(text: string) {
  return text.split(recoveryCommand).map((part, index) => index % 2 === 0 ? part : <CopyableCommand key={index} command={part} />);
}

/**
 * A system message the hub wrote with `meta.notice` (#299 batch 2): rendered from the code in the page's
 * language, falling back to `content` when the catalog has no entry. A failed task names its account and
 * model from `meta.route`, never from the text.
 */
function NoticeSystemMessage({ message, notice, onOpenEntry, onQuote, onJump }: Pick<Props, "message" | "onOpenEntry" | "onQuote" | "onJump"> & { notice: SystemNotice }) {
  const t = useT();
  const meta = message.meta as (Partial<AgentMessageMeta> & { route?: RouteDecision }) | null;
  const failed = isFailureNotice(notice);
  const label = failed ? t("chat.system.failure") : isInstructionNotice(notice) ? t("chat.system.instruction") : messageRoleLabel(t, message.role);
  const source = message.taskSource;
  const text = notice.code === NOTICE.taskCancelled && source?.ran === false
    ? t("chat.system.cancelledQueued")
    : (notice.code === NOTICE.repoIndexFailed ? storedIndexFailureText(message, t) : undefined) ?? noticeText(notice, message.content, t);
  // A system message's text is the model's instruction, not something the user would recognise.
  const subject = source && source.role !== "system" ? shortSubject(source.excerpt) : "";
  // Stored meta is data: an imported or damaged route that is not a whole route decision shows no account line.
  const route = notice.code === NOTICE.taskFailed ? parseRouteDecision(meta?.route) : undefined;
  const repo = notice.code === NOTICE.systemTaskDiagram ? notice.params : undefined;
  const partial = readPartialAnswer(meta);
  const error = hiddenError(notice, message.content, text);
  // A generation is run again with Regenerate on its package; the hub refuses to retry it (#473).
  const workpackage = source?.workpackage;
  return (
    <div className={failed ? "sysmsg failed" : "sysmsg"} id={`msg-${message.id}`}>
      <div className="sysmsg-header">
        <strong className="label">{label}</strong>
        {workpackage && onOpenEntry && <button type="button" onClick={() => onOpenEntry(workpackage)}>{t("chat.openPackage", { id: workpackage })}</button>}
        {message.taskId && workpackage === undefined && RETRYABLE_NOTICES.has(notice.code) && <RetryButton workspaceId={message.workspaceId} taskId={message.taskId} source={source} />}
        <button type="button" className="quiet" onClick={() => onQuote?.(message)}>{t("chat.quote")}</button>
      </div>
      {repo?.label !== undefined && repo.repoId !== undefined && (
        <div className="sysmsg-repo chip" role="group" aria-label={t("diagram.repo")}>
          <span>{repo.label}</span>
          <b>{repo.repoId}</b>
        </div>
      )}
      {source && subject && (
        <button type="button" className="quote" style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }} onClick={() => onJump?.(source.messageId)}>
          {t("chat.system.source", { text: subject })}
        </button>
      )}
      <div className="sysmsg-content">
        {hasRecoveryCommands(notice) ? withCommands(text) : text}
        {/* Account names are user-chosen: plain text, never scanned for recovery commands. */}
        {route && t("chat.system.failureAccount", { account: accountName(route.accountName, t), model: route.model })}
      </div>
      {error !== undefined && <OriginalError text={error} />}
      {partial && <UnfinishedAnswer {...partial} />}
      {meta?.askedQuestion && <AskedQuestion workspaceId={message.workspaceId} asked={meta.askedQuestion} added={[]} />}
    </div>
  );
}

/** The error as the task reported it (#397), in whatever language that was. Plain text, never Markdown: it can hold provider or program output. */
function OriginalError({ text }: { text: string }) {
  const t = useT();
  const [open, setOpen] = useState(false);
  return (
    <details data-testid="original-error" onToggle={(e) => setOpen(e.currentTarget.open)}>
      <summary className="kmeta">{t("route.details")}</summary>
      {open && (
        <div className="sysmsg-error">
          <span className="kmeta">{t("chat.system.originalError")}</span>
          <CopyButton text={text} label={t("chat.system.copyError")} failed={t("chat.system.copyErrorFailed")} />
          {/* Focusable, so that the keyboard can scroll it. */}
          <pre role="group" aria-label={t("chat.system.originalError")} tabIndex={0}>{text}</pre>
        </div>
      )}
    </details>
  );
}

/** What a stopped or failed task had written (#407). Collapsed, and rendered only when open: it can be long and it is not a reply. */
function UnfinishedAnswer({ text, truncated }: PartialAnswer) {
  const t = useT();
  const [open, setOpen] = useState(false);
  return (
    <details data-testid="unfinished-answer" onToggle={(e) => setOpen(e.currentTarget.open)}>
      <summary className="kmeta">{t("chat.unfinished")}</summary>
      {open && <p className="kmeta">{t("chat.unfinishedNote")}</p>}
      {open && truncated && <p className="kmeta">{t("chat.unfinishedCut")}</p>}
      {open && <LiveMarkdown source={text} />}
    </details>
  );
}

// A failed, interrupted or stopped task can be queued again from its notice (#397); the notice itself stays.
const RETRYABLE_NOTICES: ReadonlySet<string> = new Set([NOTICE.taskFailed, NOTICE.taskInterrupted, NOTICE.taskCancelled]);

/**
 * Queues the failed task's message again as a new task. The chat follows the new task through `task.updated`.
 * Once a later task exists for the message, from any window, the notice says so; a further retry belongs to that task's own notice (#450).
 */
function RetryButton({ workspaceId, taskId, source }: { workspaceId: string; taskId: string; source: Message["taskSource"] }) {
  const t = useT();
  const [seenLater, setSeenLater] = useState(false);
  const retried = seenLater || source?.retried === true;
  // This notice's task has ended and a message has one open task at a time, so another open task is a later one.
  useHubEvents(workspaceId, (event) => {
    if (event.type !== "task.updated" || !source || event.task.messageId !== source.messageId || event.task.id === taskId) return;
    if (event.task.status === "queued" || event.task.status === "running") setSeenLater(true);
  });
  const [state, setState] = useState<"idle" | "busy" | "queued">("idle");
  const [error, setError] = useState<string | null>(null);
  const status = useRef<HTMLSpanElement>(null);
  // Runs while the button is still in the document. Its text takes the focus, not the input, where another Enter would send a draft (#464).
  const keepFocus = useCallback((button: HTMLButtonElement) => () => {
    if (button === document.activeElement) status.current?.focus();
  }, []);
  async function retry() {
    if (state !== "idle") return;
    setState("busy");
    setError(null);
    try {
      await retryTask(workspaceId, taskId);
      setState("queued");
    } catch (e) {
      setState("idle");
      setError(e instanceof HubError && e.status === 409 && e.message === "message is still being processed" ? t("chat.retryBusy") : hubErrorText(e, t));
    }
  }
  return <>
    {!retried && <button ref={keepFocus} type="button" aria-disabled={state !== "idle" || undefined} onClick={() => void retry()}>{t("chat.retry")}</button>}
    <span ref={status} role="status" tabIndex={-1}>{retried ? t("chat.retried") : state === "queued" ? t("chat.retryQueued") : ""}</span>
    {error && !retried && <small className="error" role="alert">{error}</small>}
  </>;
}

/** The text of a graphify index failure kept in `meta.repoIndexFailure`, or undefined when this client cannot read one. */
function storedIndexFailureText(message: Message, t: ReturnType<typeof useT>): string | undefined {
  // Stored meta is data, not a contract: a shape this client cannot read (an older or
  // newer hub wrote it) falls back to the stored text instead of breaking the render.
  const storedIndexFailure = message.meta && typeof message.meta === "object" && "repoIndexFailure" in message.meta
    ? message.meta.repoIndexFailure
    : undefined;
  const parsedError = storedIndexFailure ? GraphifyErrorSchema.safeParse(storedIndexFailure.error) : undefined;
  const indexError = parsedError?.success ? parsedError.data : undefined;
  return storedIndexFailure && indexError && typeof storedIndexFailure.label === "string"
    ? t("chat.graphifyIndexFailed", { label: storedIndexFailure.label, reason: graphifyErrorText(indexError, t) })
    : undefined;
}

/** A system message stored before notices existed: rendered from its text exactly as before (D3, no backfill). */
function LegacySystemMessage({ message, onQuote }: Pick<Props, "message" | "onQuote">) {
  const t = useT();
  const { content } = message;
  const meta = message.meta as AgentMessageMeta | null;
  const architecture = architectureRequest.exec(content);
  const graphifyFailureText = storedIndexFailureText(message, t);
  const taskFailed = content.startsWith(LEGACY_TASK_FAILED_PREFIX);
  const failed = taskFailed || indexFailure.test(content);
  const suffix = taskFailed ? accountSuffix.exec(content)?.[0] : undefined;
  const failureBody = suffix ? content.slice(0, content.length - suffix.length) : content;
  const label = failed ? t("chat.system.failure") : architecture ? t("chat.system.instruction") : messageRoleLabel(t, message.role);
  return (
    <div className={failed ? "sysmsg failed" : "sysmsg"} id={`msg-${message.id}`}>
      <div className="sysmsg-header">
        <strong className="label">{label}</strong>
        <button type="button" className="quiet" onClick={() => onQuote?.(message)}>{t("chat.quote")}</button>
      </div>
      {architecture && (
        <div className="sysmsg-repo chip" role="group" aria-label={t("diagram.repo")}>
          <span>{architecture[1]}</span>
          <b>{architecture[2]}</b>
        </div>
      )}
      <div className="sysmsg-content">
        {graphifyFailureText ?? (taskFailed
          ? <>{withCommands(failureBody)}{suffix}</>
          : (architecture?.[3] ?? content))}
      </div>
      {meta?.askedQuestion && <AskedQuestion workspaceId={message.workspaceId} asked={meta.askedQuestion} added={[]} />}
    </div>
  );
}

function CopyButton({ text, label, failed }: { text: string; label: string; failed: string }) {
  const t = useT();
  const [feedback, setFeedback] = useState<"copied" | "copyFailed" | null>(null);
  async function copy() {
    try {
      await navigator.clipboard.writeText(text);
      setFeedback("copied");
    } catch {
      setFeedback("copyFailed");
    }
  }
  return <>
    <button type="button" onClick={copy} aria-label={label}>{t("share.copy")}</button>
    <span role="status">{feedback && (feedback === "copied" ? t("chat.system.copied") : failed)}</span>
  </>;
}

function CopyableCommand({ command }: { command: string }) {
  const t = useT();
  return (
    <span className="sysmsg-command">
      <code>{command}</code>
      <CopyButton text={command} label={t("chat.system.copyCommand", { command })} failed={t("chat.system.copyFailed")} />
      {command.includes("<") && <span className="sysmsg-hint">{t("chat.system.modelPlaceholderHint")}</span>}
    </span>
  );
}

/**
 * Which account and model answered, and why (spec 2026-10-31 §4.6, D-5). One small line under the reply,
 * opening into what was tried and what the provider reported. A message written before routing existed has no
 * `route` and renders exactly as it did — no empty line, no placeholder.
 */
export function RouteLine({ route }: { route: RouteDecision }) {
  const t = useT();
  const [open, setOpen] = useState(false);
  // Attempts are recorded for a failure even when the task never left that account. The switched sentence is
  // only honest when some attempt belongs to a different account than the one that answered. Each failed
  // account keeps its own reason: the last attempt's failure does not describe the earlier ones.
  const attempts = route.attempts ?? [];
  const moved = attempts.some((a) => a.accountId !== route.accountId);
  const reason = moved
    ? t("route.reason.switched", {
      attempts: attempts
        .map((a) => t("route.reason.attempt", { account: accountName(a.accountName, t), failure: t(`route.failure.${a.failure}`) }))
        .join(t("route.reason.separator")),
    })
    : t(`route.reason.${route.reason}`);
  const shown = { account: accountName(route.accountName, t), model: route.model };
  // The built-in account's name already says that it is the default one.
  const named = !moved && route.reason === "default" && route.accountName === BUILT_IN_ACCOUNT_NAME;
  return (
    <div className="route" data-testid="route-line">
      <span>
        {named ? t("route.line", shown) : t("route.lineWithReason", { ...shown, reason })}
      </span>
      <button type="button" className="quiet" aria-expanded={open} onClick={() => setOpen((v) => !v)}>
        {t("route.details")}
      </button>
      {open && (
        <div className="route-details" data-testid="route-details">
          <div data-testid="route-usage">
            {route.usage && (route.usage.inputTokens !== undefined || route.usage.outputTokens !== undefined)
              ? t("route.usage", {
                input: route.usage.inputTokens ?? "—",
                output: route.usage.outputTokens ?? "—",
              })
              : t("route.noUsage")}
          </div>
          {route.attempts && route.attempts.length > 0 && (
            <div data-testid="route-attempts">
              <b>{t("route.attempts")}</b>
              <ul>
                {route.attempts.map((a, i) => (
                  <li key={`${a.accountId}-${i}`}>
                    {accountName(a.accountName, t)}
                    {a.model ? ` · ${a.model}` : ""} — {t(`route.failure.${a.failure}`)}
                  </li>
                ))}
              </ul>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

/** The entries this reply's prompt brought in (#403). Collapsed; titles are read only when it is opened. */
function ContextEntries({ workspaceId, ids, onOpenEntry }: { workspaceId: string; ids: string[]; onOpenEntry?: (entryId: string) => void }) {
  const t = useT();
  const [open, setOpen] = useState(false);
  return (
    <details data-testid="context-entries" onToggle={(e) => setOpen(e.currentTarget.open)}>
      <summary className="kmeta">{t(ids.length === 1 ? "chat.contextEntries.one" : "chat.contextEntries.other", { count: ids.length })}</summary>
      {open && <ContextEntryList workspaceId={workspaceId} ids={ids} onOpenEntry={onOpenEntry} />}
    </details>
  );
}

function ContextEntryList({ workspaceId, ids, onOpenEntry }: { workspaceId: string; ids: string[]; onOpenEntry?: (entryId: string) => void }) {
  const t = useT();
  // Null until the list is read. A failed read also stays null: every id is a link rather than called missing.
  const [titles, setTitles] = useState<Map<string, string> | null>(null);
  useEffect(() => {
    let live = true;
    void workspaceEntryTitles(workspaceId).then((known) => { if (live) setTitles(known); });
    return () => { live = false; };
  }, [workspaceId]);
  return (
    <div className="changes">
      {ids.map((id) => (
        <span className="chip" key={id}>
          {titles && !titles.has(id)
            ? <><b>{id}</b><i>{t("chat.contextEntryMissing")}</i></>
            : <button type="button" className="chip-link" onClick={() => onOpenEntry?.(id)}><b>{id}</b> {titles?.get(id)}</button>}
        </span>
      ))}
    </div>
  );
}

type QuestionSnap = { id: string; title: string; body: string };
const questionNumber = (id: string) => Number(id.slice(id.indexOf("-") + 1)) || 0;

/** A question added in this message is what the reply asked. An older askedQuestion is only the fallback. */
function AskedQuestion({ workspaceId, asked, added }: { workspaceId: string; asked: QuestionSnap | null; added: { id: string; title: string }[] }) {
  const t = useT();
  const addedKey = JSON.stringify(added);
  const preview: QuestionSnap | null = added[0] ? { id: added[0].id, title: added[0].title, body: "" } : asked;
  const [question, setQuestion] = useState<QuestionSnap | null>(preview);
  useEffect(() => {
    const parsed = JSON.parse(addedKey) as { id: string; title: string }[];
    const ids = parsed.length > 0 ? parsed.map((item) => item.id) : asked ? [asked.id] : [];
    if (ids.length === 0) return;
    let live = true;
    Promise.all(ids.map(async (id) => {
      try {
        return { id, entry: await getEntry(workspaceId, id), failed: false };
      } catch {
        return { id, entry: null, failed: true };
      }
    })).then((results) => {
      if (!live) return;
      const openQuestions = results.flatMap((result) => {
        const entry = result.entry;
        if (!entry || entry.kind !== "question" || entry.status !== "open") return [];
        const addedTitle = parsed.find((item) => item.id === result.id)?.title;
        const prior = asked?.id === result.id ? asked : null;
        return [{ id: result.id, title: entry.title || addedTitle || prior?.title || "", body: entry.body || prior?.body || "", priority: entry.priority }];
      });
      openQuestions.sort((a, b) => (a.priority ?? 9) - (b.priority ?? 9) || questionNumber(a.id) - questionNumber(b.id));
      const picked = openQuestions[0];
      if (picked) {
        setQuestion({ id: picked.id, title: picked.title, body: picked.body });
        return;
      }
      const fallback = parsed[0];
      if (fallback) setQuestion({ id: fallback.id, title: fallback.title, body: "" });
      else if (asked) setQuestion(asked);
    });
    return () => { live = false; };
  }, [workspaceId, addedKey, asked]);
  if (!question) return null;
  return (
    <div className="ask">
      <div className="k">{t("chat.askedQuestion", { id: question.id })}</div>
      <div className="q">{question.title}</div>
      {question.body && <Markdown source={question.body} />}
    </div>
  );
}

/** Withdraw has no confirm step; a dropped entry keeps a Restore button in place instead (#398). */
function WithdrawChip({ workspaceId, entryId, kind }: { workspaceId: string; entryId: string; kind: string }) {
  const t = useT();
  const [dropped, setDropped] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [restoredDraft, setRestoredDraft] = useState(false);
  const requestVersion = useRef(0);
  const refresh = useCallback(async () => {
    const mine = ++requestVersion.current;
    try {
      const entry = await getEntry(workspaceId, entryId);
      if (mine === requestVersion.current) setDropped(entry.status === "dropped");
    } catch { /* keep the current chip state while the hub is unavailable */ }
  }, [workspaceId, entryId]);
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- initial status comes from an async hub request
    void refresh();
  }, [refresh]);
  useHubEvents(workspaceId, (event) => { if (event.type === "knowledge.changed" && event.entryId === entryId) void refresh(); });
  const run = (action: "withdraw" | "restore") => {
    setBusy(true);
    setError(null);
    setRestoredDraft(false);
    void (action === "withdraw" ? withdrawEntry : restoreEntry)(workspaceId, entryId)
      .then(() => { requestVersion.current++; setDropped(action === "withdraw"); setRestoredDraft(action === "restore" && kind === "workpackage"); })
      // A 409 means another view already changed the entry; reread it so the chip shows its real state.
      .catch((e: unknown) => {
        const outdated = (e as { code?: unknown }).code === "hub.outdated";
        setError(outdated ? hubErrorText(e, t) : t(action === "withdraw" ? "chip.withdrawFailed" : "chip.restoreFailed"));
        void refresh();
      })
      .finally(() => setBusy(false));
  };
  return <>
    {dropped && <i>{t("chip.withdrawn")}</i>}
    <button type="button" disabled={busy} onClick={() => run(dropped ? "restore" : "withdraw")}>{t(dropped ? "chip.restore" : "chip.withdraw")}</button>
    {restoredDraft && !dropped && <small>{t("chip.restoredDraft")}</small>}
    {error && <small className="error" role="alert">{error}</small>}
  </>;
}

function QuoteBlock({ quote, onJump }: { quote: MessageQuote; onJump?: (messageId: string) => void }) {
  const t = useT();
  return (
    <button type="button" className="quote" onClick={() => onJump?.(quote.messageId)}>
      <b>{messageRoleLabel(t, quote.role)}:</b> {quoteText(quote.role, quote, quote.excerpt, t)}
    </button>
  );
}

function mentionsOf(message: Message): MessageMention[] {
  const meta = message.meta;
  if (!meta || !("mentions" in meta) || !Array.isArray(meta.mentions)) return [];
  return meta.mentions;
}

/**
 * Deletion is final, so a response read before a delete committed (an edit racing it) must not bring
 * the attachment back: keep the newer tombstone for any attachment the latest message has deleted.
 */
function keepTombstones(next: Message, current: Message): Message {
  if (!next.attachments || !current.attachments) return next;
  const gone = new Map(current.attachments.filter((a) => a.status === "deleted").map((a) => [a.id, a]));
  if (gone.size === 0) return next;
  return { ...next, attachments: next.attachments.map((a) => (a.status !== "deleted" && gone.get(a.id)) || a) };
}

function UserMessage({
  message,
  time,
  onQuote,
  onEdited,
  onJump,
}: {
  message: Message;
  time: string;
  onQuote?: (message: Message) => void;
  onEdited?: (message: Message) => void;
  onJump?: (messageId: string) => void;
}) {
  const latest = useRef(message);
  useEffect(() => { latest.current = message; }, [message]);
  const t = useT();
  const roster = useWorkspaceRoster(message.workspaceId);
  const [locale] = useLocale();
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(message.content);
  const [editError, setEditError] = useState<string | null>(null);
  const [droppedMentions, setDroppedMentions] = useState(0);
  const [versions, setVersions] = useState<{ version: number; content: string; createdAt: string }[] | null>(null);
  const [versionsOpen, setVersionsOpen] = useState(false);
  const quote = quoteOf(message);
  const attachments = message.attachments ?? [];
  const draftKey = `${message.workspaceId}:${message.id}`;
  const kept = editDrafts.get(draftKey);
  const root = useRef<HTMLDivElement>(null);
  const editButton = useRef<HTMLButtonElement>(null);
  useKeepDraft(draftKey, editing, message.content, draft);
  // The draft stays for the next edit; focus stays in the message, so the next Escape reaches what is around it.
  useEscapeLayer(root, () => { editButton.current?.focus(); setEditing(false); }, editing);

  useEffect(() => {
    // Keep a cancelled edit draft aligned with a newer message object.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    if (!editing) setDraft(message.content);
  }, [editing, message.content]);

  async function save() {
    setEditError(null);
    const before = mentionsOf(message);
    const dropped = before.length - syncMentions(draft, before).length;
    try {
      const { message: next } = await editMessage(message.workspaceId, message.id, draft);
      editDrafts.delete(draftKey);
      onEdited?.(keepTombstones(next, latest.current));
      setEditing(false);
      setDroppedMentions(dropped);
      setVersions(null);
      setVersionsOpen(false);
    } catch (e) {
      setEditError(e instanceof HubError && e.status === 409 && e.message === "message is still being processed" ? t("chat.editBusy") : hubErrorText(e, t));
    }
  }

  async function toggleVersions() {
    if (!versions) setVersions(await listMessageVersions(message.workspaceId, message.id));
    setVersionsOpen((open) => !open);
  }

  const author = authorLabel(roster, message.authorUserId);
  const who = author.kind === "you" ? t("chat.you")
    : author.kind === "unknown" ? t("chat.unknownAuthor")
      : memberName(author.userId, author.displayName, t("mention.me"));
  const removedMentions = removedMemberMentions(roster, mentionsOf(message));
  return (
    <div className="msg" id={`msg-${message.id}`} ref={root}>
      <div className={author.kind === "you" ? "av me" : "av"}>{author.kind === "you" ? t("chat.you") : author.kind === "unknown" ? "?" : Array.from(who)[0]}</div>
      <div>
        <div className="who">
          {who}
          {author.kind === "member" && author.removed && <span className="kmeta">{t("chat.removedMember")}</span>}
          <time>{time}</time>
          {message.editedAt && <button type="button" onClick={() => void toggleVersions()}>{t("chat.edited")}</button>}
          <button type="button" ref={editButton} className={kept && !editing ? undefined : "quiet"} onClick={() => { if (!editing) setDraft(kept?.value ?? message.content); setEditing(true); setEditError(null); setDroppedMentions(0); }}>{t(kept && !editing ? "edit.resume" : "chat.edit")}</button>
          <button type="button" className="quiet" onClick={() => onQuote?.(message)}>{t("chat.quote")}</button>
        </div>
        {quote && <QuoteBlock quote={quote} onJump={onJump} />}
        {editing ? (
          <div className="editbox">
            <textarea value={draft} onChange={(e) => setDraft(e.target.value)} />
            <div className="actions">
              <button type="button" className="primary" onClick={() => void save()}>{t("chat.save")}</button>
              <button type="button" onClick={() => { editDrafts.delete(draftKey); setEditing(false); setDraft(message.content); setEditError(null); }}>{t("chat.cancel")}</button>
            </div>
            {editError && <p className="error" role="alert">{editError}</p>}
          </div>
        ) : message.content.trim() !== "" || attachments.length === 0 ? (
          <div className="memo">
            <Markdown source={message.content} />
          </div>
        ) : null}
        {removedMentions.length > 0 && (
          <div className="changes" data-testid="removed-member-mentions">
            {removedMentions.map((m) => (
              <span className="chip removed" key={`${m.type}-${m.id}`}>
                <s>{m.text}</s>
                <i>{t("chat.removedMember")}</i>
              </span>
            ))}
          </div>
        )}
        {/* Mounted from the first paint, so a reader hears the text when it appears. Not role=status: the chat already uses that for the offline line. */}
        <p className={droppedMentions > 0 && !editing ? "kmeta" : undefined} aria-live="polite">
          {droppedMentions > 0 && !editing ? t(droppedMentions === 1 ? "chat.mentionsDropped.one" : "chat.mentionsDropped.other", { count: droppedMentions }) : ""}
        </p>
        <AttachmentList
          workspaceId={message.workspaceId}
          attachments={attachments}
          canDelete
          onChange={(next) => {
            // Merge into the newest message: a delete can land after an edit or another delete.
            const cur = latest.current;
            const merged = { ...cur, attachments: (cur.attachments ?? []).map((x) => (x.id === next.id ? next : x)) };
            latest.current = merged;
            onEdited?.(merged);
          }}
        />
        {versionsOpen && versions && (
          <div className="versions">
            <div>{t("chat.versions")}</div>
            {versions.map((v) => (
              <div key={v.version}>
                <time>{formatTime(new Date(v.createdAt), locale)}</time>
                {v.content}
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

/**
 * A coding agent's report in two blocks: what the agent claims, kept as sent, and what the hub checked itself
 * (git, commit authors, the GitHub read). Neither block is acceptance, and no line here says tests passed.
 */
function ReportItem({ message, time, onOpenEntry, onQuote, onJump }: { message: Message; time: string; onOpenEntry?: (entryId: string) => void; onQuote?: (message: Message) => void; onJump?: (messageId: string) => void }) {
  const t = useT();
  const meta = message.meta as ReportMessageMeta | null;
  const report = meta?.report;
  const missing = useMissingEntries(message.workspaceId, report?.entries ?? []);
  return (
    <div className="msg report" id={`msg-${message.id}`}>
      <div className="av rp" aria-hidden="true">CA</div>
      <div>
        <div className="who">
          <span className="rlabel">{t("report.label")}</span>
          <time>{time}</time>
          <button type="button" className="quiet" onClick={() => onQuote?.(message)}>{t("chat.quote")}</button>
        </div>
        {quoteOf(message) && <QuoteBlock quote={quoteOf(message)!} onJump={onJump} />}
        <div className="rbody">
          <Markdown source={message.content} />
          {report && report.entries.length > 0 && (
            <div className="rrow">
              {report.entries.filter((id) => !missing.has(id)).map((id) =>
                onOpenEntry ? (
                  <button key={id} type="button" className="rtag rlink" onClick={() => onOpenEntry(id)}>{id}</button>
                ) : (
                  <span key={id} className="rtag">{id}</span>
                ),
              )}
            </div>
          )}
          {[...missing].map((id) => <p key={id} className="rcheck-note">{t("report.entryMissing", { id })}</p>)}
          {report && <ReportClaim report={report} />}
          {meta && <ReportHubCheck meta={meta} />}
        </div>
      </div>
    </div>
  );
}

// One entry list request per workspace while it is in flight, shared by every message that reads it at that moment.
const entryTitlesInFlight = new Map<string, Promise<Map<string, string> | null>>();
/** Entry titles by id, or null when the list could not be read. */
function workspaceEntryTitles(workspaceId: string): Promise<Map<string, string> | null> {
  let pending = entryTitlesInFlight.get(workspaceId);
  if (!pending) {
    pending = Promise.resolve()
      .then(() => listEntries(workspaceId))
      .then((list) => new Map(list.map((e) => [e.id, e.title])))
      .catch(() => null)
      .finally(() => entryTitlesInFlight.delete(workspaceId));
    entryTitlesInFlight.set(workspaceId, pending);
  }
  return pending;
}

/**
 * Entry ids the report names that this workspace does not have. Shown as a quiet note; nothing is created.
 * One list read serves every report on screen; a later knowledge change for a missing id reads again.
 */
function useMissingEntries(workspaceId: string, ids: string[]): Set<string> {
  const [missing, setMissing] = useState<Set<string>>(new Set());
  const [version, setVersion] = useState(0);
  const key = ids.join(",");
  useHubEvents(workspaceId, (event) => {
    if (event.type === "knowledge.changed" && missing.has(event.entryId)) setVersion((v) => v + 1);
  });
  useEffect(() => {
    if (!key) return;
    let live = true;
    void workspaceEntryTitles(workspaceId).then((known) => {
      // A failed read leaves every id as a link rather than calling it missing.
      if (live && known) setMissing(new Set(key.split(",").filter((id) => !known.has(id))));
    });
    return () => {
      live = false;
    };
  }, [workspaceId, key, version]);
  return missing;
}

/** The agent's own account, as sent. Never relabelled as a hub check. */
function ReportClaim({ report }: { report: NonNullable<ReportMessageMeta["report"]> }) {
  const t = useT();
  return (
    <section className="rblock" data-testid="report-claim">
      <h4 className="rblock-title">{t("report.claim")}</h4>
      <p className="kmeta"><span className="ragent">{report.agent}</span> <span>{t("report.agentNote")}</span></p>
      {report.commits.length > 0 && (
        <div className="rrow">
          {report.commits.map((c) => <code key={c} className="rsha">{c.slice(0, 7)}</code>)}
        </div>
      )}
      {(report.branch || report.pr !== undefined || report.headSha) && (
        <div className="rrow">
          {report.branch && <span className="rtag">{t("report.claimBranch")}: {report.branch}</span>}
          {report.pr !== undefined && <span className="rtag">PR #{report.pr}</span>}
          {report.headSha && <span className="rtag">{t("report.claimHead")}: <code className="rsha">{report.headSha.slice(0, 12)}</code></span>}
        </div>
      )}
      {(report.verified ?? []).length > 0 && (
        <ul className="rclaims">{report.verified!.map((v) => <li key={v}>{t("report.claimVerified")}: {v}</li>)}</ul>
      )}
      {(report.notVerified ?? []).length > 0 && (
        <ul className="rclaims">{report.notVerified!.map((v) => <li key={v}>{t("report.claimNotVerified")}: {v}</li>)}</ul>
      )}
      {(report.ci ?? []).length > 0 && (
        <ul className="rclaims">
          {report.ci!.map((c, i) => <li key={`${c.name}-${i}`}>{t("report.claimCi")}: {c.name}{c.conclusion ? ` (${c.conclusion})` : ""}</li>)}
        </ul>
      )}
      {(report.blockers ?? []).length > 0 && (
        <ul className="rclaims">{report.blockers!.map((b) => <li key={b}>{t("report.claimBlockers")}: {b}</li>)}</ul>
      )}
    </section>
  );
}

const FAILED_CONCLUSIONS = new Set(["failure", "timed_out", "cancelled", "action_required", "stale"]);

/** What the hub checked itself: the three git lines, commit authors and the GitHub read, each on its own. */
function ReportHubCheck({ meta }: { meta: ReportMessageMeta }) {
  const t = useT();
  const check = meta.check ?? null;
  return (
    <section className="rblock" data-testid="report-hub">
      <h4 className="rblock-title">{t("report.hubCheck")}</h4>
      {check ? (
        <ul className="rcheck">
          <li className={check.commitsExist ? "ok" : "bad"}>
            {t("report.commitsExist")}
            {!check.commitsExist && check.missingCommits.length > 0 && <span className="rfiles">{check.missingCommits.map((c) => c.slice(0, 7)).join(", ")}</span>}
          </li>
          <li className={check.onMain === "yes" ? "ok" : "wait"}>{t(check.onMain === "yes" ? "report.onMain" : "report.notYet")}</li>
          <li className={check.filesOk ? "ok" : "bad"}>
            {check.filesOk ? t("report.filesOk") : `${t("report.untouched")}: ${check.untouchedFiles.join(", ")}`}
          </li>
        </ul>
      ) : meta.checkError ? (
        <p className="rcheck-note">{t("report.checkFailed", { message: codedErrorText(meta.checkErrorCode, meta.checkErrorParams, meta.checkError, t) })}</p>
      ) : meta.checkSkipped === "in_progress_no_commits" ? (
        <p className="rcheck-note">{t("report.checkSkipped")}</p>
      ) : (
        <p className="rcheck-note">{t("report.checkPending")}</p>
      )}
      <div className="rsub">
        <h5 className="rsub-title">{t("report.authors")}</h5>
        {meta.authors ? (
          <>
            <ul className="rauthors">
              {meta.authors.commits.map((c) => (
                <li key={c.sha}>
                  <code className="rsha">{c.sha.slice(0, 7)}</code>
                  <span>{t("report.author")}: {c.authorName}</span> <span>{c.authorEmail}</span>
                  <span>{t("report.committer")}: {c.committerName}</span> <span>{c.committerEmail}</span>
                </li>
              ))}
            </ul>
            {meta.authors.missing.length > 0 && <p className="rcheck-note">{t("report.authorsMissing")}: {meta.authors.missing.map((c) => c.slice(0, 7)).join(", ")}</p>}
            <p className="kmeta">{t("report.authorsNote")}</p>
          </>
        ) : (
          <p className="rcheck-note">{t("report.noRecord")}</p>
        )}
      </div>
      <div className="rsub">
        {meta.github ? (
          <>
            <div data-testid="github-current"><GithubRead observation={meta.github.current} /></div>
            {meta.github.history.map((h, i) => (
              <div key={`${h.observedAt}-${i}`} className="rhistory">
                <span className="stag">{t("report.history")}</span>
                <GithubRead observation={h} />
              </div>
            ))}
          </>
        ) : (
          <>
            <h5 className="rsub-title">GitHub</h5>
            <p className="rcheck-note">{t("report.noRecord")}</p>
          </>
        )}
      </div>
    </section>
  );
}

/** One GitHub read. A read that failed shows only its reason; it never borrows an earlier read's runs. */
function GithubRead({ observation }: { observation: NonNullable<ReportMessageMeta["github"]>["current"] }) {
  const t = useT();
  const pr = observation.binding?.pr;
  return (
    <>
      <h5 className="rsub-title">{pr !== undefined ? t("report.github", { pr }) : "GitHub"}</h5>
      {observation.headMatch && <p className={observation.headMatch === "mismatch" ? "itag red" : "kmeta"}>{t(`report.githubHead.${observation.headMatch}`)}</p>}
      {observation.state === "not_requested" && <p className="rcheck-note">{t("report.githubNotRequested")}</p>}
      {observation.reasonCode && <p className="rcheck-note">{t("report.githubReason", { code: observation.reasonCode })}</p>}
      {observation.state === "read" && observation.checkRuns.length > 0 && (
        <div className="rrow">
          {observation.checkRuns.map((run, i) => (
            <span key={`${run.name}-${i}`} className={run.conclusion && FAILED_CONCLUSIONS.has(run.conclusion) ? "itag red" : "itag"}>
              {run.name}: {run.conclusion ?? run.status}
            </span>
          ))}
        </div>
      )}
      {observation.truncated && <p className="rcheck-note">{t("report.githubTruncated")}</p>}
      <p className="kmeta">
        {observation.state !== "read" ? t("report.checkRunsNone") : observation.checkRuns.length > 0 ? t("report.checkRunsRead") : t("report.checkRunsEmpty")}
      </p>
    </>
  );
}

/** The result of a work package task: id, status and task count, or the question it is waiting on. */
function WorkPackageCard({ workspaceId, entryId, onOpenEntry }: { workspaceId: string; entryId: string; onOpenEntry?: (entryId: string) => void }) {
  const t = useT();
  const [entry, setEntry] = useState<Entry | null>(null);
  const [version, setVersion] = useState(0);
  useEffect(() => {
    let live = true;
    getEntry(workspaceId, entryId).then((e) => live && setEntry(e), () => {});
    return () => {
      live = false;
    };
  }, [workspaceId, entryId, version]);
  useHubEvents(workspaceId, (event) => { if (event.type === "knowledge.changed" && event.entryId === entryId) setVersion((v) => v + 1); });
  const meta = entry?.workpackage;
  if (!entry || !meta) return null;
  return (
    <div className="wpcard" data-testid="wp-card">
      {onOpenEntry ? (
        <button type="button" className="kid kid-btn" onClick={() => onOpenEntry(entry.id)}>{entry.id}</button>
      ) : (
        <span className="kid">{entry.id}</span>
      )}
      <span className="stag">{t(`wp.status.${entry.status}`)}</span>
      {meta.blockedOn ? (
        <button type="button" className="itag red rlink" onClick={() => onOpenEntry?.(meta.blockedOn!)}>{t("wp.cardBlocked", { id: meta.blockedOn })}</button>
      ) : (
        <span className="kmeta">{t("wp.card", { n: meta.tasks.length })}</span>
      )}
    </div>
  );
}
