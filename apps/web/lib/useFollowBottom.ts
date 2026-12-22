import { useCallback, useLayoutEffect, useRef, useState, type RefObject, type UIEvent } from "react";

/** Pixels from the end that still count as "at the bottom". */
const BOTTOM_SLACK = 80;

/** Keeps a reader who is at the end there when `content` changes; anyone further up keeps their place and gets `hasNew` (#394). */
export function useFollowBottom(scrollerRef: RefObject<HTMLElement | null>, content: string) {
  const atBottom = useRef(true);
  const forceBottom = useRef(false);
  const jumpUntil = useRef(0);
  const [hasNew, setHasNew] = useState(false);
  const scrollToBottom = useCallback(() => {
    if (scrollerRef.current) scrollerRef.current.scrollTop = scrollerRef.current.scrollHeight;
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
  }, [content, following, scrollToBottom]);
  const onScroll = ({ currentTarget: el }: UIEvent<HTMLElement>) => {
    atBottom.current = el.scrollHeight - el.scrollTop - el.clientHeight < BOTTOM_SLACK;
    if (atBottom.current) setHasNew(false);
  };
  /** For the user's own message: the next change scrolls to the end from anywhere. */
  const followNext = () => { forceBottom.current = true; };
  /** Call when scrolling to one message: for longer than a smooth scroll takes, nothing pulls the reader back to the end. */
  const startJump = useCallback(() => { jumpUntil.current = Date.now() + 1000; }, []);
  return { hasNew, scrollToBottom, following, onScroll, followNext, startJump };
}
