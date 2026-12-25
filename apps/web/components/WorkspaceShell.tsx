"use client";

import dynamic from "next/dynamic";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent, type PointerEvent } from "react";
import { Chat, type ChatHandle } from "@/components/Chat";
import { EntryDetailLazy } from "@/components/EntryDetailLazy";
import { KnowledgePanel } from "@/components/KnowledgePanel";
import { Sidebar } from "@/components/Sidebar";
import { useThreadWindows } from "@/components/ThreadWindowsProvider";
import type { SettingsTab } from "@/components/AppSettings";
import { AgentReadinessBanner } from "@/components/AgentReadinessBanner";
import { AgentReadinessCard, daemonStartCommand } from "@/components/AgentReadinessCard";

const AppSettings = dynamic(() => import("@/components/AppSettings").then((mod) => mod.AppSettings));
const WorkspaceSettings = dynamic(() => import("@/components/WorkspaceSettings").then((mod) => mod.WorkspaceSettings));
import { HubError, LOCAL_HUB_MODE, archiveWorkspace, createWorkspace, deleteWorkspace, getDaemonStatus, getHubVersion, getMessage, hubUrl, listWorkspaces } from "@/lib/hub";
import { AgentReadinessHintContext } from "@/lib/agentReadinessHint";
import { useAgentReadiness } from "@/lib/useAgentReadiness";
import { clearDrafts } from "@/lib/drafts";
import { mainMessageUrl, openThread } from "@/lib/threads";
import { useT } from "@/lib/i18n";
import type { HubEvent, Workspace, WorkspaceView } from "@/lib/types";
import type { DaemonStatusSnapshot } from "@nema/shared";
import { useHubEvents } from "@/lib/useHubEvents";

const SELECTED_KEY = "nema.workspace";
const ROOM_COOKIE = "nema_workspace";
const ROOM_ID = /^ws_[A-Za-z0-9_-]{1,32}$/;
const ROOM_COOKIE_MAX_AGE = 60 * 60 * 24 * 365;
const KNOW_WIDTH_KEY = "nema.knowWidth";
const KNOW_COLLAPSED_KEY = "nema.knowCollapsed";
const SIDE_WIDTH_KEY = "nema.sideWidth";
const SIDE_COLLAPSED_KEY = "nema.sideCollapsed";
const STATUS_POLL_MS = 15_000;
const SIDE_DEFAULT = 232;
const KNOW_DEFAULT = 380;
const SNAP = 160;
const RAIL = 12;
// The narrowest chat a column resize may leave; the 900-1199px value matches globals.css.
const chatMin = (frameW: number) => (frameW >= 900 && frameW < 1200 ? 360 : 280);
const MAIN_MESSAGE_PATH = /^\/w\/(ws_[A-Za-z0-9_-]{1,32})$/;
const MAIN_MESSAGE_WORKSPACE_ID = /^ws_[A-Za-z0-9_-]{1,32}$/;
const MAIN_MESSAGE_ID = /^m_[A-Za-z0-9_-]{1,32}$/;
// Below this width the chat fills the window and both side columns become drawers (#400); matches globals.css.
const NARROW_QUERY = "(max-width: 899px)";

type Col = "side" | "know";

function readWidth(key: string) {
  const n = Number(localStorage.getItem(key));
  return Number.isFinite(n) && n > 0 ? n : null;
}

function writeFlag(key: string, on: boolean) {
  try {
    if (on) localStorage.setItem(key, "1");
    else localStorage.removeItem(key);
  } catch {
    /* storage unavailable */
  }
}

function readRememberedWorkspace(): string | null {
  try {
    const id = localStorage.getItem(SELECTED_KEY);
    return id && ROOM_ID.test(id) ? id : null;
  } catch {
    return null;
  }
}

function rememberWorkspace(id: string) {
  if (!ROOM_ID.test(id)) return;
  try { localStorage.setItem(SELECTED_KEY, id); } catch { /* storage unavailable */ }
  try { document.cookie = `${ROOM_COOKIE}=${id}; Path=/; SameSite=Strict; Max-Age=${ROOM_COOKIE_MAX_AGE}`; } catch { /* cookie unavailable */ }
}

function forgetWorkspace() {
  try { localStorage.removeItem(SELECTED_KEY); } catch { /* storage unavailable */ }
  try { document.cookie = `${ROOM_COOKIE}=; Path=/; SameSite=Strict; Max-Age=0`; } catch { /* cookie unavailable */ }
}

