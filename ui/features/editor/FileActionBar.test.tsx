// @vitest-environment jsdom
import { useState } from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  FileAction,
  FileActionBar,
  FileActionGroup,
  restoreFileActionFocus,
} from "./FileActionBar.tsx";

let notifyResize: (() => void) | undefined;
beforeEach(() => {
  vi.stubGlobal(
    "ResizeObserver",
    class {
      constructor(callback: () => void) {
        notifyResize = callback;
      }
      observe() {}
      disconnect() {
        notifyResize = undefined;
      }
    },
  );
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function setup(isEditorComposing?: () => boolean) {
  const format = vi.fn();
  const save = vi.fn();
  render(
    <FileActionBar
      isEditorComposing={isEditorComposing}
      status={<span>未保存</span>}
      save={<button onClick={save}>保存</button>}
    >
      <FileActionGroup label="編集">
        <FileAction terms="Prettier で整形 Format with Prettier">
          <button onClick={format}>Prettier</button>
        </FileAction>
        <FileAction terms="ドキュメントの整形 Format document">
          <button>ドキュメントの整形</button>
        </FileAction>
        <FileAction terms="定型コード Snippets">
          <button>定型コード</button>
        </FileAction>
      </FileActionGroup>
      <FileActionGroup label="検査とプレビュー">
        <FileAction terms="プレビュー Preview">
          <dialog open aria-label="プレビュー">
            <input aria-label="ダイアログの入力" />
          </dialog>
          <button onKeyDown={(event) => event.preventDefault()}>
            プレビュー
          </button>
        </FileAction>
      </FileActionGroup>
    </FileActionBar>,
  );
  const toggle = screen.getByRole("button", { name: "このファイルの操作" });
  const search = () =>
    screen.getByRole("searchbox", { name: "ファイルの操作を検索" });
  return { toggle, search, format, save };
}

it("本文の変換中は操作一覧を開かず、保存や整形も確定後に受け付ける", () => {
  let composing = true;
  const { toggle, format, save } = setup(() => composing);
  const buttons = [
    toggle,
    screen.getByRole("button", { name: "保存" }),
    screen.getByRole("button", { name: "Prettier" }),
  ];
  for (const button of buttons) {
    expect(fireEvent.pointerDown(button)).toBe(false);
    fireEvent.click(button);
  }
  expect(screen.queryByRole("searchbox")).toBeNull();
  expect(save).not.toHaveBeenCalled();
  expect(format).not.toHaveBeenCalled();
  composing = false;
  for (const button of buttons) {
    expect(fireEvent.pointerDown(button)).toBe(true);
    fireEvent.click(button);
  }
  expect(screen.getByRole("searchbox")).toBe(document.activeElement);
  expect(save).toHaveBeenCalledTimes(1);
  expect(format).toHaveBeenCalledTimes(1);
});

it("日本語の画面で英語の操作名を検索し、同じ編集操作と保存を実行できる", () => {
  const { toggle, search, format, save } = setup();
  const prettier = screen.getByRole("button", { name: "Prettier" });
  fireEvent.click(toggle);
  expect(document.activeElement).toBe(search());
  fireEvent.change(search(), {
    target: { value: "  ＦＯＲＭＡＴ Prettier  " },
  });
  expect(screen.getByRole("button", { name: "Prettier" })).toBe(prettier);
  expect(screen.queryByRole("button", { name: "定型コード" })).toBeNull();
  expect(
    screen.queryByRole("button", { name: "ドキュメントの整形" }),
  ).toBeNull();
  fireEvent.click(prettier);
  fireEvent.click(screen.getByRole("button", { name: "保存" }));
  expect(format).toHaveBeenCalledTimes(1);
  expect(save).toHaveBeenCalledTimes(1);
  expect(screen.getByText("未保存")).toBeTruthy();
  fireEvent.keyDown(search(), { key: "Escape" });
  expect(document.activeElement).toBe(toggle);
  expect(toggle.getAttribute("aria-expanded")).toBe("false");
  expect(screen.getByRole("button", { name: "定型コード" })).toBeTruthy();
  fireEvent.keyDown(toggle, { key: "Escape" });
  fireEvent.click(toggle);
  expect((search() as HTMLInputElement).value).toBe("");
});

it("IME とダイアログの Esc は一覧を閉じず、入口の再操作で閉じられる", () => {
  const { toggle, search } = setup();
  fireEvent.click(toggle);
  fireEvent.keyDown(search(), { key: "Enter" });
  fireEvent.keyDown(search(), { key: "Escape", isComposing: true });
  fireEvent.keyDown(screen.getByRole("textbox", { name: "ダイアログの入力" }), {
    key: "Escape",
  });
  fireEvent.keyDown(screen.getByRole("button", { name: "プレビュー" }), {
    key: "Escape",
  });
  expect(toggle.getAttribute("aria-expanded")).toBe("true");
  fireEvent.click(toggle);
  expect(toggle.getAttribute("aria-expanded")).toBe("false");
  expect(document.activeElement).toBe(toggle);
});

it("操作を閉じると元のボタンへ戻り、絞り込み中にボタンが隠れていれば検索欄へ戻る", () => {
  const { toggle, search } = setup();
  const opener = screen.getByRole<HTMLButtonElement>("button", {
    name: "Prettier",
  });
  restoreFileActionFocus(opener);
  expect(document.activeElement).toBe(opener);

  fireEvent.click(toggle);
  fireEvent.change(search(), { target: { value: "Snippets" } });
  screen.getByRole("button", { name: "定型コード" }).focus();
  restoreFileActionFocus(opener);
  expect(document.activeElement).toBe(search());

  fireEvent.click(toggle);
  opener.disabled = true;
  screen.getByRole("button", { name: "定型コード" }).focus();
  restoreFileActionFocus(opener);
  expect(document.activeElement).toBe(toggle);
  restoreFileActionFocus(document.createElement("button"));
  expect(document.activeElement).toBe(toggle);
});

it("Tab で移動した操作の名前が操作帯の端からはみ出すと表示位置を合わせる", () => {
  const { toggle } = setup();
  const action = screen.getByRole("button", { name: "Prettier" });
  const strip = action.closest<HTMLElement>(".gc-file-action-groups")!;
  vi.spyOn(action, "matches").mockReturnValue(true);
  vi.spyOn(strip, "getBoundingClientRect").mockReturnValue(
    new DOMRect(10, 0, 100, 25),
  );
  const bounds = vi.spyOn(action, "getBoundingClientRect");

  bounds.mockReturnValue(new DOMRect(31.5, 0, 81, 25));
  fireEvent.focusIn(action);
  expect(strip.scrollLeft).toBe(3);
  bounds.mockReturnValue(new DOMRect(8.5, 0, 81, 25));
  fireEvent.focusIn(action);
  expect(strip.scrollLeft).toBe(1);
  bounds.mockReturnValue(new DOMRect(10, 0, 81, 25));
  fireEvent.focusIn(action);
  expect(strip.scrollLeft).toBe(1);

  action.focus();
  bounds.mockReturnValue(new DOMRect(31.5, 0, 81, 25));
  notifyResize?.();
  expect(strip.scrollLeft).toBe(4);

  fireEvent.click(toggle);
  bounds.mockReturnValue(new DOMRect(31.5, 0, 81, 25));
  fireEvent.focusIn(action);
  expect(strip.scrollLeft).toBe(4);
});

it("実行中の名前で絞り込んだ操作が終わり、ボタンが消えたら検索欄へ戻る", () => {
  function PreviewAction() {
    const [showing, setShowing] = useState(true);
    return (
      <FileAction terms={showing ? "プレビュー 閉じる" : "プレビュー"}>
        <button onClick={() => setShowing(false)}>
          {showing ? "閉じる" : "プレビュー"}
        </button>
      </FileAction>
    );
  }
  render(
    <FileActionBar status="保存済み" save={null}>
      <FileActionGroup label="検査とプレビュー">
        <PreviewAction />
      </FileActionGroup>
    </FileActionBar>,
  );
  fireEvent.click(screen.getByRole("button", { name: "このファイルの操作" }));
  const search = screen.getByRole("searchbox", {
    name: "ファイルの操作を検索",
  });
  fireEvent.change(search, { target: { value: "閉じる" } });
  const close = screen.getByRole("button", { name: "閉じる" });
  close.focus();
  fireEvent.click(close);
  expect(screen.queryByRole("button", { name: "閉じる" })).toBeNull();
  expect(screen.queryByRole("button", { name: "プレビュー" })).toBeNull();
  expect(document.activeElement).toBe(search);
  expect((search as HTMLInputElement).value).toBe("閉じる");
});
