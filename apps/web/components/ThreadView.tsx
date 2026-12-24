"use client";

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { MessageMention } from "@nema/shared";
import { AccountPicker } from "@/components/AccountPicker";
import { Composer } from "@/components/Composer";
import { EntryDetailLazy } from "@/components/EntryDetailLazy";
import { MessageItem } from "@/components/MessageItem";
import { getMessage, getThreadMessages, markThreadRead, postThreadMessage } from "@/lib/hub";
import { threadUrl, mainMessageUrl } from "@/lib/threads";
import { useT } from "@/lib/i18n";
import { useAccounts } from "@/lib/useAccounts";
import { boundAccount } from "@/lib/accounts";
import type { HubEvent, Message, Thread } from "@/lib/types";
import { useFollowBottom } from "@/lib/useFollowBottom";
import { useHubEvents } from "@/lib/useHubEvents";
import { useTaskActivity } from "@/lib/useTaskActivity";
import { useStopTask } from "@/components/StopTaskButton";
import { LiveAnswer, QueuedTasks, WorkingAnnouncer, WorkingMessage } from "@/components/WorkingMessage";

export type ThreadViewProps = {
  workspaceId: string;
  threadId: string;
  active?: boolean;
  floating?: boolean;
  /** Only the header line shows; it says what the thread is doing instead of its reply count (#447). */
  strip?: boolean;
  onClose?: () => void;
  onOpenThread?: (workspaceId: string, threadId: string, messageId?: string) => void;
  onOpenMainMessage?: (workspaceId: string, message: Message) => void;
  focusMessageId?: string;
};