function writeWidth(key: string, width: number) {
  try {
    localStorage.setItem(key, String(width));
  } catch {
    /* storage unavailable */
  }
}

function mainMessageTarget(hash: string, pathname: string, search: string, roomId: string | null): { workspaceId: string; messageId: string } | null {
  if (!roomId || search || /[\r\n\0]/.test(hash)) return null;
  const path = MAIN_MESSAGE_PATH.exec(pathname);
  if (!path || path[1] !== roomId || !hash.startsWith("#")) return null;
  const pairs = [...new URLSearchParams(hash.slice(1)).entries()];
  if (pairs.length !== 2 || pairs.filter(([key]) => key === "workspace").length !== 1 || pairs.filter(([key]) => key === "message").length !== 1) return null;
  const params = new URLSearchParams(hash.slice(1));
  const workspaceId = params.get("workspace");
  const messageId = params.get("message");
  if (!workspaceId || !MAIN_MESSAGE_WORKSPACE_ID.test(workspaceId) || workspaceId !== roomId || workspaceId !== path[1] || !messageId || !MAIN_MESSAGE_ID.test(messageId)) return null;
  return { workspaceId, messageId };
}

/** The status channel's view of the current daemon connection, as `useAgentReadiness` takes it (#302). */
function snapshotOf(s: { connected: boolean; daemonId?: string | null; connectionId?: string | null }): DaemonStatusSnapshot {
  return s.connected
    ? { connected: true, daemonId: s.daemonId ?? null, connectionId: s.connectionId ?? null }
    : { connected: false, daemonId: null, connectionId: null };
}

function SearchMark() {
  return (
    <svg className="mark" width="14" height="14" viewBox="0 0 12 12" aria-hidden="true">
      <circle className="line" cx="5" cy="5" r="3.2" />
      <path className="line" d="m7.4 7.4 2.8 2.8" />
    </svg>
  );
}

function SettingsMark() {
  return (
    <svg className="mark" width="12" height="12" viewBox="0 0 12 12" aria-hidden="true">
      <path className="line" d="M1 3h10M1 6h10M1 9h10" />
      <rect x="2" y="2" width="2" height="2" />
      <rect x="7" y="5" width="2" height="2" />
      <rect x="4" y="8" width="2" height="2" />
    </svg>
  );
}

function PanelMark({ side }: { side: Col }) {
  return (
    <svg className="mark" width="14" height="14" viewBox="0 0 12 12" aria-hidden="true">
      <rect className="line" x="1.5" y="2" width="9" height="8" />
      <path className="line" d={side === "side" ? "M4.5 2v8" : "M7.5 2v8"} />
    </svg>
  );
}

function Chevron({ dir }: { dir: "left" | "right" }) {
  return (
    <svg className="mark" width="12" height="12" viewBox="0 0 12 12" aria-hidden="true">
      <path className="line" d={dir === "left" ? "M7.5 2.5 4.5 6 7.5 9.5" : "M4.5 2.5 7.5 6 4.5 9.5"} />
    </svg>
  );
}

