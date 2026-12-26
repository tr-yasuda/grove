// @vitest-environment jsdom

import {
  cleanup,
  renderHook,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { shortcuts } from "../settings/keyboard.ts";
import { useWorkspaceKeys } from "./useWorkspaceKeys.ts";

function Harness({ action }: { action: () => void }) {
  useWorkspaceKeys({
    modal: "",
    action,
    bindings: shortcuts,
    dismiss: vi.fn(),
    cycleSession: vi.fn(),
  });
  return (
    <textarea
      aria-label="editor"
      onKeyDown={(event) => event.preventDefault()}
    />
  );
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});
it("エディタが処理したShift選択の直後に検索を開かない", () => {
  const action = vi.fn();
  render(<Harness action={action} />);
  const editor = screen.getByRole("textbox");
  vi.spyOn(Date, "now").mockReturnValue(0);
  function shift(select: boolean) {
    fireEvent.keyDown(editor, { key: "Shift" });
    if (select)
      fireEvent.keyDown(editor, { key: "ArrowRight", shiftKey: true });
    fireEvent.keyUp(editor, { key: "Shift" });
  }
  shift(true);
  shift(false);
  expect(action).not.toHaveBeenCalled();
  shift(false);
  expect(action).toHaveBeenCalledExactlyOnceWith("Search everywhere");
});

it("非表示の別セッションがあってもペイン外からShift+F6で現在の端末に移動できる", () => {
  render(
    <>
      <Harness action={vi.fn()} />
      <section className="work">
        <div className="xterm" hidden>
          <textarea aria-label="hidden terminal" />
        </div>
        <div className="xterm" data-testid="active-terminal">
          <textarea aria-label="current terminal" />
        </div>
      </section>
    </>,
  );
  // jsdom has no layout. Give only the visible terminal a client rect.
  const visible = screen.getByTestId("active-terminal");
  Object.defineProperty(visible, "getClientRects", {
    value: () => [new DOMRect()],
  });
  const editor = screen.getByRole("textbox", { name: "editor" });
  editor.focus();
  fireEvent.keyDown(editor, { key: "F6", shiftKey: true });
  expect(document.activeElement).toBe(
    screen.getByRole("textbox", { name: "current terminal" }),
  );
});

it("修飾キー付きのF6割り当てを尊重し、IMEイベントや別の操作を挟んだShiftの連打は無視する", () => {
  const action = vi.fn();
  renderHook(() =>
    useWorkspaceKeys({
      action,
      modal: "",
      bindings: { ...shortcuts, Commands: "Ctrl+F6" },
      cycleSession: vi.fn(),
      dismiss: vi.fn(),
    }),
  );
  render(<input />);
  const field = screen.getByRole("textbox");
  fireEvent.keyDown(field, { key: "F6", ctrlKey: true });
  expect(action).toHaveBeenCalledExactlyOnceWith("Commands");
  action.mockClear();
  fireEvent.keyDown(field, { key: "k", ctrlKey: true, keyCode: 229 });
  fireEvent.keyDown(field, { key: "Shift" });
  fireEvent.keyUp(field, { key: "Shift", isComposing: true });
  fireEvent.keyDown(field, { key: "Shift" });
  fireEvent.keyUp(field, { key: "Shift" });
  fireEvent.blur(window);
  fireEvent.keyDown(field, { key: "Shift" });
  fireEvent.keyUp(field, { key: "Shift" });
  expect(action).not.toHaveBeenCalled();
});

it("描画でイベントの処理が遅れてもShiftを実際に離した時刻で連打を判定する", () => {
  const action = vi.fn();
  render(<Harness action={action} />);
  const editor = screen.getByRole("textbox");
  const clock = vi.spyOn(Date, "now");
  function shiftAt(timeStamp: number, deliveredAt: number) {
    clock.mockReturnValue(deliveredAt);
    fireEvent.keyDown(editor, { key: "Shift" });
    const release = new KeyboardEvent("keyup", { key: "Shift", bubbles: true });
    Object.defineProperty(release, "timeStamp", { value: timeStamp });
    fireEvent(editor, release);
  }
  shiftAt(10, 10);
  shiftAt(150, 800);
  expect(action).toHaveBeenCalledExactlyOnceWith("Search everywhere");
  action.mockClear();
  shiftAt(900, 901);
  expect(action).not.toHaveBeenCalled();
});

