import type { editor } from "monaco-editor/editor/editor.api.js";
import { expect, it } from "vitest";
import { isMacroInput } from "./editMacroInput.ts";

const range = {
  startLineNumber: 1,
  startColumn: 1,
  endLineNumber: 1,
  endColumn: 1,
};
const insertion = { range, rangeOffset: 0, rangeLength: 0, text: "a" };
const removal = {
  range: { ...range, endColumn: 2 },
  rangeOffset: 0,
  rangeLength: 1,
  text: "",
};
const ordinaryChange: editor.IModelContentChangedEvent = {
  changes: [insertion],
  detailedReasonsChangeLengths: [1],
  eol: "\n",
  isEolChange: false,
  isFlush: false,
  isRedoing: false,
  isUndoing: false,
  versionId: 2,
};

function source(kind: string, detailedSource = "keyboard") {
  return { metadata: { source: "cursor", kind, detailedSource } };
}

function modelEvent(
  detailedReasons: unknown[],
  changes = [insertion],
  detailedReasonsChangeLengths = [1],
) {
  return {
    ...ordinaryChange,
    detailedReasons,
    changes,
    detailedReasonsChangeLengths,
  };
}

function change(reason: ReturnType<typeof source>, changes = [insertion]) {
  return modelEvent([reason], changes);
}

it("操作元を確認できない変更や操作元と範囲の件数が違う変更を拒否する", () => {
  expect(isMacroInput(ordinaryChange, false)).toBe(false);
  expect(isMacroInput(modelEvent([]), false)).toBe(false);
  expect(
    isMacroInput(modelEvent([{ metadata: { source: "unknown" } }]), false),
  ).toBe(false);
  const typed = change(source("type"));
  for (const lengths of [[], [0], [-1], [0.5], [2]]) {
    expect(
      isMacroInput({ ...typed, detailedReasonsChangeLengths: lengths }, false),
    ).toBe(false);
  }
  expect(
    isMacroInput(change(source("type"), [insertion, insertion]), false),
  ).toBe(false);
  expect(
    isMacroInput(
      modelEvent(
        [source("type"), source("executeCommands", "deleteLeft")],
        [insertion, removal],
        [1, 1],
      ),
      false,
    ),
  ).toBe(true);
});

it("入力した文字と明示した削除を許可し、元の本文を挿入し直すコマンドを拒否する", () => {
  expect(isMacroInput(change(source("type")), false)).toBe(true);
  expect(
    isMacroInput(change(source("type"), [{ ...removal, text: "a" }]), false),
  ).toBe(false);
  expect(
    isMacroInput(change(source("paste"), [{ ...removal, text: "a" }]), false),
  ).toBe(true);
  expect(isMacroInput(change(source("cut"), [removal]), false)).toBe(true);
  expect(isMacroInput(change(source("cut")), false)).toBe(false);
  expect(
    isMacroInput(
      change(source("executeCommands", "tab"), [
        { ...insertion, text: "\t  " },
      ]),
      false,
    ),
  ).toBe(true);
  expect(isMacroInput(change(source("executeCommands", "tab")), false)).toBe(
    false,
  );
  expect(
    isMacroInput(
      change(source("executeCommands", "deleteRight"), [removal]),
      false,
    ),
  ).toBe(true);
  expect(
    isMacroInput(change(source("executeCommands", "deleteLeft")), false),
  ).toBe(false);
  expect(
    isMacroInput(
      change(source("executeCommands", "editor.action.moveLinesDownAction"), [
        removal,
      ]),
      false,
    ),
  ).toBe(false);
});

it("IME の入力を変換中だけ許可し、確定時の独立した書き換えを拒否する", () => {
  expect(isMacroInput(change(source("compositionType"), [removal]), true)).toBe(
    true,
  );
  expect(isMacroInput(change(source("compositionType")), false)).toBe(false);
  expect(isMacroInput(change(source("compositionType", "other")), true)).toBe(
    false,
  );
  expect(isMacroInput(change(source("compositionEnd")), true)).toBe(false);
  expect(isMacroInput(change(source("type")), true)).toBe(true);
});
