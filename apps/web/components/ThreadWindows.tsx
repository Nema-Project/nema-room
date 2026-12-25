"use client";

import { forwardRef, useCallback, useEffect, useImperativeHandle, useLayoutEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from "react";
import { usePathname } from "next/navigation";
import { ThreadView } from "@/components/ThreadView";
import { readWindows, storeWindows } from "@/lib/drafts";
import { getMe, getThreadMessages } from "@/lib/hub";
import type { ThreadWindowHost } from "@/lib/threads";
import type { Message } from "@/lib/types";

/** `docked` windows sit over the knowledge column until the user drags them; `x`/`y` apply once dragged. */
type WindowItem = { workspaceId: string; threadId: string; messageId?: string; x: number; y: number; docked: boolean };
/** `tight`: an open window would leave less than ENTRY_MIN_HEIGHT of what is open in the column. */
type Dock = { left: number; top: number; width: number; height: number; tight: boolean };
// Below this width the knowledge column is a drawer (#400); matches globals.css.
const NARROW_MAX = 899;
const DOCK_MIN_WIDTH = 300;
const DOCK_MIN_HEIGHT = 440; // title and input take about 300
/** Part of the column left uncovered, so the title and close button of an entry or the settings opened there stay visible. */
const DOCK_TOP_GAP = 120;
/** What an open entry, work package or settings page keeps above an open docked window; with less, turning to the column folds the windows to strips (#446). */
const ENTRY_MIN_HEIGHT = 320;
const HANDLE = 5; // the part of the column's resize handle inside the column; docked windows start after it
const CASCADE = 44; // step between floating windows, and height of a docked header strip
const DRAG_THRESHOLD = 4;

/** The free area of the knowledge column, or null when it is collapsed, too small, a drawer, or not on this page. */
function measureDock(): Dock | null {
  const rect = document.querySelector(".know-col")?.getBoundingClientRect();
  if (!rect || window.innerWidth <= NARROW_MAX || rect.width < DOCK_MIN_WIDTH) return null;
  const bottom = Math.min(rect.bottom, window.innerHeight);
  const height = Math.min(680, bottom - rect.top - DOCK_TOP_GAP);
  const top = bottom - height;
  const tight = top - rect.top < ENTRY_MIN_HEIGHT && document.querySelector(".frame.entry-open, .know-col > .drawer") !== null;
  return height < DOCK_MIN_HEIGHT ? null : { left: rect.left + HANDLE, top, width: rect.width - HANDLE, height, tight };
}
/** `fold`: something was opened in the knowledge column, so docked windows that would cover it become strips.
 * `closeDocked`: closes the open docked window, else the last strip; false without one. */
export type ThreadWindowsHandle = ThreadWindowHost & { focus: (workspaceId: string, threadId: string) => void; fold: () => void; closeDocked: () => boolean };

export const ThreadWindows = forwardRef<ThreadWindowsHandle, { onOpenMainMessage?: (workspaceId: string, message: Message) => void }>(function ThreadWindows({ onOpenMainMessage }, ref) {
  const [windows, setWindows] = useState<WindowItem[]>([]);
  const [active, setActive] = useState<string | null>(null);
  const [dock, setDock] = useState<Dock | null>(null);
  // The docked window that is open. It follows `active`, but only after a press ends, so a strip does not move under the pointer.
  const [front, setFront] = useState<string | null>(null);
  const [pressed, setPressed] = useState(false);
  // The user turned to the column after the threads. In a tight dock all docked windows are strips until a thread is used again.
  const [inColumn, setInColumn] = useState(false);
  const pathname = usePathname();
  const drag = useRef<{ id: string; x: number; y: number; left: number; top: number } | null>(null);
  const windowElements = useRef(new Map<string, HTMLDivElement>());
  const key = (workspaceId: string, threadId: string) => `${workspaceId}:${threadId}`;
  const windowSize = useCallback(() => {
    return { width: Math.min(520, Math.max(1, window.innerWidth - 32)), height: Math.min(680, Math.max(1, window.innerHeight - 32)) };
  }, []);
  const boundedPosition = useCallback((x: number, y: number) => {
    const size = windowSize();
    return {
      x: Math.max(8, Math.min(window.innerWidth - size.width - 8, x)),
      y: Math.max(8, Math.min(window.innerHeight - size.height - 8, y)),
    };
  }, [windowSize]);
  function open(workspaceId: string, threadId: string, messageId?: string) {
    const id = key(workspaceId, threadId);
    setWindows((list) => {
      if (list.some((item) => key(item.workspaceId, item.threadId) === id)) return list.map((item) => key(item.workspaceId, item.threadId) === id && messageId ? { ...item, messageId } : item);
      return [...list, { workspaceId, threadId, messageId, x: 0, y: 0, docked: true }];
    });
    show(id);
  }
  function show(id: string) { setActive(id); setInColumn(false); }
  useImperativeHandle(ref, () => ({ open, focus: (workspaceId, threadId) => show(key(workspaceId, threadId)), fold: () => { setActive(null); setInColumn(true); }, closeDocked }));
  useLayoutEffect(() => {
    const element = windowElements.current.get(active ?? "");
    if (element && !element.contains(document.activeElement)) element.focus({ preventScroll: true });
  }, [active, windows.length]);
  useEffect(() => {
    const release = () => setTimeout(() => setPressed(false)); // after the click
    const updateActive = (event: Event) => {
      const element = event.target instanceof Element ? event.target.closest<HTMLElement>(".thread-floating") : null;
      setActive(element?.dataset.windowId ?? null);
      // Only what the column shows counts: its resize handle also serves an open thread.
      if (element) setInColumn(false);
      else if (event.target instanceof Element && event.target.closest(".know-col > .know, .know-col > .drawer")) setInColumn(true);
      if (event.type !== "pointerdown") return;
      setPressed(true);
      for (const end of ["pointerup", "pointercancel"]) document.addEventListener(end, release, { capture: true, once: true });
    };
    document.addEventListener("pointerdown", updateActive, true);
    document.addEventListener("focusin", updateActive);
    return () => {
      document.removeEventListener("pointerdown", updateActive, true);
      document.removeEventListener("focusin", updateActive);
    };
  }, []);
  useEffect(() => {
    const resize = () => setWindows((list) => list.map((item) => ({ ...item, ...boundedPosition(item.x, item.y) })));
    window.addEventListener("resize", resize);
    return () => window.removeEventListener("resize", resize);
  }, [boundedPosition]);
  // Windows that were open before a reload come back (#444). They are stored only while the page is left and forgotten
  // once restored, because duplicating a tab copies sessionStorage and the copy must not open the same windows.
  const latest = useRef({ windows, front });
  useLayoutEffect(() => { latest.current = { windows, front }; });
  useEffect(() => {
    let live = true;
    let user: string | null = null; // set once restored; leaving earlier keeps what is stored
    const save = () => {
      if (user === null) return;
      const { windows: list, front: open } = latest.current;
      storeWindows(user, list.map(({ workspaceId, threadId, x, y, docked }) => ({ workspaceId, threadId, x, y, docked, front: key(workspaceId, threadId) === open })));
    };
    const forget = () => { if (user !== null) storeWindows(user, []); }; // back from the browser's page cache
    const gone = (w: { workspaceId: string; threadId: string }) => getThreadMessages(w.workspaceId, w.threadId).then(() => false, (error: { status?: unknown }) => error.status === 404);
    void Promise.resolve().then(() => getMe()).then(async ({ userId }) => {
      const stored = window.innerWidth > NARROW_MAX ? readWindows(userId) : []; // narrower, they would cover the chat
      const missing = await Promise.all(stored.map(gone));
      if (!live) return;
      const back = stored.filter((_, i) => !missing[i]);
      // Nothing becomes active: no focus is taken and nothing is marked read. What the user opened meanwhile stays in front.
      if (back.length > 0 && latest.current.windows.length === 0) {
        const open = back.find((w) => w.front);
        setFront(open ? key(open.workspaceId, open.threadId) : null);
        setInColumn(true); // strips while an entry needs the height (#446)
      }
      setWindows((list) => [...back.filter((w) => !list.some((x) => key(x.workspaceId, x.threadId) === key(w.workspaceId, w.threadId))).map(({ workspaceId, threadId, x, y, docked }) => ({ workspaceId, threadId, docked, ...boundedPosition(x, y) })), ...list]);
      user = userId;
      forget();
    }).catch(() => {});
    window.addEventListener("pagehide", save);
    window.addEventListener("pageshow", forget);
    return () => { live = false; window.removeEventListener("pagehide", save); window.removeEventListener("pageshow", forget); };
  }, [boundedPosition]);
  // Follow the column while it is resized, collapsed or widened by an open entry; a route change replaces the element.
  useLayoutEffect(() => {
    if (windows.length === 0) return;
    const measure = () => setDock(measureDock());
    measure();
    window.addEventListener("resize", measure);
    const column = document.querySelector(".know-col");
    const observer = column && typeof ResizeObserver === "function" ? new ResizeObserver(measure) : null;
    if (column) observer?.observe(column);
    // An entry or the settings can open without changing the column's size.
    const content = new MutationObserver(measure);
    if (column) content.observe(column, { childList: true });
    if (column?.parentElement) content.observe(column.parentElement, { attributeFilter: ["class"] });
    return () => { window.removeEventListener("resize", measure); observer?.disconnect(); content.disconnect(); };
  }, [windows.length, pathname]);
  // Docked windows share the column without overlapping: one is open, the others keep a header strip above or below it in
  // opening order. In a tight dock all are strips once the user turns to the column. Those that would leave the open one less than DOCK_MIN_HEIGHT float instead.
  const stack = dock ? windows.filter((w) => w.docked).slice(0, 1 + Math.floor((dock.height - DOCK_MIN_HEIGHT) / CASCADE)) : [];
  const stackIndex = (id: string | null) => stack.findIndex((w) => key(w.workspaceId, w.threadId) === id);
  const tight = dock?.tight ?? false;
  const wanted = tight && inColumn ? null : stackIndex(active) >= 0 ? active : front;
  if (!pressed && wanted !== front) setFront(wanted);
  const opened = stackIndex(front) < 0 && !tight ? stack.length - 1 : stackIndex(front);
  // Room at the end of an entry or the settings (#464). In a tight dock only the strips count: turning to the column folds the open window.
  const reserved = !dock || stack.length === 0 ? 0 : tight ? stack.length * CASCADE : dock.height;
  useLayoutEffect(() => {
    const column = document.querySelector<HTMLElement>(".know-col");
    if (reserved > 0) column?.style.setProperty("--docked-threads", `${reserved}px`);
    return () => { column?.style.removeProperty("--docked-threads"); };
  }, [reserved, pathname]);
  const isStrip = (item: WindowItem) => stack.includes(item) && stack.indexOf(item) !== opened;
  function placement(item: WindowItem): { left: number; top: number; width?: number; height?: number } {
    if (!item.docked) return { left: item.x, top: item.y };
    const at = stack.indexOf(item);
    if (!dock || at < 0) {
      const size = windowSize(), step = 24 + windows.indexOf(item) * CASCADE;
      const free = boundedPosition(window.innerWidth - size.width - step, window.innerHeight - size.height - step);
      return { left: free.x, top: free.y };
    }
    const top = dock.top + at * CASCADE + (at > opened ? dock.height - stack.length * CASCADE : 0);
    return { left: dock.left, width: dock.width, top, height: at === opened ? dock.height - (stack.length - 1) * CASCADE : CASCADE };
  }
  // Windows nearer to the active one in opening order lie higher, so every step of a floating cascade stays visible.
  const activeIndex = windows.findIndex((w) => key(w.workspaceId, w.threadId) === active);
  function onPointerDown(e: PointerEvent<HTMLElement>, item: WindowItem) {
    if ((e.target as HTMLElement).closest("button")) return;
    const host = e.currentTarget.closest(".thread-floating") as HTMLElement | null;
    if (!host) return;
    drag.current = { id: key(item.workspaceId, item.threadId), x: e.clientX, y: e.clientY, left: placement(item).left, top: placement(item).top };
    e.currentTarget.setPointerCapture?.(e.pointerId);
    setActive(key(item.workspaceId, item.threadId));
  }
  function onPointerMove(e: PointerEvent<HTMLElement>) {
    if (!drag.current) return;
    const d = drag.current;
    if (Math.hypot(e.clientX - d.x, e.clientY - d.y) < DRAG_THRESHOLD) return;
    const position = boundedPosition(d.left + e.clientX - d.x, d.top + e.clientY - d.y);
    setWindows((list) => list.map((item) => key(item.workspaceId, item.threadId) === d.id ? { ...item, ...position, docked: false } : item));
  }
  function close(item: WindowItem) {
    const id = key(item.workspaceId, item.threadId);
    setWindows((list) => list.filter((x) => key(x.workspaceId, x.threadId) !== id));
    setActive((current) => current === id ? null : current);
  }
  function closeDocked() {
    const item = stack[opened] ?? stack.at(-1);
    if (item) close(item);
    return item !== undefined;
  }
  function onKeyDown(e: KeyboardEvent<HTMLElement>, item: WindowItem) {
    if (e.key !== "Escape" || active !== key(item.workspaceId, item.threadId)) return;
    // Escape belongs first to what is open inside: a composer menu (default prevented), an IME composition, or a dialog,
    // which closes itself even when a press on its text moved focus to the window.
    if (e.defaultPrevented || e.nativeEvent.isComposing || e.keyCode === 229 || e.currentTarget.querySelector('[aria-modal="true"]')) return;
    close(item);
  }
  return <div className="thread-windows">{windows.map((item, index) => {
    const id = key(item.workspaceId, item.threadId);
    return <div key={id} ref={(element) => { if (element) windowElements.current.set(id, element); else windowElements.current.delete(id); }} data-window-id={id} className={`thread-floating${active === id ? " active" : ""}${isStrip(item) ? " strip" : ""}`} style={{ ...placement(item), zIndex: 50 + windows.length - Math.abs(index - (activeIndex < 0 ? windows.length : activeIndex)) }} onMouseDown={(e) => { setActive(id); if (e.target instanceof Element && e.target.closest("input, textarea, select, button, a, label, [contenteditable]")) return; e.currentTarget.focus(); }} onFocus={() => setActive(id)} onKeyDown={(e) => onKeyDown(e, item)} tabIndex={-1}>
      <ThreadView workspaceId={item.workspaceId} threadId={item.threadId} focusMessageId={item.messageId} floating strip={isStrip(item)} active={active === id && !isStrip(item)} onClose={() => close(item)} onOpenThread={open} onOpenMainMessage={onOpenMainMessage} />
      <div className="thread-drag" onPointerDown={(e) => onPointerDown(e, item)} onPointerMove={onPointerMove} onPointerUp={() => { drag.current = null; }} />
    </div>;
  })}</div>;
});