export function ThreadView({ workspaceId, threadId, active = true, floating = false, strip = false, onClose, onOpenThread, onOpenMainMessage, focusMessageId }: ThreadViewProps) {
  const t = useT();
  const { runningTask, queued, queueSnapshot, progress, output, startedAt, loadActive, handleTaskEvent } = useTaskActivity(workspaceId, threadId);
  const stopTask = useStopTask(workspaceId, queueSnapshot, (task) => handleTaskEvent({ type: "task.updated", task }));
  const { handleStopEvent } = stopTask;
  const root = useRef<HTMLElement>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const [thread, setThread] = useState<Thread | null>(null);
  const [anchor, setAnchor] = useState<Message | null>(null);
  const [messages, setMessages] = useState<Message[]>([]);
  const [entry, setEntry] = useState<{ id: string; history: boolean } | null>(null);
  const [quote, setQuote] = useState<Message | null>(null);
  const [loadError, setLoadError] = useState(false);
  const [jumpError, setJumpError] = useState(false);
  const [focused, setFocused] = useState(() => typeof document === "undefined" || document.hasFocus());
  const [focusVersion, setFocusVersion] = useState(0);
  const [reconnectVersion, setReconnectVersion] = useState(0);
  const [retryVersion, setRetryVersion] = useState(0);
  const [jumpVersion, setJumpVersion] = useState(0);
  const confirmedSeq = useRef(0);
  const pendingSeq = useRef(0);
  const inFlightSeq = useRef<number | null>(null);
  const eventVersion = useRef(0);
  const messageVersions = useRef(new Map<string, number>());
  const anchorVersion = useRef(0);
  const threadVersion = useRef(0);
  const pendingScroll = useRef<string | null>(focusMessageId ?? null);
  const requestedFocusTarget = useRef(focusMessageId);

  useEffect(() => {
    confirmedSeq.current = 0;
    pendingSeq.current = 0;
    inFlightSeq.current = null;
    eventVersion.current = 0;
    messageVersions.current.clear();
    anchorVersion.current = 0;
    threadVersion.current = 0;
  }, [workspaceId, threadId]);

  const load = useCallback(async () => {
    const startedAt = eventVersion.current;
    try {
      const result = await getThreadMessages(workspaceId, threadId);
      let target: Message | null = null;
      let invalidTarget = false;
      if (focusMessageId && focusMessageId !== result.anchor.id && !result.messages.some((message) => message.id === focusMessageId)) {
        try {
          target = await getMessage(workspaceId, focusMessageId);
          if (target.workspaceId !== workspaceId || target.threadId !== threadId) {
            target = null;
            invalidTarget = true;
          }
        } catch {
          target = null;
          invalidTarget = true;
        }
      }
      setThread((current) => threadVersion.current > startedAt ? current : result.thread);
      setAnchor((current) => anchorVersion.current > startedAt ? current : result.anchor);
      setMessages((current) => {
        const next = new Map(result.messages.map((message) => [message.id, message]));
        if (target) next.set(target.id, target);
        for (const message of current) {
          if ((messageVersions.current.get(message.id) ?? 0) > startedAt || !next.has(message.id)) next.set(message.id, message);
        }
        return [...next.values()].sort((a, b) => a.seq - b.seq);
      });
      if (invalidTarget) setJumpError(true);
      setLoadError(false);
    } catch {
      setLoadError(true);
    }
  }, [workspaceId, threadId, focusMessageId]);

  const onEvent = useCallback((event: HubEvent) => {
    handleTaskEvent(event);
    handleStopEvent(event);
    if (event.type === "message.created" && event.message.workspaceId === workspaceId && (event.message.threadId === threadId || event.message.id === threadId)) {
      const version = ++eventVersion.current;
      messageVersions.current.set(event.message.id, version);
      if (event.message.id === threadId) {
        anchorVersion.current = version;
        setAnchor(event.message);
      } else setMessages((current) => current.some((message) => message.id === event.message.id) ? current : [...current, event.message].sort((a, b) => a.seq - b.seq));
    } else if (event.type === "message.updated" && event.message.workspaceId === workspaceId && (event.message.threadId === threadId || event.message.id === threadId)) {
      const version = ++eventVersion.current;
      messageVersions.current.set(event.message.id, version);
      if (event.message.id === threadId) {
        anchorVersion.current = version;
        setAnchor(event.message);
      } else setMessages((current) => current.map((message) => message.id === event.message.id ? event.message : message));
    } else if (event.type === "thread.updated" && event.thread.id === threadId && event.thread.workspaceId === workspaceId) {
      threadVersion.current = ++eventVersion.current;
      setThread(event.thread);
    }
  }, [workspaceId, threadId, handleTaskEvent, handleStopEvent]);

  const resync = useCallback(() => {
    setReconnectVersion((version) => version + 1);
    void load();
    void loadActive();
  }, [load, loadActive]);
  useEffect(() => {
    // Fetch the thread after mount and when the selected target changes.
    void load();
  }, [load]);
  useEffect(() => { void loadActive(); }, [loadActive]);
  useHubEvents(workspaceId, onEvent, resync);

  useEffect(() => {
    const focus = () => { setFocused(true); setFocusVersion((version) => version + 1); };
    const blur = () => setFocused(false);
    window.addEventListener("focus", focus);
    window.addEventListener("blur", blur);
    return () => { window.removeEventListener("focus", focus); window.removeEventListener("blur", blur); };
  }, []);

  const throughSeq = useMemo(() => messages.reduce((max, message) => Math.max(max, message.seq), 0), [messages]);
  const acknowledge = useCallback(async () => {
    const through = Math.max(throughSeq, pendingSeq.current);
    pendingSeq.current = through;
    if (!thread || through === 0 || through <= confirmedSeq.current || !active || !focused || inFlightSeq.current !== null) return;
    inFlightSeq.current = through;
    try {
      await markThreadRead(workspaceId, threadId, through);
      confirmedSeq.current = Math.max(confirmedSeq.current, through);
    } catch {
      // Keep the pending sequence; a later focus or reconnect retries it.
    } finally {
      inFlightSeq.current = null;
      if (pendingSeq.current > through) setRetryVersion((version) => version + 1);
    }
  }, [thread, throughSeq, workspaceId, threadId, active, focused]);
  useEffect(() => { void acknowledge(); }, [acknowledge, focusVersion, reconnectVersion, retryVersion]);

  // The newest message, not the count: a jump can load an older one.
  const { hasNew, scrollToBottom, onScroll, followNext, startJump } = useFollowBottom(scroller, `${messages.at(-1)?.id}:${output?.length}`, output !== null);
  const scrollWithinThread = useCallback((messageId: string) => {
    const targetId = `msg-${messageId}`;
    const target = [...(root.current?.querySelectorAll<HTMLElement>("[id]") ?? [])].find((element) => element.id === targetId);
    if (target) startJump();
    target?.scrollIntoView?.({ behavior: "smooth", block: "center" });
    return Boolean(target);
  }, [startJump]);
  useLayoutEffect(() => {
    if (requestedFocusTarget.current === focusMessageId) return;
    requestedFocusTarget.current = focusMessageId;
    pendingScroll.current = focusMessageId ?? null;
  }, [focusMessageId]);
  useLayoutEffect(() => {
    const targetId = pendingScroll.current;
    if (!targetId || !scrollWithinThread(targetId)) return;
    pendingScroll.current = null;
  }, [messages, anchor, entry, focusMessageId, jumpVersion, scrollWithinThread]);

  async function send(content: string, attachmentIds: string[], mentions?: MessageMention[], quoted?: Message | null, accountId?: string | null) {
    // Same rule as the composer: a send that names no account calls the client exactly as 0.2.0 did.
    const { message } = accountId
      ? await postThreadMessage(workspaceId, threadId, content, quoted?.id, attachmentIds, mentions, accountId)
      : await postThreadMessage(workspaceId, threadId, content, quoted?.id, attachmentIds, mentions);
    followNext();
    setMessages((current) => current.some((item) => item.id === message.id) ? current : [...current, message].sort((a, b) => a.seq - b.seq));
    if (quoted) setQuote(null);
  }

  const jump = useCallback(async (messageId: string) => {
    try {
      const message = await getMessage(workspaceId, messageId);
      if (message.workspaceId !== workspaceId) { setJumpError(true); return; }
      setEntry(null);
      setJumpError(false);
      if (message.id === threadId || message.threadId === threadId) {
        if (message.id !== threadId && !messages.some((item) => item.id === message.id)) setMessages((current) => [...current, message].sort((a, b) => a.seq - b.seq));
        pendingScroll.current = message.id;
        setJumpVersion((version) => version + 1);
        return;
      }
      if (message.threadId) {
        if (onOpenThread) onOpenThread(workspaceId, message.threadId, message.id);
        else if ("nemaWindowControls" in window) window.open(threadUrl(workspaceId, message.threadId, message.id), "_blank");
        else window.location.assign(threadUrl(workspaceId, message.threadId, message.id));
        return;
      }
      if (onOpenMainMessage) onOpenMainMessage(workspaceId, message);
      else window.location.assign(mainMessageUrl(workspaceId, message.id));
    } catch {
      setJumpError(true);
    }
  }, [workspaceId, threadId, messages, onOpenThread, onOpenMainMessage]);

  const openEntry = useCallback((id: string) => setEntry({ id, history: false }), []);
  const openHistory = useCallback((id: string) => setEntry({ id, history: true }), []);
  const replaceMessage = useCallback((next: Message) => setMessages((current) => current.map((item) => item.id === next.id ? next : item)), []);
  const onThread = async (content: string, attachmentIds: string[]) => { await send(content, attachmentIds); };
  // The thread's stored choice; changing it writes a binding on the daemon's machine, not in the hub.
  const accountsState = useAccounts();
  const [threadAccount, setThreadAccount] = useState<string | null>(null);
  const threadBinding = `thread:${threadId}`;
  const storedThreadAccount = boundAccount(accountsState.bindings, threadBinding);
  const effectiveThreadAccount = threadAccount ?? storedThreadAccount;
  const state = strip ? [
    runningTask && t("chat.working"),
    queued.length > 0 && t("thread.queued", { n: queued.length }),
    thread && thread.unread > 0 && t("thread.unread", { n: thread.unread }),
  ].filter(Boolean).join(" · ") : "";
  return (
    <section ref={root} className={floating ? "thread-window" : "thread-page"} data-thread-id={threadId}>
      <header className="thread-header">
        <div><b>{thread?.title ?? "…"}</b>{state ? <span className="thread-state">{state}</span> : <span>{t("thread.replies", { n: thread?.replyCount ?? messages.length })}</span>}</div>
        <AccountPicker
          scope="thread"
          accounts={accountsState.accounts}
          value={effectiveThreadAccount}
          onChange={(next) => { setThreadAccount(next); accountsState.reload(); }}
          threadId={threadId}
          supported={accountsState.supported}
          autoRouting={accountsState.autoRouting}
        />
        {onClose && <button type="button" aria-label={t("common.close")} onClick={onClose}>×</button>}
      </header>
      {loadError && <p className="error thread-error" role="alert">{t("thread.loadFailed")} <button type="button" onClick={() => void load()}>{t("thread.retry")}</button></p>}
      {jumpError && <p className="error thread-error" role="alert">{t("thread.jumpUnavailable")}</p>}
      <div className="thread-scroll" ref={scroller} onScroll={onScroll}><div>
        {anchor && <div className="thread-anchor"><span>{t("thread.anchor")}</span><MessageItem message={anchor} onOpenEntry={openEntry} onQuote={setQuote} onEdited={setAnchor} onJump={jump} onOpenHistory={openHistory} /></div>}
        {messages.map((message) => <MessageItem key={message.id} message={message} onOpenEntry={openEntry} onQuote={setQuote} onEdited={replaceMessage} onJump={jump} onOpenHistory={openHistory} />)}
        {output !== null && <LiveAnswer text={output} />}
        {hasNew && <button type="button" className="stream-new" onClick={scrollToBottom}>{t("chat.newMessages")}</button>}
      </div></div>
      <WorkingAnnouncer runningId={runningTask?.id ?? null} queued={queued} />
      {(runningTask || queued.length > 0) && <div className="thread-activity">
        {runningTask && <WorkingMessage progress={progress} stopTask={stopTask} taskId={runningTask.id} startedAt={startedAt} continued={output !== null} />}
        <QueuedTasks tasks={queued} messages={anchor ? [anchor, ...messages] : messages} stopTask={stopTask} />
      </div>}
      <Composer workspaceId={workspaceId} threadId={threadId} onSend={(content, attachmentIds, mentions, accountId) => send(content, attachmentIds, mentions, quote, accountId)} quote={quote} onClearQuote={() => setQuote(null)} onThread={onThread} threadMode disabled={loadError || !thread} />
      {entry && <div className="thread-entry"><EntryDetailLazy key={`${entry.id}:${entry.history}`} workspaceId={workspaceId} entryId={entry.id} onClose={() => setEntry(null)} onOpenEntry={openEntry} onJumpToMessage={(id) => void jump(id)} initialTab={entry.history ? "history" : "content"} /></div>}
    </section>
  );
}
