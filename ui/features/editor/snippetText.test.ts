import { describe, expect, test } from "vitest";
import { snippetPrefixBeforeCursor, toMonacoSnippet } from "./snippetText.ts";

describe("定型コードの入力欄", () => {
  test("番号付きの欄と終了位置を変換し、同じ番号を保つ", () => {
    expect(toMonacoSnippet("{{2:あと}} {{1:先}} {{2}} {{0}}")).toEqual(
      "${2:あと} ${1:先} ${2} ${0}",
    );
  });

  test("ファイル名やクリップボードを参照する式とバックスラッシュは文字として扱う", () => {
    expect(
      toMonacoSnippet("$CLIPBOARD ${CLIPBOARD} \\ $TM_FILENAME {{1:$NAME}}"),
    ).toEqual(
      "\\$${GROVE_LITERAL:}CLIPBOARD \\$${GROVE_LITERAL:}{CLIPBOARD\\} \\\\ \\$TM_FILENAME ${1:\\$NAME}",
    );
  });

  test("許可した形に一致しない波括弧の式はそのまま使う", () => {
    expect(toMonacoSnippet("{{100}} {{not-a-field}} {{0:value}}")).toEqual(
      String.raw`{{100\}\} {{not-a-field\}\} {{0:value\}\}`,
    );
  });
});

test("CSSの記号を名前から外し、語の途中や長すぎる名前は展開しない", () => {
  expect(snippetPrefixBeforeCursor(".wrap", 5)).toBe("wrap");
  expect(snippetPrefixBeforeCursor("color:wrap", 10)).toBe("wrap");
  expect(snippetPrefixBeforeCursor(".wrap_more", 5)).toBeUndefined();
  expect(snippetPrefixBeforeCursor("x".repeat(33), 33)).toBeUndefined();
  expect(snippetPrefixBeforeCursor("." + "x".repeat(32), 33)).toBe(
    "x".repeat(32),
  );
});
