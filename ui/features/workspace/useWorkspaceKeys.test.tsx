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
  function shift(select: boolean, timeStamp: number) {
    fireEvent.keyDown(editor, { key: "Shift" });
    if (select)
      fireEvent.keyDown(editor, { key: "ArrowRight", shiftKey: true });
    const release = new KeyboardEvent("keyup", { key: "Shift", bubbles: true });
    Object.defineProperty(release, "timeStamp", { value: timeStamp });
    fireEvent(editor, release);
  }
  shift(true, 100);
  shift(false, 200);
  expect(action).not.toHaveBeenCalled();
  shift(false, 300);
  expect(action).toHaveBeenCalledExactlyOnceWith("Search everywhere");
});

it("確認ダイアログを操作中はワークスペースのショートカットが割り込まない", () => {
  const action = vi.fn(),
    cycleSession = vi.fn(),
    dismiss = vi.fn();
  renderHook(() =>
    useWorkspaceKeys({
      modal: "",
      action,
      bindings: shortcuts,
      dismiss,
      cycleSession,
    }),
  );
  const pane = render(
    <dialog open aria-label="操作の確認">
      <button>取り消す</button>
    </dialog>,
  );
  const cancel = screen.getByRole("button", { name: "取り消す" });
  cancel.focus();
  for (const key of [
    { key: "F6" },
    { key: "Tab", ctrlKey: true },
    { key: "Escape" },
    { key: "P", ctrlKey: true, shiftKey: true },
    { key: "Shift" },
  ]) {
    expect(fireEvent.keyDown(cancel, key)).toBe(true);
    fireEvent.keyUp(cancel, key);
  }
  expect(document.activeElement).toBe(cancel);
  expect(action).not.toHaveBeenCalled();
  expect(dismiss).not.toHaveBeenCalled();
  expect(cycleSession).not.toHaveBeenCalled();
  pane.rerender(<button>セッション</button>);
  const session = screen.getByRole("button", { name: "セッション" });
  expect(
    fireEvent.keyDown(session, { key: "Tab", ctrlKey: true, shiftKey: true }),
  ).toBe(false);
  expect(cycleSession).toHaveBeenCalledExactlyOnceWith(true);
  fireEvent.keyDown(session, { key: "Escape" });
  expect(dismiss).toHaveBeenCalledOnce();
});

it("F6で操作のないペインを飛ばし、承認待ちのペインでは拒否にフォーカスする", () => {
  render(
    <>
      <Harness action={vi.fn()} />
      <section className="sessions" aria-label="セッション一覧" />
      <section className="activity" aria-label="履歴">
        <div className="ask">
          <button data-decision="accept">許可</button>
          <button data-decision="decline">拒否</button>
        </div>
        <textarea id="prompt" aria-label="依頼" />
      </section>
    </>,
  );
  for (const name of ["セッション一覧", "履歴"])
    Object.defineProperty(
      screen.getByRole("region", { name }),
      "getClientRects",
      {
        value: () => [new DOMRect()],
      },
    );
  const outside = screen.getByRole("textbox", { name: "editor" });
  outside.focus();
  expect(fireEvent.keyDown(outside, { key: "F6" })).toBe(false);
  expect(document.activeElement).toBe(
    screen.getByRole("button", { name: "拒否" }),
  );
});

it("埋め込み検索欄の複数カーソル操作とエディター内IME中の操作を遮断する", () => {
  const action = vi.fn();
  const receiver = vi.fn();
  renderHook(() =>
    useWorkspaceKeys({
      modal: "",
      action,
      bindings: shortcuts,
      dismiss: vi.fn(),
      cycleSession: vi.fn(),
    }),
  );
  const pane = render(
    <div className="gc-host gc-file-host">
      <div className="find-widget">
        <input aria-label="本文内検索" onKeyDown={receiver} />
      </div>
      <textarea aria-label="本文" onKeyDown={receiver} />
    </div>,
  );
  const occurrence = { key: "d", ctrlKey: true };
  const find = screen.getByRole("textbox", { name: "本文内検索" });
  expect(fireEvent.keyDown(find, occurrence)).toBe(false);
  const body = screen.getByRole("textbox", { name: "本文" });
  pane.rerender(
    <div className="gc-host gc-file-host" data-editor-composing>
      <div className="find-widget">
        <input aria-label="本文内検索" onKeyDown={receiver} />
      </div>
      <textarea aria-label="本文" onKeyDown={receiver} />
    </div>,
  );
  expect(fireEvent.keyDown(body, occurrence)).toBe(true);
  expect(receiver).not.toHaveBeenCalled();
  expect(action).not.toHaveBeenCalled();
});

