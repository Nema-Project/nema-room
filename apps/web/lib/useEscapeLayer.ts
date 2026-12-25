import { useEffect, useRef, type RefObject } from "react";

const layers: { host: HTMLElement | null }[] = [];

/**
 * Escape closes the innermost open editor or entry around the focus; elsewhere in a thread, the one opened last. Native
 * listeners, so a drawer or window around it never sees a used Escape. IMEs, dialogs and composer menus keep theirs.
 */
export function useEscapeLayer(ref: RefObject<HTMLElement | null>, onEscape: () => void, open = true) {
  const run = useRef(onEscape);
  useEffect(() => { run.current = onEscape; });
  useEffect(() => {
    const box = ref.current;
    if (!open || !box) return;
    const host = box.closest<HTMLElement>(".thread-floating, .thread-page");
    const layer = { host };
    layers.push(layer);
    // The button that opened a form is gone with its focus; Escape needs focus inside.
    if (document.activeElement === document.body) box.querySelector<HTMLElement>("input, textarea")?.focus();
    const onKey = (e: KeyboardEvent) => {
      const at = e.currentTarget as HTMLElement;
      if (e.key !== "Escape" || e.defaultPrevented || e.isComposing || e.keyCode === 229) return;
      if (at.querySelector('[aria-modal="true"], .cmdmenu')) return;
      if (at === host && layers.findLast((l) => l.host === host) !== layer) return;
      e.preventDefault();
      e.stopPropagation();
      if (!e.repeat) run.current(); // a key still held from closing an inner layer closes nothing more
    };
    box.addEventListener("keydown", onKey);
    host?.addEventListener("keydown", onKey);
    return () => {
      layers.splice(layers.indexOf(layer), 1);
      box.removeEventListener("keydown", onKey);
      host?.removeEventListener("keydown", onKey);
    };
  }, [ref, open]);
}

/**
 * When `shown` changes or ends and the focused control went away with it, the title takes the focus, so Escape still
 * closes the entry (#467). A control that stays uses aria-disabled while busy: a browser takes the focus from a disabled one.
 */
export function useFocusAfter(shown: boolean | number, title: RefObject<HTMLElement | null>) {
  useEffect(() => {
    if (!shown) return;
    const heading = title.current;
    return () => { if (document.activeElement === document.body) heading?.focus(); };
  }, [shown, title]);
}
