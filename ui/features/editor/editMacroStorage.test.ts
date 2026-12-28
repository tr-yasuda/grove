// @vitest-environment jsdom
import { afterEach, expect, it } from "vitest";
import {
  readEditMacros,
  removeEditMacro,
  saveEditMacro,
  withinMacroLimit,
} from "./editMacroStorage.ts";

const key = "grove.editor.editMacros";
const change = {
  start: { lineDelta: 0, column: 0 },
  end: { lineDelta: 0, column: 0 },
  text: "x",
};
const macro = { name: "印", steps: [[change]] };

afterEach(() => localStorage.clear());

it("登録された名前を重ねて保存せず、保存済みの内容を返す", () => {
  expect(saveEditMacro(macro)).toEqual([macro]);
  expect(saveEditMacro({ ...macro, steps: [[{ ...change, text: "y" }]] })).toBe(
    "duplicate",
  );
  expect(saveEditMacro({ ...macro, name: " 印 " })).toBe("duplicate");
  expect(readEditMacros()).toEqual([macro]);
});

it("削除の確認後に内容が変わっていれば現在の登録を保つ", () => {
  const changed = { ...macro, steps: [[{ ...change, text: "y" }]] };
  expect(saveEditMacro(changed)).toEqual([changed]);
  expect(removeEditMacro(macro)).toEqual({
    entries: [changed],
    removed: false,
  });
  expect(readEditMacros()).toEqual([changed]);
  const other = { ...macro, name: "別の印" };
  expect(saveEditMacro(other)).toEqual([changed, other]);
  expect(removeEditMacro(changed)).toEqual({ entries: [other], removed: true });
  expect(readEditMacros()).toEqual([other]);
});

it("同じ名前を含む保存データを無効と判断し、原本を上書きしない", () => {
  const invalid = JSON.stringify([macro, macro]);
  localStorage.setItem(key, invalid);
  expect(() => readEditMacros()).toThrow("Duplicate edit macro name");
  expect(() => saveEditMacro({ ...macro, name: "新規" })).toThrow(
    "Duplicate edit macro name",
  );
  expect(localStorage.getItem(key)).toBe(invalid);
});

it("書き込みの上限に達したとき現在の登録を保つ", () => {
  for (let index = 0; index < 24; index++)
    saveEditMacro({ ...macro, name: `印${index}` });
  expect(saveEditMacro(macro)).toBe("full");
  expect(readEditMacros().map(({ name }) => name)).toEqual(
    Array.from({ length: 24 }, (_, index) => `印${index}`),
  );
});

it("一件の記録内の編集箇所と挿入文字数を合計して制限する", () => {
  expect(withinMacroLimit([Array.from({ length: 64 }, () => change)])).toBe(
    true,
  );
  expect(
    withinMacroLimit([Array.from({ length: 64 }, () => change), [change]]),
  ).toBe(false);
  const half = { ...change, text: "x".repeat(4_096) };
  expect(withinMacroLimit([[half, half]])).toBe(true);
  expect(withinMacroLimit([[half, half], [change]])).toBe(false);
  localStorage.setItem(
    key,
    JSON.stringify([{ name: "超過", steps: [[half, half, change]] }]),
  );
  expect(() => readEditMacros()).toThrow(
    "Edit macro recording exceeds its limits",
  );
});

it("正規化されていない改行や累計上限を越えた入力を保存しない", () => {
  saveEditMacro(macro);
  const invalidNewline = { ...change, text: "a\rb" };
  const half = { ...change, text: "x".repeat(4_096) };
  expect(() =>
    saveEditMacro({ name: "単独CR", steps: [[invalidNewline]] }),
  ).toThrow("Edit macro text must use LF");
  expect(() =>
    saveEditMacro({ name: "累計超過", steps: [[half, half, change]] }),
  ).toThrow("Edit macro recording exceeds its limits");
  expect(readEditMacros()).toEqual([macro]);
});
