import { useCallback, useEffect, useLayoutEffect, useRef, useState, type RefObject, type UIEvent } from "react";

/** Pixels from the end that still count as "at the bottom". */
const BOTTOM_SLACK = 80;

/** Keeps a reader who is at the end there when `content` changes; anyone further up keeps their place and gets `hasNew` (#394).
 *  While `writing`, text arrives ten times a second, so any move up counts, or a slow scroll would be pulled back (#407).
 *  Wrap the scroller's content in one element: a change in its size, or the scroller's, holds the end without `hasNew`. */
export function useFollowBottom(scrollerRef: RefObject<HTMLElement | null>, content: string, writing = false) {
  const atBottom = useRef(true);
  const lastTop = useRef(0);
  const forceBottom = useRef(false);
  const jumpUntil = useRef(0);
  const [hasNew, setHasNew] = useState(false);
  const [sent, setSent] = useState(0);
  const scrollToBottom = useCallback(() => {
    const el = scrollerRef.current;
    if (el) {
      el.scrollTop = el.scrollHeight;
      lastTop.current = el.scrollTop;
    }
    atBottom.current = true;
    jumpUntil.current = 0;
    setHasNew(false);
  }, [scrollerRef]);
  const following = useCallback(() => atBottom.current && Date.now() >= jumpUntil.current, []);
  useLayoutEffect(() => {
    if (following() || forceBottom.current) {
      forceBottom.current = false;
      scrollToBottom();
    } else setHasNew(true);
  }, [content, sent, following, scrollToBottom]);
  useEffect(() => {
    const el = scrollerRef.current;
    // A reader who opens a folded part wants its beginning, not its end: that one growth moves nothing (#407).
    let opened = false;
    const onToggle = (e: Event) => { opened = (e.target as HTMLDetailsElement).open; };
    el?.addEventListener("toggle", onToggle, true); // it does not bubble
    // Late thread rows, a narrower chat, the activity rows and a growing composer all move the end.
    const observer = typeof ResizeObserver === "function" ? new ResizeObserver(() => {
      if (opened && el && atBottom.current) atBottom.current = el.scrollHeight - el.scrollTop - el.clientHeight < BOTTOM_SLACK;
      else if (following()) scrollToBottom();
      opened = false;
    }) : null;
    for (const target of [el, el?.firstElementChild]) if (target) observer?.observe(target);
    return () => { observer?.disconnect(); el?.removeEventListener("toggle", onToggle, true); };
  }, [scrollerRef, following, scrollToBottom]);
  const onScroll = ({ currentTarget: el }: UIEvent<HTMLElement>) => {
    // Only moving up leaves the end. A resize can put the end out of reach before the observer runs.
    const left = el.scrollHeight - el.scrollTop - el.clientHeight;
    if (left < (writing && el.scrollTop < lastTop.current ? 2 : BOTTOM_SLACK)) atBottom.current = true;
    else if (el.scrollTop < lastTop.current) atBottom.current = false;
    lastTop.current = el.scrollTop;
    if (atBottom.current) setHasNew(false);
  };
  /** For the user's own message: scrolls to the end once, from anywhere, also when its event already added the message. */
  const followNext = () => { forceBottom.current = true; setSent((n) => n + 1); };
  /** Call when scrolling to one message: for longer than a smooth scroll takes, nothing pulls the reader back to the end. */
  const startJump = useCallback(() => { jumpUntil.current = Date.now() + 1000; }, []);
  return { hasNew, scrollToBottom, onScroll, followNext, startJump };
}
