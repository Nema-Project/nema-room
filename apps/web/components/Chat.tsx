"use client";

import { forwardRef, useCallback, useEffect, useImperativeHandle, useLayoutEffect, useRef, useState } from "react";
import { ARCHITECTURE_DIAGRAM_MARKER, NOTICE, readSystemNotice, type MessageMention } from "@nema/shared";
import { Composer } from "@/components/Composer";
import { AgentAvatar, MessageItem, messageRoleLabel } from "@/components/MessageItem";
import { formatDay, formatTime } from "@/lib/format";
import { createThread, getMessage, listMessages, listThreads, postMessage, searchMessages } from "@/lib/hub";
import { useLocale, useT } from "@/lib/i18n";
import type { HubEvent, Message, Task, Thread } from "@/lib/types";
import { useTaskActivity } from "@/lib/useTaskActivity";
import { StopTaskButton, useStopTask } from "@/components/StopTaskButton";
import { WorkingAnnouncer, WorkingMessage } from "@/components/WorkingMessage";

export type ChatHandle = {
  scrollToMessage: (messageId: string) => void;
  showMessage: (message: Message) => void;
  /** The page owns the single SSE subscription and forwards events here. */
  handleEvent: (e: HubEvent) => void;
  /** Refetch after the stream reconnected (events in between were lost). */
  resync: () => void;
};

type Props = {
  workspaceId: string;
  connected?: boolean;
  /** Opens an entry in the knowledge column (a report's entry ids). */
  onOpenEntry?: (entryId: string) => void;
  onOpenThread?: (threadId: string, messageId?: string) => void;
  onOpenHistory?: (entryId: string) => void;
  searchOpen?: boolean;
  onSearchClose?: () => void;
};

function Snippet({ content, q }: { content: string; q: string }) {
  const needle = q.trim();
  const at = content.toLowerCase().indexOf(needle.toLowerCase());
  if (at < 0 || needle === "") return <>{content}</>;
  const start = Math.max(0, at - 40);
  const end = Math.min(content.length, at + needle.length + 40);
  return (
    <>
      {content.slice(start, at)}
      <mark>{content.slice(at, at + needle.length)}</mark>
      {content.slice(at + needle.length, end)}
    </>
  );
}

/** Pixels from the end of the stream that still count as "at the bottom". */
const BOTTOM_SLACK = 80;

const dayKey = (iso: string) => {
  const d = new Date(iso);
  return `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`;
};

function merge(list: Message[], m: Message): Message[] {
  return list.some((x) => x.id === m.id) ? list : [...list, m];
}

