// @vitest-environment jsdom
import { cleanup, render, screen, fireEvent } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { Settings } from "./Settings.tsx";
import { useKeyboardSettings } from "./useKeyboardSettings.ts";

afterEach(() => {
  vi.restoreAllMocks();
  cleanup();
  localStorage.clear();
});

function Preferences({ fail }: { fail: (message: string) => void }) {
  const { bindings, presetAliases, saveKeyboardSettings } =
    useKeyboardSettings();
  return (
    <Settings
      dirty={false}
      bindings={bindings}
      presetAliases={presetAliases}
      bind={saveKeyboardSettings}
      fail={fail}
    />
  );
}

it.each(["QuotaExceededError", "SecurityError"])(
  "%s でも選択と履歴を維持し、再試行後に追加したキーだけを個別に外せる",
  (failure) => {
    const fail = vi.fn();
    const saved = JSON.stringify({
      "Focus prompt": "Ctrl+Shift+F",
      Commands: "Ctrl+Y",
    });
    const recent = JSON.stringify([{ path: "src/app.ts", line: 12 }]);
    localStorage.setItem("grove.recentFiles", recent);
    localStorage.setItem("bindings", saved);
    const view = render(<Preferences fail={fail} />);
    const option = (name: RegExp) =>
      screen.getByRole<HTMLInputElement>("checkbox", { name });
    const commands = /コマンドパレット\s*Ctrl\+3/u;
    const search = /すべてを検索\s*Ctrl\+T/u;
    expect(option(/作業ツリー内を検索\s*Ctrl\+Shift\+F/u).disabled).toBe(true);
    fireEvent.click(option(commands));
    fireEvent.click(option(search));
    const apply = screen.getByRole("button", {
      name: "選んだショートカットを追加",
    });
    const write = vi
      .spyOn(Storage.prototype, "setItem")
      .mockImplementation(() => {
        throw new DOMException("blocked", failure);
      });
    fireEvent.click(apply);
    write.mockRestore();
    expect(screen.getByRole("alert").textContent).toContain(
      "保存できませんでした",
    );
    expect(option(commands).checked).toBe(true);
    expect(option(search).disabled).toBe(false);
    expect(localStorage.getItem("bindings")).toBe(saved);
    expect(localStorage.getItem("grove.recentFiles")).toBe(recent);
    fireEvent.click(apply);
    expect(screen.queryByRole("alert")).toBeNull();
    view.unmount();
    render(<Preferences fail={fail} />);
    expect(option(commands).disabled).toBe(true);
    expect(option(search).checked).toBe(true);
    const current = screen.getByRole<HTMLInputElement>("textbox", {
      name: "コマンドパレット",
    });
    fireEvent.keyDown(current, { key: "t", ctrlKey: true });
    expect(fail).toHaveBeenLastCalledWith(
      expect.stringContaining("すべてを検索"),
    );
    expect(current.value).toBe("Ctrl+Y");
    fireEvent.click(
      screen.getByRole("button", { name: "コマンドパレット Ctrl+3 を解除" }),
    );
    expect(fail).toHaveBeenLastCalledWith("");
    expect(option(commands).checked).toBe(false);
    expect(option(search).checked).toBe(true);
    expect(current.value).toBe("Ctrl+Y");
  },
);

it("候補の保存に失敗した後、初期設定を保存できたときだけ選択とエラーを消す", () => {
  const fail = vi.fn();
  render(<Preferences fail={fail} />);
  const option = screen.getByRole<HTMLInputElement>("checkbox", {
    name: /コマンドパレット\s*Ctrl\+3/u,
  });
  fireEvent.click(option);
  const reset = screen.getByRole("button", { name: "初期設定に戻す" });
  const write = vi
    .spyOn(Storage.prototype, "setItem")
    .mockImplementation(() => {
      throw new DOMException("full", "QuotaExceededError");
    });
  fireEvent.click(
    screen.getByRole("button", { name: "選んだショートカットを追加" }),
  );
  fireEvent.click(reset);
  expect(option.checked).toBe(true);
  expect(screen.getByRole("alert").textContent).toContain(
    "保存できませんでした",
  );
  write.mockRestore();
  fireEvent.click(reset);
  expect(screen.queryByRole("alert")).toBeNull();
  expect(
    screen.getByRole<HTMLInputElement>("checkbox", {
      name: /コマンドパレット\s*Ctrl\+3/u,
    }).checked,
  ).toBe(false);
});
