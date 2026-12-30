// @vitest-environment jsdom
import {
  cleanup,
  render,
  screen,
  fireEvent,
  waitFor,
} from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { afterEach, expect, it, vi } from "vitest";
import { restoreBindings, shortcuts } from "./keyboard.ts";
import { Settings } from "./Settings.tsx";

afterEach(() => {
  cleanup();
  localStorage.clear();
  vi.unstubAllGlobals();
});
it("重複したショートカットを拒否し、未使用のキーの組み合わせは受け付ける", async () => {
  const user = userEvent.setup();
  const fail = vi.fn(),
    bind = vi.fn(() => true);
  render(
    <Settings dirty={false} bindings={shortcuts} fail={fail} bind={bind} />,
  );
  await user.click(screen.getByRole("textbox", { name: "すべてを検索" }));
  await user.keyboard("{Control>}{Shift>}p{/Shift}{/Control}");
  expect(bind).not.toHaveBeenCalled();
  expect(fail).toHaveBeenCalledWith(
    expect.stringContaining("コマンドパレット"),
  );
  await user.keyboard("{Control>}y{/Control}");
  expect(bind).toHaveBeenCalledWith(
    {
      ...shortcuts,
      "Search everywhere": "Ctrl+Y",
    },
    [],
  );
  expect(fail).toHaveBeenLastCalledWith("");
});
it("未保存の編集があれば別の言語で再読み込みしない", async () => {
  const user = userEvent.setup();
  const fail = vi.fn();
  render(<Settings dirty bindings={shortcuts} fail={fail} bind={vi.fn()} />);
  await user.selectOptions(screen.getByRole("combobox"), "en");
  expect(fail).toHaveBeenCalledWith("先にファイルを保存してください");
  expect(localStorage.getItem("grove.locale")).toBeNull();
});

it("端末を開いた後は未保存の編集を残し、次回起動時の言語を選び直せる", () => {
  const fail = vi.fn();
  const settings = (
    <Settings
      dirty
      hasOpenedTerminal
      bindings={shortcuts}
      bind={vi.fn()}
      fail={fail}
    />
  );
  try {
    const first = render(settings);
    fireEvent.change(screen.getByRole("combobox"), { target: { value: "en" } });
    expect(localStorage.getItem("grove.locale")).toBe("en");
    first.unmount();
    render(settings);
    expect(screen.getByRole<HTMLSelectElement>("combobox").value).toBe("en");
    expect(screen.getByRole("status").textContent).toContain("次回起動時");
    fireEvent.change(screen.getByRole("combobox"), { target: { value: "ja" } });
    expect(localStorage.getItem("grove.locale")).toBe("ja");
    expect(fail).not.toHaveBeenCalled();
  } finally {
    localStorage.removeItem("grove.locale");
  }
});

it("セッション移動とIME変換のキーは割り当てを拒否し、通常のTabは許可する", () => {
  const bind = vi.fn(),
    fail = vi.fn();
  render(
    <Settings dirty={false} bindings={shortcuts} bind={bind} fail={fail} />,
  );
  const field = screen.getByRole("textbox", { name: "すべてを検索" });
  expect(fireEvent.keyDown(field, { key: "Tab" })).toBe(true);
  expect(fail).not.toHaveBeenCalled();
  fireEvent.keyDown(field, { key: "Tab", ctrlKey: true, shiftKey: true });
  expect(fail).toHaveBeenCalledWith(expect.stringContaining("Ctrl+Tab"));
  fireEvent.keyDown(field, { key: "Enter", altKey: true, isComposing: true });
  fireEvent.keyDown(field, { key: "Process", ctrlKey: true });
  fireEvent.keyDown(field, { key: "Dead", altKey: true });
  fireEvent.keyDown(field, { key: "f", ctrlKey: true, keyCode: 229 });
  expect(bind).not.toHaveBeenCalled();
});

it("表示言語を保存できないときは再読み込みせず、言語設定を元に戻して原因を通知する", () => {
  const fail = vi.fn();
  const storage = vi
    .spyOn(Storage.prototype, "setItem")
    .mockImplementation(() => {
      throw new Error("storage unavailable");
    });
  try {
    render(
      <Settings
        dirty={false}
        bindings={shortcuts}
        bind={vi.fn()}
        fail={fail}
      />,
    );
    const setting = screen.getByRole<HTMLSelectElement>("combobox");
    fireEvent.change(setting, { target: { value: "en" } });
    expect(setting.value).toBe("ja");
    expect(fail).toHaveBeenCalledExactlyOnceWith(
      expect.stringContaining("言語"),
    );
  } finally {
    storage.mockRestore();
  }
});

