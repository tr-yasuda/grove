// @vitest-environment jsdom
import { runQuint } from "../specs/quintCli.ts";
import { renderHook, fireEvent, cleanup } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { z } from "zod";
import { shortcuts } from "../ui/features/settings/keyboard.ts";
import { useWorkspaceKeys } from "../ui/features/workspace/useWorkspaceKeys.ts";

const gesture = z.tuple([
  z.enum(["idle", "tap"]),
  z.enum(["none", "blur", "ime", "modified", "other"]),
  z.coerce.number(),
  z.enum(["open", "closed"]),
]);
const quintTimeoutMs = 30000;
afterEach(cleanup);
it(
  "Quintで列挙したShiftの間隔と割り込みを実際のキーボード処理に再生する",
  () => {
    const output = runQuint(
      [
        "repl",
        "-q",
        "--backend=typescript",
        "-r",
        "specs/SearchGesture.qnt::SearchGesture",
        'gestures(check("none").seen)',
      ],
      quintTimeoutMs,
    );
    const cases = z.array(gesture).parse(JSON.parse(output));
    expect(
      new Set(cases.map((transition) => JSON.stringify(transition.slice(0, 3))))
        .size,
    ).toBe(2 * 5 * 5);
    const action = vi.fn();
    renderHook(() =>
      useWorkspaceKeys({
        modal: "",
        action,
        bindings: shortcuts,
        dismiss: vi.fn(),
        cycleSession: vi.fn(),
      }),
    );
    function tap(timeStamp: number) {
      fireEvent.keyDown(window, { key: "Shift" });
      const release = new KeyboardEvent("keyup", {
        key: "Shift",
        bubbles: true,
      });
      Object.defineProperty(release, "timeStamp", { value: timeStamp });
      fireEvent(window, release);
    }
    const originMs = 100;
    for (const [first, gap, elapsed, expected] of cases) {
      fireEvent.blur(window);
      action.mockClear();
      if (first === "tap") tap(originMs);
      if (gap === "ime") {
        fireEvent.compositionStart(document.body);
        tap(originMs);
        fireEvent.compositionEnd(document.body);
      }
      if (gap === "blur") fireEvent.blur(window);
      if (gap === "other") fireEvent.keyDown(window, { key: "a" });
      if (gap === "modified") {
        fireEvent.keyDown(window, { key: "Shift", ctrlKey: true });
        fireEvent.keyUp(window, { key: "Shift", ctrlKey: true });
      }
      tap(originMs + elapsed);
      expect(
        action.mock.calls,
        JSON.stringify({ first, gap, elapsed }),
      ).toEqual(expected === "open" ? [["Search everywhere"]] : []);
    }
  },
  quintTimeoutMs,
);
