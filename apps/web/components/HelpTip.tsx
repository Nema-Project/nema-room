"use client";

import { useEffect, useRef, type ReactNode } from "react";

/** A (?) button that opens a short explanation; Escape, a press outside, or the button itself closes it. */
export function HelpTip({ label, children }: { label: string; children: ReactNode }) {
  const ref = useRef<HTMLDetailsElement>(null);
  useEffect(() => {
    const close = () => { if (ref.current) ref.current.open = false; };
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") close(); };
    const onPress = (e: PointerEvent) => { if (!ref.current?.contains(e.target as Node)) close(); };
    document.addEventListener("keydown", onKey);
    document.addEventListener("pointerdown", onPress);
    return () => {
      document.removeEventListener("keydown", onKey);
      document.removeEventListener("pointerdown", onPress);
    };
  }, []);
  return (
    <details
      className="help-tip"
      ref={ref}
      onKeyDown={(e) => {
        if (e.key !== "Escape" || !e.currentTarget.open) return;
        e.preventDefault(); // the drawer or window around it stays open
        e.stopPropagation();
        e.currentTarget.open = false;
      }}
    >
      <summary aria-label={label}>?</summary>
      {/* Focusable, so that Escape after a press on the text still ends here. */}
      <p tabIndex={-1}>{children}</p>
    </details>
  );
}