it.each([
  [{ ctrlKey: true, key: "s" }, "保存"],
  [{ metaKey: true, key: "S" }, "保存"],
  [{ altKey: true, key: "c" }, "コメント"],
] as const)(
  "エディター専用のキー %j を全体検索に割り当てない",
  (keyEvent, purpose) => {
    const bind = vi.fn(),
      fail = vi.fn();
    render(
      <Settings dirty={false} bindings={shortcuts} bind={bind} fail={fail} />,
    );
    expect(
      fireEvent.keyDown(
        screen.getByRole("textbox", { name: "すべてを検索" }),
        keyEvent,
      ),
    ).toBe(false);
    expect(bind).not.toHaveBeenCalled();
    expect(fail).toHaveBeenCalledWith(expect.stringContaining(purpose));
  },
);

it("予約済みの保存キーに連鎖する割り当てだけを初期値に戻し、別のキー交換は残す", () => {
  const saved = {
    "Search everywhere": "Ctrl+S",
    Commands: shortcuts["Search everywhere"],
    Review: shortcuts.Commands,
    Files: shortcuts["Run tasks"],
    "Run tasks": shortcuts.Files,
  };
  expect(restoreBindings(saved)).toEqual({
    ...shortcuts,
    Files: saved.Files,
    "Run tasks": saved["Run tasks"],
  });
});

it("壊れた設定で通常の文字入力を全体操作に割り当てない", () => {
  expect(restoreBindings({ Commands: "A", Review: "Enter" })).toEqual(
    shortcuts,
  );
});

it("言語設定に必要な容量が足りないときは最近開いたファイルの履歴を解放する", () => {
  const recent = "grove.recentFiles";
  localStorage.setItem(recent, "[]");
  const original = Storage.prototype.setItem;
  const write = vi
    .spyOn(Storage.prototype, "setItem")
    .mockImplementation(function (this: Storage, key, value) {
      if (key === "grove.locale" && this.getItem(recent) !== null)
        throw new DOMException("full", "QuotaExceededError");
      original.call(this, key, value);
    });
  try {
    const fail = vi.fn();
    render(
      <Settings
        dirty={false}
        hasOpenedTerminal
        bindings={shortcuts}
        bind={vi.fn()}
        fail={fail}
      />,
    );
    fireEvent.change(screen.getByRole("combobox"), { target: { value: "en" } });
    expect(localStorage.getItem("grove.locale")).toBe("en");
    expect(localStorage.getItem(recent)).toBeNull();
    expect(fail).not.toHaveBeenCalled();
  } finally {
    write.mockRestore();
    localStorage.removeItem("grove.locale");
    localStorage.removeItem(recent);
  }
});

it("本文検索が追加されても以前の Ctrl+Shift+F の割り当てを復元する", () => {
  const restored = restoreBindings({ "Focus prompt": "Ctrl+Shift+F" });
  expect(restored["Focus prompt"]).toBe("Ctrl+Shift+F");
  expect(restored["Find in worktree"]).toBe("");
});

it("空の実行キーは初期値に戻し、本文検索へのキーの付け替えは保つ", () => {
  const moved = {
    "Find in worktree": "Ctrl+Alt+F",
    Files: "Ctrl+Alt+K",
    "Key bindings": "Ctrl+Alt+Y",
  };
  expect(restoreBindings({ ...moved, "Run tasks": "" })).toEqual({
    ...shortcuts,
    ...moved,
  });
});

it.each([false, true])(
  "端末を開く前の言語変更は設定を書いてから再読み込みを求める（再読み込み失敗＝%s）",
  async (rejectReload) => {
    const localeAtReload: (string | null)[] = [];
    const reloadRenderer = vi.fn(async () => {
      localeAtReload.push(localStorage.getItem("grove.locale"));
      if (rejectReload) throw Error("renderer unavailable");
    });
    vi.stubGlobal("grove", { reloadRenderer });
    const fail = vi.fn();
    render(
      <Settings
        dirty={false}
        bindings={shortcuts}
        fail={fail}
        bind={vi.fn()}
      />,
    );
    await userEvent.setup().selectOptions(screen.getByRole("combobox"), "en");
    expect(localeAtReload).toEqual(["en"]);
    const failureMessages = rejectReload
      ? [["画面を再読み込みできませんでした。"]]
      : [];
    await waitFor(() => expect(fail.mock.calls).toEqual(failureMessages));
  },
);

it("キーを押し続けた場合と修飾のない文字入力を割り当てず、初期設定に戻せる", async () => {
  const bind = vi.fn(() => true);
  const fail = vi.fn();
  render(
    <Settings
      dirty={false}
      bindings={{ ...shortcuts, "Search everywhere": "Ctrl+Y" }}
      bind={bind}
      fail={fail}
    />,
  );
  const search = screen.getByRole("textbox", { name: "すべてを検索" });
  fireEvent.keyDown(search, { key: "x", ctrlKey: true, repeat: true });
  fireEvent.keyDown(search, { key: "x" });
  expect(bind).not.toHaveBeenCalled();
  await userEvent
    .setup()
    .click(screen.getByRole("button", { name: "初期設定に戻す" }));
  expect(bind).toHaveBeenCalledExactlyOnceWith(shortcuts, []);
  expect(fail).toHaveBeenCalledExactlyOnceWith("");
});