it("IMEの変換中にフラグのないキーが届いても、検索・ペイン移動・セッション切替を行わない", () => {
  const action = vi.fn(),
    cycleSession = vi.fn(),
    dismiss = vi.fn();
  renderHook(() =>
    useWorkspaceKeys({
      action,
      modal: "",
      bindings: shortcuts,
      cycleSession,
      dismiss,
    }),
  );
  render(<input />);
  const field = screen.getByRole("textbox");
  field.focus();
  const shift = () => {
    fireEvent.keyDown(field, { key: "Shift" });
    fireEvent.keyUp(field, { key: "Shift" });
  };
  shift();
  fireEvent.compositionStart(field);
  shift();
  shift();
  fireEvent.keyDown(field, { key: "Tab", ctrlKey: true });
  fireEvent.keyDown(field, { key: "Escape" });
  expect(fireEvent.keyDown(field, { key: "F6" })).toBe(true);
  fireEvent.compositionEnd(field);
  shift();
  expect(action).not.toHaveBeenCalled();
  expect(cycleSession).not.toHaveBeenCalled();
  expect(dismiss).not.toHaveBeenCalled();
  fireEvent.keyDown(field, { key: "Tab", ctrlKey: true });
  expect(cycleSession).toHaveBeenCalledExactlyOnceWith(false);
});

it.each([false, true])(
  "GitHub 表示中も中央ペインに F6 で移動する（逆順 %s）",
  (reverse) => {
    render(
      <>
        <Harness action={vi.fn()} />
        <section data-github-panel>
          <button className="selected" disabled>
            処理中
          </button>
          <button>再読み込み</button>
        </section>
      </>,
    );
    const button = screen.getByRole("button", { name: "再読み込み" });
    Object.defineProperty(button.parentElement, "getClientRects", {
      value: () => [new DOMRect()],
    });
    const editor = screen.getByRole("textbox");
    editor.focus();
    fireEvent.keyDown(editor, { key: "F6", shiftKey: reverse });
    expect(document.activeElement).toBe(button);
  },
);

it("IMEや別欄の入力を妨げず、ファイル構造より設定済みのショートカットを優先する", () => {
  const action = vi.fn();
  const openOutline = vi.fn();
  const { rerender } = renderHook(
    ({ bindings }) =>
      useWorkspaceKeys({
        modal: "",
        action,
        bindings,
        dismiss: vi.fn(),
        cycleSession: vi.fn(),
      }),
    { initialProps: { bindings: shortcuts } },
  );
  render(
    <>
      <div className="grove-code">
        <button type="button" data-file-outline onClick={openOutline}>
          ファイル構造
        </button>
        <div className="gc-host gc-file-host">
          <textarea aria-label="ファイル本文" />
        </div>
      </div>
      <textarea aria-label="依頼欄" />
    </>,
  );
  const outlineKey = { key: "O", ctrlKey: true, shiftKey: true };
  const editor = screen.getByRole("textbox", { name: "ファイル本文" });
  expect(
    fireEvent.keyDown(
      screen.getByRole("textbox", { name: "依頼欄" }),
      outlineKey,
    ),
  ).toBe(true);
  fireEvent.compositionStart(editor);
  expect(fireEvent.keyDown(editor, outlineKey)).toBe(true);
  fireEvent.compositionEnd(editor);
  expect(fireEvent.keyDown(editor, { ...outlineKey, keyCode: 229 })).toBe(true);
  expect(fireEvent.keyDown(editor, { ...outlineKey, metaKey: true })).toBe(
    true,
  );
  expect(
    fireEvent.keyDown(editor, { ...outlineKey, ctrlKey: false, metaKey: true }),
  ).toBe(true);
  expect(openOutline).not.toHaveBeenCalled();
  expect(action).not.toHaveBeenCalled();
  expect(fireEvent.keyDown(editor, outlineKey)).toBe(false);
  expect(openOutline).toHaveBeenCalledOnce();
  rerender({ bindings: { ...shortcuts, Commands: "Ctrl+Shift+O" } });
  fireEvent.keyDown(editor, outlineKey);
  expect(action).toHaveBeenCalledExactlyOnceWith("Commands");
  expect(openOutline).toHaveBeenCalledOnce();
});