export const Chat = forwardRef<ChatHandle, Props>(function Chat({ workspaceId, connected = true, onOpenEntry, onOpenThread, onOpenHistory, searchOpen = false, onSearchClose }, ref) {
  const t = useT();
  const [locale] = useLocale();
  const [messages, setMessages] = useState<Message[]>([]);
  const [threads, setThreads] = useState<Map<string, Thread>>(new Map());
  const [error, setError] = useState<string | null>(null);
  const { runningTask, progress, startedAt, loadActive, handleTaskEvent } = useTaskActivity(workspaceId, null);
  /** A queued task the hub reports as waiting, with its reason; cleared once the task runs or finishes. */
  const [waitingTask, setWaitingTask] = useState<{ id: string; reason: NonNullable<Task["waitingReason"]> } | null>(null);
  const clearWaiting = (id: string) => setWaitingTask((cur) => (cur?.id === id ? null : cur));
  const stopTask = useStopTask(workspaceId, (task) => {
    handleTaskEvent({ type: "task.updated", task });
    clearWaiting(task.id);
  });
  const { handleStopEvent } = stopTask;
  const [indexing, setIndexing] = useState<{ repoId: string; label: string }[]>([]);
  const [quote, setQuote] = useState<Message | null>(null);
  const [query, setQuery] = useState("");
  const [hits, setHits] = useState<Message[] | null>(null);
  const [openHit, setOpenHit] = useState<string | null>(null);
  const stream = useRef<HTMLDivElement>(null);
  const searchInput = useRef<HTMLInputElement>(null);
  const indexVersion = useRef(0);
  const messageVersion = useRef(0);
  const messageVersions = useRef(new Map<string, number>());
  const threadVersion = useRef(0);
  const threadVersions = useRef(new Map<string, number>());
  const pendingJump = useRef<string | null>(null);
  const [jumpTick, setJumpTick] = useState(0);
  const [loaded, setLoaded] = useState(false);
  /** Set once the first activity lookup settles, even when it fails, so the guidance never flashes over indexing (#401). */
  const [activitySettled, setActivitySettled] = useState(false);
  const [fill, setFill] = useState<{ text: string; n: number } | undefined>(undefined);
  /** Whether the stream was within BOTTOM_SLACK of its end at the last scroll; only then does new content pull it down. */
  const atBottom = useRef(true);
  /** Set when the user sends a message, which always scrolls to the end. */
  const forceBottom = useRef(false);
  const [hasNew, setHasNew] = useState(false);

  const load = useCallback(async () => {
    const startedAt = messageVersion.current;
    try {
      const list = (await listMessages(workspaceId)).filter((message) => message.threadId == null);
      setMessages((cur) => {
        const next = new Map(list.map((message) => [message.id, message]));
        for (const message of cur) {
          if ((messageVersions.current.get(message.id) ?? 0) > startedAt || !next.has(message.id)) next.set(message.id, message);
        }
        return [...next.values()].sort((a, b) => a.seq - b.seq);
      });
      setLoaded(true);
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }, [workspaceId]);


  const loadThreads = useCallback(async () => {
    const startedAt = threadVersion.current;
    try {
      const list = await listThreads(workspaceId);
      setThreads((current) => {
        const next = new Map(list.map((thread) => [thread.id, thread]));
        for (const [id, version] of threadVersions.current) {
          if (version > startedAt) {
            const newer = current.get(id);
            if (newer) next.set(id, newer);
          }
        }
        return next;
      });
    } catch {
      /* retain rows already on screen */
    }
  }, [workspaceId]);

  const loadActivity = useCallback(async () => {
    const indexMine = ++indexVersion.current;
    try {
      const snapshot = await loadActive();
      if (snapshot && indexMine === indexVersion.current) setIndexing(snapshot.indexing ?? []);
    } finally {
      setActivitySettled(true);
    }
  }, [loadActive]);

  useEffect(() => {
    // Fetches seed component state from the hub after mount.
    void load();
    void loadActivity();
    void loadThreads();
  }, [load, loadActivity, loadThreads]);

  const scrollToMessage = (id: string) => {
    const element = [...(stream.current?.querySelectorAll<HTMLElement>("[id]") ?? [])].find((item) => item.id === `msg-${id}`);
    element?.scrollIntoView?.({ behavior: "smooth", block: "center" });
  };
  const hasMessage = (id: string) => [...(stream.current?.querySelectorAll<HTMLElement>("[id]") ?? [])].some((item) => item.id === `msg-${id}`);
  const showMessage = useCallback((message: Message) => {
    if (message.workspaceId !== workspaceId || message.threadId != null) return;
    setMessages((current) => merge(current, message));
    pendingJump.current = message.id;
    setJumpTick((tick) => tick + 1);
  }, [workspaceId]);

  useImperativeHandle(
    ref,
    () => ({
      scrollToMessage,
      showMessage,
      handleEvent(e) {
        handleTaskEvent(e);
        handleStopEvent(e);
        if (e.type === "message.created" && e.message.workspaceId === workspaceId) {
          if (e.message.threadId == null) {
            messageVersions.current.set(e.message.id, ++messageVersion.current);
            setMessages((l) => merge(l, e.message));
          }
        } else if (e.type === "message.updated" && e.message.workspaceId === workspaceId) {
          if (e.message.threadId == null) {
            messageVersions.current.set(e.message.id, ++messageVersion.current);
            setMessages((l) => l.map((x) => (x.id === e.message.id ? e.message : x)));
          }
        } else if (e.type === "task.updated" && e.task.workspaceId === workspaceId) {
          // The running indicator (and a requeue clearing it) is handled by useTaskActivity above;
          // this only tracks the waiting row (D-6).
          if (e.task.status === "queued" && e.task.waitingReason && e.task.threadId == null) {
            // A queued task with a reason waits for a daemon; one with no reason is about to run.
            const reason = e.task.waitingReason;
            setWaitingTask({ id: e.task.id, reason });
          } else {
            // Running or terminal (done/failed) clears the waiting row, even for a task that never ran —
            // a prompt-build failure, for one, finishes a task that was only queued.
            clearWaiting(e.task.id);
          }
        } else if (e.type === "repo.index") {
          indexVersion.current++;
          setIndexing((cur) =>
            e.status === "running"
              ? cur.some((row) => row.repoId === e.repoId) ? cur : [...cur, { repoId: e.repoId, label: e.label }]
              : cur.filter((row) => row.repoId !== e.repoId),
          );
        } else if (e.type === "thread.updated" && e.thread.workspaceId === workspaceId) {
          threadVersions.current.set(e.thread.id, ++threadVersion.current);
          setThreads((current) => new Map(current).set(e.thread.id, e.thread));
        }
      },
      resync: () => {
        void load();
        void loadActivity();
        void loadThreads();
      },
    }),
    [workspaceId, load, loadActivity, loadThreads, showMessage, handleTaskEvent, handleStopEvent],
  );

  const runningMessage = runningTask ? messages.find((m) => m.id === runningTask.messageId) : undefined;
  // The hub marks the diagram task's system message with its notice code (#299 batch 2); the bar label depends on it.
  // A message stored before the notice change has no notice metadata (D3): it keeps the previous text match, so a
  // diagram task that started before the upgrade keeps its label while it is still running.
  const runningNotice = readSystemNotice(runningMessage?.meta);
  const drawingDiagram =
    runningMessage?.role === "system" &&
    (runningNotice?.code === NOTICE.systemTaskDiagram ||
      (runningNotice === undefined && runningMessage.content.includes(ARCHITECTURE_DIAGRAM_MARKER)));

  const scrollToBottom = useCallback(() => {
    const el = stream.current;
    if (el) el.scrollTop = el.scrollHeight;
    atBottom.current = true;
    setHasNew(false);
  }, []);

  useLayoutEffect(() => {
    if (atBottom.current || forceBottom.current) {
      forceBottom.current = false;
      scrollToBottom();
    } else setHasNew(true);
  }, [messages.length, runningTask, progress, indexing, scrollToBottom]);

  function onStreamScroll() {
    const el = stream.current;
    if (!el) return;
    atBottom.current = el.scrollHeight - el.scrollTop - el.clientHeight < BOTTOM_SLACK;
    if (atBottom.current) setHasNew(false);
  }

  useLayoutEffect(() => {
    const id = pendingJump.current;
    if (!id) return;
    scrollToMessage(id);
    pendingJump.current = null;
  }, [messages, jumpTick]);

  async function send(content: string, attachmentIds: string[], mentions?: MessageMention[], quoted?: Message | null, accountId?: string | null) {
    const { message } = accountId
      ? await postMessage(workspaceId, content, quoted?.id, attachmentIds, mentions, accountId)
      : await postMessage(workspaceId, content, quoted?.id, attachmentIds, mentions);
    forceBottom.current = true;
    setMessages((l) => merge(l, message));
    if (quoted) setQuote(null);
  }

  useEffect(() => {
    if (searchOpen) searchInput.current?.focus();
  }, [searchOpen]);

  async function search() {
    const term = query.trim();
    if (!term) {
      setHits(null);
      return;
    }
    setHits(await searchMessages(workspaceId, term));
  }

  async function jumpToMessage(id: string) {
    if (hasMessage(id)) { scrollToMessage(id); return; }
    try {
      const message = await getMessage(workspaceId, id);
      if (message.threadId) onOpenThread?.(message.threadId, message.id);
      else showMessage(message);
    } catch { /* a deleted source can no longer be opened */ }
  }

  async function createThreadFromComposer(content: string, attachmentIds: string[], mentions?: MessageMention[], accountId?: string | null) {
    const result = accountId
      ? await createThread(workspaceId, content, quote?.id, attachmentIds, mentions, accountId)
      : await createThread(workspaceId, content, quote?.id, attachmentIds, mentions);
    setMessages((cur) => merge(cur, result.message));
    setThreads((cur) => new Map(cur).set(result.thread.id, result.thread));
    setQuote(null);
    onOpenThread?.(result.thread.id);
  }

  return (
    <>
      {!connected && (
        <div className="offline" role="status">
          {t("chat.offline")}
        </div>
      )}
      {searchOpen && <div className="search">
        <input
          ref={searchInput}
          placeholder={t("chat.search")}
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") void search();
            if (e.key === "Escape") onSearchClose?.();
          }}
        />
        {hits && hits.length === 0 && <p>{t("chat.noResults")}</p>}
        {hits?.map((hit) => (
          <div key={hit.id} className="search-hit">
            <button
              type="button"
              className="search-hit-open"
              onClick={() => {
                if (hasMessage(hit.id)) scrollToMessage(hit.id);
                else { setOpenHit((cur) => (cur === hit.id ? null : hit.id)); void jumpToMessage(hit.id); }
              }}
            >
              <span>{messageRoleLabel(t, hit.role)}</span>
              <time>{formatTime(new Date(hit.createdAt), locale)}</time>
              {openHit === hit.id ? hit.content : <Snippet content={hit.content} q={query} />}
            </button>
            <button type="button" onClick={() => setQuote(hit)}>{t("chat.quote")}</button>
          </div>
        ))}
      </div>}
      <WorkingAnnouncer running={runningTask !== null} />
      <div className="stream" ref={stream} onScroll={onStreamScroll}>
        {loaded && activitySettled && messages.length === 0 && !runningTask && !waitingTask && indexing.length === 0 && (
          <section className="chat-empty" aria-labelledby="chat-empty-title">
            <div id="chat-empty-title" className="chat-empty-title">
              {t("chat.empty.title")}{" "}
              <details className="help-tip">
                <summary aria-label={t("chat.empty.more")}>?</summary>
                <p>{t("chat.empty.help")}</p>
              </details>
            </div>
            <div className="chat-examples" role="group" aria-label={t("chat.empty.examples")}>
              {(["example1", "example2", "example3"] as const).map((k) => (
                <button key={k} type="button" onClick={() => setFill((f) => ({ text: t(`chat.empty.${k}`), n: (f?.n ?? 0) + 1 }))}>{t(`chat.empty.${k}`)}</button>
              ))}
            </div>
            <p className="chat-empty-hint">{t("chat.empty.hint")}</p>
          </section>
        )}
        {messages.map((m, index) => {
          const key = dayKey(m.createdAt);
          const divider = index === 0 || key !== dayKey(messages[index - 1]!.createdAt);
          return (
            <div key={m.id}>
              {divider && <div className="day">{formatDay(new Date(m.createdAt), locale)}</div>}
              <MessageItem
                message={m}
                onOpenEntry={onOpenEntry}
                onQuote={setQuote}
                onEdited={(message) => setMessages((l) => l.map((x) => (x.id === message.id ? message : x)))}
                onJump={jumpToMessage}
                onOpenHistory={onOpenHistory}
              />
              {threads.has(m.id) && <button type="button" className="thread-row" onClick={() => onOpenThread?.(m.id)}><b>{threads.get(m.id)!.title}</b><span>{t("thread.replyCount", { n: threads.get(m.id)!.replyCount })}</span>{threads.get(m.id)!.unread > 0 && <strong>{threads.get(m.id)!.unread}</strong>}<time>{threads.get(m.id)!.lastReplyAt ? formatTime(new Date(threads.get(m.id)!.lastReplyAt!), locale) : ""}</time></button>}
            </div>
          );
        })}
        {indexing.map((row) => (
          <div className="msg" key={row.repoId}>
            <AgentAvatar />
            <div>
              <div className="who">Nema</div>
              <div className="working">
                <span className="bar2" />
                {t("chat.indexing", { label: row.label })}
              </div>
            </div>
          </div>
        ))}
        {runningTask && <WorkingMessage progress={progress} drawingDiagram={drawingDiagram} stopTask={stopTask} taskId={runningTask.id} startedAt={startedAt} />}
        {waitingTask && !runningTask && (
          <div className="msg">
            <AgentAvatar />
            <div>
              <div className="who">Nema</div>
              <div className="working" role="status">
                {waitingTask.reason.kind === "no-daemon-online"
                  ? t("chat.waitingNoDaemon")
                  : waitingTask.reason.kind === "no-member-daemon"
                    ? t("chat.waitingNoMemberDaemon", { n: waitingTask.reason.onlineDaemons })
                    : t("chat.waitingRepoNotHeld", { repos: waitingTask.reason.missingRepos.join(", ") })}
                <StopTaskButton stopTask={stopTask} taskId={waitingTask.id} queued />
              </div>
            </div>
          </div>
        )}
        {hasNew && (
          <button type="button" className="stream-new" onClick={scrollToBottom}>
            {t("chat.newMessages")}
          </button>
        )}
      </div>
      {error && (
        <p className="error banner" role="alert">
          {t("common.error", { message: error })}
        </p>
      )}
      <Composer workspaceId={workspaceId} onSend={(content, attachmentIds, mentions, accountId) => send(content, attachmentIds, mentions, quote, accountId)} onThread={createThreadFromComposer} quote={quote} onClearQuote={() => setQuote(null)} fill={fill} />
    </>
  );
});
