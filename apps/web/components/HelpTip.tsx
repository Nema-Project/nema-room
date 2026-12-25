"use client";

import { useEffect, useRef, type ReactNode } from "react";

/** A (?) button that opens a short explanation; Escape, a press outside, or the button itself closes it. */
export function HelpTip({ label, children }: { label: string; children: ReactNode }) {
  const ref = useRef<HTMLDetailsElement>(null);
  useEffect(() => {
    const close = () => { if (ref.current) ref.current.open = false; };
    let closing = false; // the press that closed it may still be held
    // On the way down, so an open explanation takes Escape before any drawer or window around it, wherever the focus is.
    const onKey = (e: KeyboardEvent) => {
      const tip = ref.current;
      if (!tip || e.key !== "Escape" || e.isComposing || e.keyCode === 229) return;
      if ([...document.querySelectorAll('[aria-modal="true"]')].some((dialog) => !dialog.contains(tip))) return;
      if (!e.repeat) { closing = tip.open; close(); }
      if (!closing && !tip.open) return;
      e.preventDefault();
      e.stopImmediatePropagation();
    };
    const onPress = (e: PointerEvent) => { if (!ref.current?.contains(e.target as Node)) close(); };
    document.addEventListener("keydown", onKey, true);
    document.addEventListener("pointerdown", onPress);
    return () => {
      document.removeEventListener("keydown", onKey, true);
      document.removeEventListener("pointerdown", onPress);
    };
  }, []);
  return (
    <details className="help-tip" ref={ref}>
      <summary aria-label={label}>?</summary>
      <p>{children}</p>
    </details>
  );
}