it("エディターでファイル構造のショートカットを押し続けても一度だけ表示を開く", () => {
  const show = vi.fn();
  renderHook(() =>
    useWorkspaceKeys({
      modal: "",
      action: vi.fn(),
      bindings: shortcuts,
      dismiss: vi.fn(),
      cycleSession: vi.fn(),
    }),
  );
  render(
    <div className="grove-code">
      <button type="button" data-file-outline onClick={show}>
        ファイル構造
      </button>
      <div className="gc-host gc-file-host">
        <textarea aria-label="本文" />
      </div>
    </div>,
  );
  const body = screen.getByRole("textbox", { name: "本文" });
  const shortcut = { key: "O", ctrlKey: true, shiftKey: true };
  fireEvent.keyDown(body, shortcut);
  expect(fireEvent.keyDown(body, { ...shortcut, repeat: true })).toBe(false);
  expect(show).toHaveBeenCalledOnce();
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

it("後置テンプレートのキーは IME に渡し、設定済みのショートカットを優先する", () => {
  const action = vi.fn();
  const editorKey = vi.fn();
  renderHook(() =>
    useWorkspaceKeys({
      modal: "",
      action,
      bindings: { ...shortcuts, Commands: "Ctrl+Alt+Enter" },
      dismiss: vi.fn(),
      cycleSession: vi.fn(),
    }),
  );
  render(
    <div className="gc-host gc-file-host">
      <textarea onKeyDown={editorKey} />
    </div>,
  );
  const editor = screen.getByRole("textbox");
  const enter = { key: "Enter", ctrlKey: true, altKey: true };
  fireEvent.compositionStart(editor);
  expect(fireEvent.keyDown(editor, enter)).toBe(true);
  fireEvent.compositionEnd(editor);
  expect(fireEvent.keyDown(editor, enter)).toBe(false);
  expect(editorKey).not.toHaveBeenCalled();
  expect(action).toHaveBeenCalledExactlyOnceWith("Commands");
});

it("追加したショートカットを端末とエディターの検索・IMEに渡し、本文を編集中はコマンドを開ける", () => {
  const action = vi.fn();
  renderHook(() =>
    useWorkspaceKeys({
      modal: "",
      bindings: shortcuts,
      presetAliases: [{ action: "Commands", binding: "Ctrl+3" }],
      action,
      cycleSession: vi.fn(),
      dismiss: vi.fn(),
    }),
  );
  render(
    <>
      <div className="xterm">
        <textarea aria-label="ターミナル入力" />
      </div>
      <div className="gc-host" data-editor-composing="true">
        <textarea aria-label="IME 変換中の本文" />
      </div>
      <div className="gc-host">
        <div className="find-widget">
          <input aria-label="エディター内の検索" />
        </div>
        <textarea aria-label="エディターの本文" />
      </div>
    </>,
  );
  const key = { key: "3", ctrlKey: true };
  for (const name of [
    "ターミナル入力",
    "IME 変換中の本文",
    "エディター内の検索",
  ])
    expect(fireEvent.keyDown(screen.getByRole("textbox", { name }), key)).toBe(
      true,
    );
  expect(action).not.toHaveBeenCalled();
  const editor = screen.getByRole("textbox", { name: "エディターの本文" });
  expect(fireEvent.keyDown(editor, { ...key, isComposing: true })).toBe(true);
  expect(fireEvent.keyDown(editor, { ...key, repeat: true })).toBe(true);
  expect(action).not.toHaveBeenCalled();
  expect(fireEvent.keyDown(editor, key)).toBe(false);
  expect(action).toHaveBeenCalledExactlyOnceWith("Commands");
});
