import { vi } from "vitest";

/** jsdom has no ResizeObserver: records what is observed and lets a test report a resize. */
export function stubResizeObserver() {
  const targets: Element[] = [];
  const callbacks: (() => void)[] = [];
  vi.stubGlobal("ResizeObserver", class {
    constructor(callback: () => void) { callbacks.push(callback); }
    observe(target: Element) { targets.push(target); }
    disconnect() {}
  });
  return { targets, fire: () => callbacks.forEach((callback) => callback()) };
}