/** Shared by `/` (routeId null: falls back to the stored/first workspace and redirects) and `/w/[id]`. */
export function WorkspaceShell({ routeId }: { routeId: string | null }) {
  const t = useT();
  const router = useRouter();
  const chat = useRef<ChatHandle>(null);
  const threadWindows = useThreadWindows();
  const [workspaces, setWorkspaces] = useState<WorkspaceView[] | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [connected, setConnected] = useState(false);
  // Which daemon connection is current (#302). Set from the same snapshots and events as `connected`; a failed
  // snapshot (for example a remote non-administrator's 403) keeps what the events said instead of inventing one.
  const [daemonStatus, setDaemonStatus] = useState<DaemonStatusSnapshot | null>(null);
  const [hubVersion, setHubVersion] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [hubFault, setHubFault] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [searchOpen, setSearchOpen] = useState(false);
  const [appSettingsOpen, setAppSettingsOpen] = useState(false);
  const [appSettingsTab, setAppSettingsTab] = useState<SettingsTab>("model");
  const appSettingsButtonRef = useRef<HTMLButtonElement>(null);
  const [openState, setOpenState] = useState<{ roomId: string | null; entryId: string | null; tab?: "content" | "history" }>({ roomId: null, entryId: null });
  const [knowWidth, setKnowWidth] = useState<number | null>(null);
  const [knowCollapsed, setKnowCollapsed] = useState(false);
  const [sideWidth, setSideWidth] = useState<number | null>(null);
  const [sideCollapsed, setSideCollapsed] = useState(false);
  const colDrag = useRef<{ col: Col; startX: number; startW: number; collapsed: boolean } | null>(null);
  const [dragging, setDragging] = useState<Col | null>(null);
  const [frameWidth, setFrameWidth] = useState(0);
  const [panelTick, setPanelTick] = useState(0);
  const [detailTick, setDetailTick] = useState(0);
  const openEntryRef = useRef<string | null>(null);
  const mainMessageRequest = useRef(0);
  const [narrow, setNarrow] = useState(false);
  const [drawer, setDrawer] = useState<Col | null>(null);
  const drawerReturn = useRef<HTMLElement | null>(null);

  useEffect(() => {
    const mq = typeof window.matchMedia === "function" ? window.matchMedia(NARROW_QUERY) : null;
    if (!mq) return;
    const sync = () => {
      setNarrow(mq.matches);
      if (mq.matches) return;
      setDrawer(null);
      drawerReturn.current = null;
    };
    sync();
    mq.addEventListener("change", sync);
    return () => mq.removeEventListener("change", sync);
  }, []);

  // A drawer is a modal dialog: focus moves into it, and closing returns focus to whatever opened it.
  const showDrawer = useCallback((col: Col) => {
    drawerReturn.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    setDrawer(col);
  }, []);
  const closeDrawer = useCallback(() => {
    setDrawer(null);
    const back = drawerReturn.current;
    drawerReturn.current = null;
    if (back) queueMicrotask(() => back.focus());
  }, []);
  function onDrawerKeyDown(e: KeyboardEvent<HTMLDivElement>) {
    // Fields, menus and confirmations inside the drawer use Escape for themselves first.
    if (e.key !== "Escape" || !drawer || (e.target as HTMLElement).closest("input, textarea, .menu, .confirm")) return;
    e.preventDefault();
    closeDrawer();
  }

  const refresh = useCallback(async () => {
    try {
      setWorkspaces(await listWorkspaces());
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }, []);

  useEffect(() => {
    if (routeId !== null) return;
    const remembered = readRememberedWorkspace();
    if (!remembered) return;
    if (workspaces && !workspaces.some((workspace) => workspace.id === remembered && !workspace.archived)) {
      forgetWorkspace();
      return;
    }
    rememberWorkspace(remembered);
    router.replace(`/w/${encodeURIComponent(remembered)}`);
  }, [routeId, router, workspaces]);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- fetch on mount: state is set once the request resolves
    void refresh();
    try {
      // Stored layout is read after hydration so the server and first client render agree.
      setSelectedId(localStorage.getItem(SELECTED_KEY));
      setKnowWidth(readWidth(KNOW_WIDTH_KEY));
      setKnowCollapsed(localStorage.getItem(KNOW_COLLAPSED_KEY) === "1");
      setSideWidth(readWidth(SIDE_WIDTH_KEY));
      setSideCollapsed(localStorage.getItem(SIDE_COLLAPSED_KEY) === "1");
    } catch {
      /* storage unavailable */
    }
  }, [refresh]);

  // Fall back to the first workspace when nothing (valid) is selected.
  const active = workspaces?.filter((w) => !w.archived) ?? [];
  const wanted = routeId ?? selectedId;
  const current = active.find((w) => w.id === wanted) ?? (routeId ? null : active[0] ?? null);

  useEffect(() => {
    if (current?.id) rememberWorkspace(current.id);
  }, [current?.id]);

  // `/` has no workspace of its own: move to the canonical room URL once one is known.
  // An archived or missing room is not opened; go to the next active workspace.
  useEffect(() => {
    if (!workspaces) return;
    if (routeId === null) {
      if (current) router.replace(`/w/${encodeURIComponent(current.id)}`);
      return;
    }
    if (!current) {
      const next = workspaces.find((w) => !w.archived);
      if (next) rememberWorkspace(next.id);
      else forgetWorkspace();
      router.replace(next ? `/w/${encodeURIComponent(next.id)}` : "/");
    }
  }, [workspaces, routeId, current, router]);

  const applyStatus = useCallback((s: { connected: boolean; daemonId?: string | null; connectionId?: string | null }) => {
    setConnected(s.connected);
    setDaemonStatus(snapshotOf(s));
  }, []);

  // HTTP status reads are snapshots from when the request started: one that settles after a
  // `daemon.status` event, or after a newer read has applied, must not move the shell back to
  // the connection it captured (the readiness state keyed to the newer connection would be
  // hidden, and its next answer rejected, until a later poll repaired the status). Ordering is
  // by sequence counters, not clocks: only the newest issued read may settle the connection
  // status, on success or failure alike, so a stale failure cannot mark a live connection
  // disconnected and a stale success cannot resurrect a dead one.
  const statusEventSeq = useRef(0);
  const httpStatusIssued = useRef(0);
  const applyHttpStatus = useCallback((s: { connected: boolean; daemonId?: string | null; connectionId?: string | null }, seq: number, eventSeqAtIssue: number) => {
    if (statusEventSeq.current !== eventSeqAtIssue) return;
    if (seq !== httpStatusIssued.current) return;
    applyStatus(s);
  }, [applyStatus]);
  const readHttpStatus = useCallback(() => {
    const seq = ++httpStatusIssued.current;
    const eventSeqAtIssue = statusEventSeq.current;
    void getDaemonStatus().then(
      (s) => applyHttpStatus(s, seq, eventSeqAtIssue),
      () => { if (statusEventSeq.current === eventSeqAtIssue && seq === httpStatusIssued.current) setConnected(false); },
    );
  }, [applyHttpStatus]);

  // One readiness state for the page (#302): the empty-home card, the workspace banner and the Composer hint.
  const readiness = useAgentReadiness(daemonStatus);
  const readinessHint = useMemo(() => ({ overall: readiness.overall, firstReadyDone: readiness.firstReadyDone }), [readiness.overall, readiness.firstReadyDone]);

  useEffect(() => {
    // Only the start command on the empty page needs it; without it the command names the installed `nema`.
    if (LOCAL_HUB_MODE) return;
    let live = true;
    void getHubVersion().then((v) => { if (live && typeof v?.version === "string") setHubVersion(v.version); }, () => undefined);
    return () => { live = false; };
  }, []);

  useEffect(() => {
    const poll = () => {
      readHttpStatus();
      void refresh(); // badges of workspaces other than the streamed one would otherwise go stale
    };
    const id = setInterval(poll, STATUS_POLL_MS);
    readHttpStatus();
    return () => clearInterval(id);
  }, [refresh, readHttpStatus]);

  // A different room never keeps the previous room's entry open: an entry opened in another room does not count.
  const roomId = current?.id ?? null;
  const openEntry = openState.roomId === roomId ? openState.entryId : null;
  const foldThreads = threadWindows.fold; // what opens in the column, from anywhere, must not open behind a thread (#446)
  const setOpenEntry = useCallback((entryId: string | null) => { foldThreads(); setOpenState({ roomId, entryId }); }, [roomId, foldThreads]);
  // Also when the drawer's content is replaced: the control that had focus is gone, and Escape needs focus inside.
  useEffect(() => {
    const column = drawer && document.querySelector<HTMLElement>(drawer === "side" ? ".side-col" : ".know-col");
    if (column && !column.contains(document.activeElement)) column.focus();
  }, [drawer, openEntry, settingsOpen]);
  const setOpenHistory = useCallback((entryId: string) => { foldThreads(); setOpenState({ roomId, entryId, tab: "history" }); }, [roomId, foldThreads]);
  useEffect(() => {
    openEntryRef.current = openEntry;
  }, [openEntry]);

  const resync = useCallback(() => {
    chat.current?.resync();
    setPanelTick((n) => n + 1);
    setDetailTick((n) => n + 1);
    readHttpStatus();
    void refresh();
  }, [refresh, readHttpStatus]);

  useHubEvents(
    current?.id ?? null,
    useCallback(
      (e: HubEvent) => {
        if (e.type === "daemon.status") { statusEventSeq.current += 1; applyStatus(e); }
        else if (e.type === "knowledge.changed") {
          void refresh();
          setPanelTick((n) => n + 1);
          if (e.entryId === openEntryRef.current) setDetailTick((n) => n + 1);
        } else if (e.type === "task.updated" && (e.task.status === "done" || e.task.status === "failed")) {
          // isNew is computed against the latest done task, so entries written mid-task only get their tag now.
          // The open entry is not touched: its content changes arrive as knowledge.changed, and bumping the
          // detail here would show a false "entry changed elsewhere" notice while the user edits it.
          setPanelTick((n) => n + 1);
        } else if (e.type === "thread.updated") {
          void refresh();
        }
        chat.current?.handleEvent(e);
      },
      [refresh, applyStatus],
    ),
    resync,
  );

  const select = useCallback((id: string) => {
    if (id !== current?.id) router.push(`/w/${encodeURIComponent(id)}`);
    setSelectedId(id);
    setSettingsOpen(false);
    setSearchOpen(false);
    setAppSettingsOpen(false);
    closeDrawer();
    try {
      localStorage.setItem(SELECTED_KEY, id);
    } catch {
      /* storage unavailable */
    }
  }, [current?.id, router, closeDrawer]);

  const openTargetThread = useCallback((workspaceId: string, threadId: string, messageId?: string) => {
    // Settings and drawers cover thread windows; the thread takes focus, not the button that opened the drawer.
    drawerReturn.current = null;
    closeDrawer();
    setAppSettingsOpen(false);
    if (workspaceId !== current?.id) select(workspaceId);
    openThread(workspaceId, threadId, threadWindows, messageId);
  }, [current?.id, select, threadWindows, closeDrawer]);
  const openMainMessage = useCallback((workspaceId: string, message: import("@/lib/types").Message) => {
    if (workspaceId === current?.id) {
      chat.current?.showMessage(message);
      return;
    }
    setSelectedId(workspaceId);
    setSettingsOpen(false);
    setAppSettingsOpen(false);
    try { localStorage.setItem(SELECTED_KEY, workspaceId); } catch { /* storage unavailable */ }
    router.push(mainMessageUrl(workspaceId, message.id));
  }, [current?.id, router]);
  useEffect(() => threadWindows.registerMainMessageHandler(openMainMessage), [threadWindows, openMainMessage]);
  const jumpToMessage = useCallback(async (id: string) => {
    if (!current) return;
    try {
      const message = await getMessage(current.id, id);
      if (message.threadId) openTargetThread(message.workspaceId, message.threadId, message.id);
      else chat.current?.showMessage(message);
    } catch {
      // Existing shell callers may ask to scroll an already mounted message without resolver data.
      chat.current?.scrollToMessage(id);
    }
  }, [current, openTargetThread]);

  useEffect(() => {
    const consumeHash = () => {
      const request = ++mainMessageRequest.current;
      const target = mainMessageTarget(window.location.hash, window.location.pathname, window.location.search, roomId);
      if (!target) return;
      const requestedHash = window.location.hash;
      void getMessage(target.workspaceId, target.messageId).then((message) => {
        if (request !== mainMessageRequest.current || window.location.hash !== requestedHash ||
          message.id !== target.messageId || message.workspaceId !== target.workspaceId) return;
        window.history.replaceState(null, "", `${window.location.pathname}${window.location.search}`);
        if (message.threadId) openTargetThread(target.workspaceId, message.threadId, message.id);
        else chat.current?.showMessage(message);
      }, () => undefined);
    };
    window.addEventListener("hashchange", consumeHash);
    consumeHash();
    return () => {
      window.removeEventListener("hashchange", consumeHash);
      mainMessageRequest.current++;
    };
  }, [roomId, openTargetThread]);

  async function create(name: string) {
    const ws = await createWorkspace(name); // errors surface in the sidebar form
    await refresh();
    select(ws.id);
  }

  function fail(e: unknown) {
    if (e instanceof HubError) {
      setHubFault(true);
      setError(e.status === 409 ? t("sidebar.busy") : e.message);
      return;
    }
    setHubFault(false);
    setError(e instanceof Error ? e.message : String(e));
  }

  async function reloadList() {
    try {
      setWorkspaces(await listWorkspaces());
    } catch {
      /* keep the list already on screen */
    }
  }

  async function changeArchive(id: string, archived: boolean) {
    try {
      await archiveWorkspace(id, archived);
      setHubFault(false);
      setError(null);
      await refresh();
    } catch (e) {
      await reloadList();
      fail(e);
    }
  }

  async function remove(id: string) {
    try {
      await deleteWorkspace(id);
      clearDrafts(id);
      setHubFault(false);
      setError(null);
      await refresh();
    } catch (e) {
      await reloadList();
      fail(e);
    }
  }

  function updated(w: Workspace) {
    setWorkspaces((list) => list?.map((x) => (x.id === w.id ? { ...x, ...w } : x)) ?? list);
  }

  useEffect(() => {
    const measure = () => setFrameWidth(document.querySelector(".frame")?.getBoundingClientRect().width ?? 0);
    measure();
    window.addEventListener("resize", measure);
    return () => window.removeEventListener("resize", measure);
  }, []);

  function applyColumn(col: Col, raw: number, frameW: number, otherW: number) {
    setFrameWidth(frameW);
    const max = Math.max(SNAP, frameW - otherW - chatMin(frameW));
    const collapsed = raw < SNAP;
    const open = collapsed ? null : Math.round(Math.min(max, Math.max(SNAP, raw)));
    if (col === "side") {
      setSideCollapsed(collapsed);
      if (open != null) setSideWidth(open);
      writeFlag(SIDE_COLLAPSED_KEY, collapsed);
      if (open != null) writeWidth(SIDE_WIDTH_KEY, open);
    } else {
      setKnowCollapsed(collapsed);
      if (open != null) setKnowWidth(open);
      writeFlag(KNOW_COLLAPSED_KEY, collapsed);
      if (open != null) writeWidth(KNOW_WIDTH_KEY, open);
    }
  }

  function toggleColumn(col: Col) {
    const frame = document.querySelector(".frame");
    if (!frame) return;
    const collapsed = col === "side" ? sideCollapsed : knowCollapsed;
    const saved = col === "side" ? (sideWidth ?? SIDE_DEFAULT) : (knowWidth ?? KNOW_DEFAULT);
    applyColumn(col, collapsed ? saved : 0, frame.getBoundingClientRect().width, otherWidth(col));
  }

  function otherWidth(col: Col) {
    const sel = col === "side" ? ".know-col" : ".side-col";
    return document.querySelector(sel)?.getBoundingClientRect().width ?? (col === "side" ? KNOW_DEFAULT : SIDE_DEFAULT);
  }

  // Separator range for assistive tech: collapsed (RAIL) up to the width that still leaves chatMin for chat.
  function colAria(col: Col) {
    const now = col === "side" ? (sideCollapsed ? RAIL : (sideWidth ?? SIDE_DEFAULT)) : (knowCollapsed ? RAIL : (knowWidth ?? KNOW_DEFAULT));
    const other = col === "side" ? (knowCollapsed ? RAIL : (knowWidth ?? KNOW_DEFAULT)) : (sideCollapsed ? RAIL : (sideWidth ?? SIDE_DEFAULT));
    const max = Math.max(SNAP, now, frameWidth - other - chatMin(frameWidth));
    return { "aria-valuenow": now, "aria-valuemin": RAIL, "aria-valuemax": max };
  }

  function onColPointerDown(e: PointerEvent<HTMLButtonElement>) {
    if (e.button !== 0) return;
    const col = e.currentTarget.dataset.col === "side" ? "side" : "know";
    const column = e.currentTarget.parentElement;
    if (!column) return;
    colDrag.current = {
      col,
      startX: e.clientX,
      startW: column.getBoundingClientRect().width,
      collapsed: col === "side" ? sideCollapsed : knowCollapsed,
    };
    e.currentTarget.setPointerCapture?.(e.pointerId);
    setDragging(col);
  }

  function onColPointerMove(e: PointerEvent<HTMLButtonElement>) {
    const drag = colDrag.current;
    const frame = e.currentTarget.closest(".frame");
    if (!drag || !frame) return;
    const delta = e.clientX - drag.startX;
    const raw = drag.col === "side" ? drag.startW + delta : drag.startW - delta;
    applyColumn(drag.col, raw, frame.getBoundingClientRect().width, otherWidth(drag.col));
  }

  function onColPointerUp(e: PointerEvent<HTMLButtonElement>) {
    const drag = colDrag.current;
    colDrag.current = null;
    setDragging(null);
    const frame = e.currentTarget.closest(".frame");
    if (!drag || !frame || !drag.collapsed || Math.abs(e.clientX - drag.startX) > 3) return;
    const saved = drag.col === "side" ? (sideWidth ?? SIDE_DEFAULT) : (knowWidth ?? KNOW_DEFAULT);
    applyColumn(drag.col, saved, frame.getBoundingClientRect().width, otherWidth(drag.col));
  }

  function onColKeyDown(e: KeyboardEvent<HTMLButtonElement>) {
    const wider = e.currentTarget.dataset.col === "side" ? e.key === "ArrowRight" : e.key === "ArrowLeft";
    const narrower = e.currentTarget.dataset.col === "side" ? e.key === "ArrowLeft" : e.key === "ArrowRight";
    if (!wider && !narrower) return;
    const frame = e.currentTarget.closest(".frame");
    const column = e.currentTarget.parentElement;
    if (!frame || !column) return;
    e.preventDefault();
    const col: Col = e.currentTarget.dataset.col === "side" ? "side" : "know";
    const collapsed = col === "side" ? sideCollapsed : knowCollapsed;
    const saved = col === "side" ? (sideWidth ?? SIDE_DEFAULT) : (knowWidth ?? KNOW_DEFAULT);
    if (collapsed && wider) {
      applyColumn(col, saved, frame.getBoundingClientRect().width, otherWidth(col));
      return;
    }
    const step = (e.shiftKey ? 48 : 16) * (wider ? 1 : -1);
    applyColumn(col, column.getBoundingClientRect().width + step, frame.getBoundingClientRect().width, otherWidth(col));
  }

  // `tab` lets a readiness hint open the Model page or the Components check directly (#302); the sidebar
  // button passes nothing and gets the Model tab, as before.
  const openAppSettings = useCallback((tab: SettingsTab = "model") => {
    setSettingsOpen(false);
    setSearchOpen(false);
    setDrawer(null); // drawerReturn stays: closing the settings returns focus there
    setAppSettingsTab(tab);
    setAppSettingsOpen(true);
  }, []);
  const closeAppSettings = useCallback(() => {
    setAppSettingsOpen(false);
    const back = drawerReturn.current ?? appSettingsButtonRef.current;
    drawerReturn.current = null;
    queueMicrotask(() => back?.focus());
  }, []);

  // In narrow mode the knowledge column is hidden, so what the chat opens there shows in its drawer.
  const inKnowDrawer = <A extends unknown[]>(open: (...args: A) => void) => (...args: A) => {
    open(...args);
    if (narrow) showDrawer("know");
  };
  const drawerProps = (col: Col) => narrow ? {
    role: "dialog",
    "aria-modal": drawer === col,
    "aria-label": t(col === "side" ? "sidebar.panel" : "know.panel"),
    tabIndex: -1,
    inert: drawer === col && !appSettingsOpen ? undefined : true,
    onKeyDown: onDrawerKeyDown,
  } : {};
  const drawerToggle = (col: Col) => (
    <button type="button" className="link drawer-toggle" aria-haspopup="dialog" aria-expanded={drawer === col} aria-label={t(col === "side" ? "sidebar.open" : "know.open")} onClick={() => showDrawer(col)}>
      <PanelMark side={col} />
    </button>
  );

  const frameStyle = {
    ...(sideCollapsed ? { "--side-width": `${RAIL}px` } : sideWidth != null ? { "--side-width": `${sideWidth}px` } : {}),
    ...(knowCollapsed ? { "--know-width": `${RAIL}px` } : knowWidth != null ? { "--know-width": `${knowWidth}px` } : {}),
  } as CSSProperties;

  return (
    <div
      className={openEntry && !settingsOpen && !appSettingsOpen ? "frame entry-open" : "frame"}
      style={frameStyle}
    >
      <div className={`side-col${sideCollapsed && !narrow ? " is-collapsed" : ""}${drawer === "side" ? " is-drawer-open" : ""}`} {...drawerProps("side")}>
        <Sidebar workspaces={workspaces ?? []} selectedId={current?.id ?? null} connected={connected} onSelect={select} onCreate={create} onArchive={changeArchive} onDelete={remove} onOpenThread={openTargetThread} onOpenAppSettings={openAppSettings} appSettingsOpen={appSettingsOpen} settingsButtonRef={appSettingsButtonRef} />
        <button
          type="button"
          className={dragging === "side" ? "col-resize side-resize is-dragging" : "col-resize side-resize"}
          data-col="side"
          role="separator"
          aria-orientation="vertical"
          aria-label={t("sidebar.resize")}
          {...colAria("side")}
          onPointerDown={onColPointerDown}
          onPointerMove={onColPointerMove}
          onPointerUp={onColPointerUp}
          onPointerCancel={onColPointerUp}
          onKeyDown={onColKeyDown}
        />
        <button
          type="button"
          className="col-toggle"
          aria-expanded={!sideCollapsed}
          aria-label={t(sideCollapsed ? "sidebar.expand" : "sidebar.collapse")}
          onClick={() => toggleColumn("side")}
        >
          <Chevron dir={sideCollapsed ? "right" : "left"} />
        </button>
      </div>
      <main className="chat" inert={appSettingsOpen || drawer ? true : undefined}>
        {!current && <div className="bar drawer-bar">{drawerToggle("side")}</div>}
        {current ? (
          <>
            <div className="bar">
              {drawerToggle("side")}
              <h1>{current.name}</h1>
              {current.confidential && <span className="tag">{t("sidebar.confidential")}</span>}
              <div className="bar-actions">
                <button type="button" className="link" aria-label={t("chat.search")} aria-expanded={searchOpen} onClick={() => setSearchOpen((open) => !open)}>
                  <SearchMark />
                </button>
                <button type="button" className="link" onClick={() => { foldThreads(); setAppSettingsOpen(false); setSettingsOpen((o) => narrow || !o); if (narrow) showDrawer("know"); }}>
                  <SettingsMark />
                  {t("common.settings")}
                </button>
                {drawerToggle("know")}
              </div>
            </div>
            <AgentReadinessBanner readiness={readiness} localHubMode={LOCAL_HUB_MODE} onOpenSettings={openAppSettings} />
            <AgentReadinessHintContext.Provider value={readinessHint}>
              <Chat key={current.id} ref={chat} workspaceId={current.id} connected={connected} searchOpen={searchOpen} onSearchClose={() => setSearchOpen(false)} onOpenEntry={inKnowDrawer(setOpenEntry)} onOpenHistory={inKnowDrawer(setOpenHistory)} onOpenThread={(tid, mid) => openTargetThread(current.id, tid, mid)} />
            </AgentReadinessHintContext.Provider>
          </>
        ) : workspaces === null && !error ? (
          <div className="room-skeleton" role="status" aria-label={t("common.loading")}>
            <span />
            <span />
            <span />
            <span />
          </div>
        ) : workspaces !== null && active.length === 0 ? (
          // No workspace at all (#302 task 9): the checklist sits beside the empty state. Creating a workspace in
          // the sidebar stays available in every state and makes the card go away.
          <div className="empty-home">
            <div className="placeholder">{t("main.empty")}</div>
            <AgentReadinessCard
              status={daemonStatus}
              readiness={readiness}
              startCommand={daemonStartCommand(hubVersion, hubUrl())}
              localHubMode={LOCAL_HUB_MODE}
              onOpenSettings={openAppSettings}
            />
          </div>
        ) : (
          <div className="placeholder">{t("main.empty")}</div>
        )}
        {error && (
          <p className="error banner" role="alert">
            {hubFault ? error : t("common.error", { message: error })}
          </p>
        )}
      </main>
      {drawer && <div className="drawer-scrim" aria-hidden="true" onClick={closeDrawer} />}
      <div className={`know-col${knowCollapsed && !narrow ? " is-collapsed" : ""}${drawer === "know" ? " is-drawer-open" : ""}`} inert={appSettingsOpen ? true : undefined} {...drawerProps("know")}>
        <button
          type="button"
          className={dragging === "know" ? "col-resize know-resize is-dragging" : "col-resize know-resize"}
          data-col="know"
          role="separator"
          aria-orientation="vertical"
          aria-label={t("know.resize")}
          {...colAria("know")}
          onPointerDown={onColPointerDown}
          onPointerMove={onColPointerMove}
          onPointerUp={onColPointerUp}
          onPointerCancel={onColPointerUp}
          onKeyDown={onColKeyDown}
        />
        <button
          type="button"
          className="col-toggle"
          aria-expanded={!knowCollapsed}
          aria-label={t(knowCollapsed ? "know.expand" : "know.collapse")}
          onClick={() => toggleColumn("know")}
        >
          <Chevron dir={knowCollapsed ? "left" : "right"} />
        </button>
        {current && settingsOpen ? (
          <WorkspaceSettings key={current.id} workspace={current} onUpdated={updated} onClose={() => setSettingsOpen(false)} />
        ) : (
        <aside className="know" tabIndex={-1} style={{ outline: "none" }}>
          {current && openEntry ? (
            <EntryDetailLazy
              key={`${current.id}/${openEntry}/${openState.tab ?? "content"}`}
              workspaceId={current.id}
              entryId={openEntry}
              refreshKey={detailTick}
              statusKey={panelTick}
              onEscapeAfterClose={threadWindows.closeDocked}
              onClose={() => setOpenEntry(null)}
              onOpenEntry={setOpenEntry}
              onJumpToMessage={(id) => { closeDrawer(); void jumpToMessage(id); }}
              initialTab={openState.tab}
            />
          ) : current ? (
            <KnowledgePanel key={current.id} workspaceId={current.id} knowledgeLanguage={current.knowledgeLanguage} refreshKey={panelTick} onOpen={setOpenEntry} />
          ) : workspaces === null && !error ? (
            <div className="room-skeleton" aria-hidden="true">
              <span />
              <span />
              <span />
            </div>
          ) : (
            // The main column already says there is no workspace (#401); this column only says what it will hold.
            <div className="placeholder">{t("know.noWorkspace")}</div>
          )}
        </aside>
        )}
      </div>
      {appSettingsOpen && <AppSettings onClose={closeAppSettings} initialTab={appSettingsTab} />}
    </div>
  );
}
