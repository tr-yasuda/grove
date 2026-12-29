// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { afterEach, expect, test, vi } from "vitest";
import { textMateBundle } from "../../../test/fixtures/textMate.ts";
import {
  readTextMateSettings,
  saveTextMateSettings,
} from "../editor/textMate/settingsStorage.ts";
import { requestTextMate } from "../editor/textMate/workerClient.ts";
import { TextMateSettings } from "./TextMateSettings.tsx";
import { deferred } from "../../../test/deferred.ts";

vi.mock("../editor/monaco.ts", () => ({
  language: (path: string) =>
    path.endsWith(".js") ? "javascript" : "plaintext",
}));
vi.mock("../editor/textMate/workerClient.ts", () => ({
  requestTextMate: vi.fn(),
}));

const binding = { suffix: ".ml", scope: "source.grove-ml" };
const registered = {
  bundle: textMateBundle,
  enabled: true,
  bindings: [binding],
};

afterEach(() => {
  cleanup();
  localStorage.clear();
  vi.restoreAllMocks();
  vi.resetAllMocks();
  vi.unstubAllGlobals();
});

test("確認した拡張子だけを公開し、登録後の設定を有効化・無効化・解除できる", async () => {
  const invoke = vi.fn().mockResolvedValue(textMateBundle);
  vi.stubGlobal("grove", { invoke });
  vi.mocked(requestTextMate).mockResolvedValue({
    kind: "bindings",
    bindings: [binding, { suffix: ".js", scope: "source.js" }],
  });
  const user = userEvent.setup();
  render(<TextMateSettings />);
  const choose = screen.getByRole("button", {
    name: "TextMate バンドルを選択",
  });
  await user.click(choose);
  expect(invoke).toHaveBeenCalledWith("chooseTextMateBundle");
  await screen.findByRole("button", { name: "バンドルを登録" });
  expect(screen.queryByText(/\.js/)).toBeNull();
  expect(readTextMateSettings()).toBeUndefined();
  await user.click(screen.getByRole("button", { name: "キャンセル" }));
  expect(readTextMateSettings()).toBeUndefined();
  await user.click(
    screen.getByRole("button", { name: "TextMate バンドルを選択" }),
  );
  await user.click(
    await screen.findByRole("button", { name: "バンドルを登録" }),
  );
  expect(readTextMateSettings()).toEqual(registered);
  await user.click(
    screen.getByRole("checkbox", { name: "色付けを有効にする" }),
  );
  expect(readTextMateSettings()).toEqual({ ...registered, enabled: false });
  await user.click(
    screen.getByRole("button", { name: "バンドルの登録を解除" }),
  );
  expect(readTextMateSettings()).toBeUndefined();
});

test("文法検査と入れ替えの保存に失敗しても登録済みの設定を使い続ける", async () => {
  const disabled = { ...registered, enabled: false };
  saveTextMateSettings(disabled);
  vi.stubGlobal("grove", {
    invoke: vi
      .fn()
      .mockResolvedValue({ ...textMateBundle, name: "Replacement.tmbundle" }),
  });
  vi.mocked(requestTextMate)
    .mockResolvedValueOnce({ kind: "unavailable", reason: "grammar" })
    .mockResolvedValueOnce({ kind: "bindings", bindings: [binding] });
  const user = userEvent.setup();
  render(<TextMateSettings />);
  const choose = screen.getByRole("button", {
    name: "TextMate バンドルを選択",
  });
  await user.click(choose);
  expect((await screen.findByRole("alert")).textContent).toContain(
    "読み込めませんでした",
  );
  expect(readTextMateSettings()).toEqual(disabled);
  await user.click(choose);
  const replacement = await screen.findByRole("button", {
    name: "バンドルを入れ替える",
  });
  vi.spyOn(Storage.prototype, "setItem").mockImplementationOnce(() => {
    throw new DOMException("Full", "QuotaExceededError");
  });
  await user.click(replacement);
  expect((await screen.findByRole("alert")).textContent).toContain(
    "保存できませんでした",
  );
  expect(readTextMateSettings()).toEqual(disabled);
  await user.click(replacement);
  expect(readTextMateSettings()).toEqual({
    ...disabled,
    bundle: { ...textMateBundle, name: "Replacement.tmbundle" },
  });
});

test("選択を取り消すか組み込み文法だけのバンドルなら、登録済みの設定を保つ", async () => {
  saveTextMateSettings(registered);
  vi.stubGlobal("grove", {
    invoke: vi
      .fn()
      .mockResolvedValueOnce(undefined)
      .mockResolvedValueOnce(textMateBundle),
  });
  vi.mocked(requestTextMate).mockResolvedValueOnce({
    kind: "bindings",
    bindings: [{ suffix: ".js", scope: "source.js" }],
  });
  const user = userEvent.setup();
  render(<TextMateSettings />);
  const choose = screen.getByRole("button", {
    name: "TextMate バンドルを選択",
  });
  await user.click(choose);
  expect(requestTextMate).not.toHaveBeenCalled();
  expect(screen.queryByRole("alert")).toBeNull();
  await user.click(choose);
  expect((await screen.findByRole("alert")).textContent).toContain(
    "組み込みの文法がない拡張子",
  );
  expect(readTextMateSettings()).toEqual(registered);
});

test("ダイアログを閉じたら選択や検査の結果は登録に使わない", async () => {
  saveTextMateSettings(registered);
  const chooseBundle = deferred<typeof textMateBundle>();
  const invoke = vi.fn().mockReturnValue(chooseBundle.promise);
  vi.stubGlobal("grove", { invoke });
  const user = userEvent.setup();
  const dialog = render(<TextMateSettings />);
  await user.click(
    screen.getByRole("button", { name: "TextMate バンドルを選択" }),
  );
  dialog.unmount();
  chooseBundle.resolve(textMateBundle);
  await chooseBundle.promise;
  expect(requestTextMate).not.toHaveBeenCalled();
  expect(readTextMateSettings()).toEqual(registered);
});
