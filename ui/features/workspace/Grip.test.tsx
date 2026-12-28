// @vitest-environment jsdom

import { useState } from "react";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { Grip } from "./Grip.tsx";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function AdjustablePane({ vertical = false }: { vertical?: boolean }) {
  const [size, setSize] = useState(150);
  return (
    <Grip
      label={vertical ? "ターミナルの高さ" : "ファイル一覧の幅"}
      value={size}
      set={setSize}
      min={100}
      max={200}
      vertical={vertical}
    />
  );
}

it.each([
  {
    label: "ファイル一覧の幅",
    grow: "ArrowRight",
    shrink: "ArrowLeft",
    other: "ArrowUp",
    orientation: "vertical",
  },
  {
    label: "ターミナルの高さ",
    grow: "ArrowUp",
    shrink: "ArrowDown",
    other: "ArrowRight",
    orientation: "horizontal",
  },
])(
  "$label は矢印と細かい調整を受け付け、最小と最大を越えない",
  ({ label, grow, shrink, other, orientation }) => {
    render(<AdjustablePane vertical={orientation === "horizontal"} />);
    const grip = screen.getByRole("separator", { name: label });
    expect(grip.getAttribute("aria-orientation")).toBe(orientation);
    grip.focus();
    expect(document.activeElement).toBe(grip);
    expect(fireEvent.keyDown(grip, { key: other })).toBe(true);
    expect(grip.getAttribute("aria-valuetext")).toBe("150 px");
    expect(fireEvent.keyDown(grip, { key: grow })).toBe(false);
    expect(grip.getAttribute("aria-valuetext")).toBe("162 px");
    fireEvent.keyDown(grip, { key: shrink, shiftKey: true });
    expect(grip.getAttribute("aria-valuetext")).toBe("161 px");
    fireEvent.keyDown(grip, { key: "End" });
    fireEvent.keyDown(grip, { key: grow });
    expect(grip.getAttribute("aria-valuetext")).toBe("200 px");
    fireEvent.keyDown(grip, { key: "Home" });
    fireEvent.keyDown(grip, { key: shrink });
    expect(grip.getAttribute("aria-valuetext")).toBe("100 px");
  },
);

it.each([
  { label: "ファイル一覧の幅", end: { clientX: 211, clientY: 100 } },
  { label: "ターミナルの高さ", end: { clientX: 200, clientY: 89 } },
])(
  "$label はドラッグした方向に調整でき、キャプチャ終了後は変わらない",
  ({ label, end }) => {
    render(<AdjustablePane vertical={label === "ターミナルの高さ"} />);
    const grip = screen.getByRole<HTMLHRElement>("separator", { name: label });
    const capture = vi.fn();
    Object.defineProperty(grip, "setPointerCapture", { value: capture });
    // jsdom が PointerEvent を持たない版でも、実際のイベント座標を渡す。
    if (!window.PointerEvent) vi.stubGlobal("PointerEvent", MouseEvent);
    const start = { clientX: 200, clientY: 100 };
    fireEvent.pointerDown(grip, { ...start, button: 2, pointerId: 3 });
    expect(capture).not.toHaveBeenCalled();
    const pointerDown = new PointerEvent("pointerdown", {
      ...start,
      bubbles: true,
      button: 0,
      pointerId: 3,
    });
    Object.defineProperty(pointerDown, "pointerId", { value: 3 });
    fireEvent(grip, pointerDown);
    expect(capture).toHaveBeenCalledExactlyOnceWith(3);
    fireEvent.pointerMove(grip, end);
    expect(grip.getAttribute("aria-valuetext")).toBe("161 px");
    fireEvent.lostPointerCapture(grip);
    act(() => fireEvent.pointerMove(grip, { clientX: 0, clientY: 0 }));
    expect(grip.getAttribute("aria-valuetext")).toBe("161 px");
  },
);
