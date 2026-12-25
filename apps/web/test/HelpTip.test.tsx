import { fireEvent, render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { HelpTip } from "@/components/HelpTip";

it("takes the first Escape wherever the focus is, and leaves the next one to the drawer around it (#408)", () => {
  const drawer = vi.fn();
  const ui = (dialog: boolean) => (
    <div role="dialog" aria-modal="true" onKeyDown={drawer}>
      <button>Close</button>
      <HelpTip label="About">Text</HelpTip>
      {dialog && <div aria-modal="true" />}
    </div>
  );
  const { rerender } = render(ui(false));
  const tip = screen.getByText("Text").closest("details")!;
  const press = (init: object = {}) => {
    drawer.mockClear();
    fireEvent.keyDown(screen.getByText("Close"), { key: "Escape", ...init });
    return { open: tip.open, passed: drawer.mock.calls.length === 1 };
  };
  tip.open = true;
  expect(press()).toEqual({ open: false, passed: false });
  tip.open = true;
  expect(press({ isComposing: true })).toEqual({ open: true, passed: true }); // the input method's
  expect(press({ repeat: true })).toEqual({ open: true, passed: false }); // still held from closing something else
  expect(press()).toEqual({ open: false, passed: false });
  expect(press({ repeat: true })).toEqual({ open: false, passed: false }); // still held from closing the explanation
  expect(press()).toEqual({ open: false, passed: true });
  expect(press({ repeat: true })).toEqual({ open: false, passed: true });
  tip.open = true;
  rerender(ui(true));
  expect(press()).toEqual({ open: true, passed: true }); // a dialog that does not hold the explanation is on top
});
