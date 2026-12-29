// @vitest-environment jsdom
import { beforeEach, expect, test, vi } from "vitest";
import { textMateBundle } from "../../../../test/fixtures/textMate.ts";
import {
  readTextMateSettings,
  saveTextMateSettings,
  subscribeTextMate,
} from "./settingsStorage.ts";

const valid = {
  enabled: true,
  bundle: textMateBundle,
  bindings: [{ suffix: ".ml", scope: "source.grove-ml" }],
};

beforeEach(() => localStorage.clear());

test("登録・無効化・解除をプロファイルに保存し、開いているペインにも知らせる", () => {
  const changed = vi.fn();
  const unsubscribe = subscribeTextMate(changed);
  saveTextMateSettings(valid);
  expect(readTextMateSettings()).toEqual(valid);
  expect(readTextMateSettings()).toBe(readTextMateSettings());
  saveTextMateSettings({ ...valid, enabled: false });
  expect(readTextMateSettings()).toEqual({ ...valid, enabled: false });
  saveTextMateSettings();
  expect(readTextMateSettings()).toBeUndefined();
  expect(changed).toHaveBeenCalledTimes(3);
  unsubscribe();
  saveTextMateSettings(valid);
  expect(changed).toHaveBeenCalledTimes(3);
});

test("保存に失敗すると以前の設定と利用中の色付けを保つ", () => {
  saveTextMateSettings(valid);
  const changed = vi.fn();
  const unsubscribe = subscribeTextMate(changed);
  const store = vi
    .spyOn(Storage.prototype, "setItem")
    .mockImplementationOnce(() => {
      throw new DOMException("Storage is full", "QuotaExceededError");
    });
  try {
    expect(() => saveTextMateSettings({ ...valid, enabled: false })).toThrow(
      "Storage is full",
    );
    expect(readTextMateSettings()).toEqual(valid);
    expect(changed).not.toHaveBeenCalled();
  } finally {
    unsubscribe();
    store.mockRestore();
  }
});

test("壊れた保存データを設定として扱わない", () => {
  for (const value of [
    "{",
    JSON.stringify({
      ...valid,
      bindings: [{ suffix: "../path", scope: "source.grove-ml" }],
    }),
  ]) {
    localStorage.setItem("grove.textMateBundle", value);
    expect(readTextMateSettings()).toBeUndefined();
  }
});
