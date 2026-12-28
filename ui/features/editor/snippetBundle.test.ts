import { describe, expect, it } from "vitest";
import { parseSnippetBundle, serializeSnippetBundle } from "./snippetBundle.ts";

const entry = {
  name: "clipboard",
  body: "{{1:ref}}\r\n\t$CLIPBOARD ${USER}😀{{0}}",
};

function packageText(
  snippets: unknown,
  version = 1,
  format = "grove-snippets",
) {
  return JSON.stringify({ format, version, snippets });
}

describe("定型コードの共有形式", () => {
  it("改行・タブ・外部変数・補助平面の文字を本文の文字列として読み込む", () => {
    expect(parseSnippetBundle(packageText([entry]))).toEqual({
      snippets: [entry],
    });
  });

  it("補助平面の文字も通常の登録と同じ UTF-16 コード単位で数える", () => {
    const body = "😀".repeat(8192);
    const largest = { name: "do_not_truncate", body };
    expect(parseSnippetBundle(packageText([largest]))).toEqual({
      snippets: [largest],
    });
    expect(
      parseSnippetBundle(packageText([{ ...largest, body: body + "a" }])).issue,
    ).toBe("invalid");
  });

  it("別の形式と未対応の版を区別する", () => {
    expect(
      parseSnippetBundle(packageText([entry], 1, "another-format")),
    ).toEqual({ issue: "invalid" });
    expect(parseSnippetBundle(packageText({ adapted: entry }, 2))).toEqual({
      issue: "version",
    });
  });

  it.each([
    ["壊れた JSON", "["],
    ["空の一覧", packageText([])],
    ["名前の重複", packageText([entry, { ...entry, body: "another body" }])],
    ["長い名前", packageText([{ ...entry, name: "n".repeat(33) }])],
    ["名前の記号", packageText([{ ...entry, name: "for-each" }])],
    ["空の本文", packageText([{ ...entry, body: "" }])],
    [
      "文字列でない本文",
      packageText([{ ...entry, body: { call: "Clipboard" } }]),
    ],
    ["長い本文", packageText([{ ...entry, body: "x".repeat(16_385) }])],
    [
      "件数超過",
      packageText(
        Array.from({ length: 65 }, (_, index) => ({
          name: `name_${index}`,
          body: "x",
        })),
      ),
    ],
  ])("%s を拒否する", (_, text) => {
    expect(parseSnippetBundle(text)).toEqual({ issue: "invalid" });
  });

  it("全64件が最大長でも制御文字を共有できる", () => {
    const body = "\u0000".repeat(16_384);
    const snippets = Array.from({ length: 64 }, (_, index) => ({
      name: `name_${index}`.padEnd(32, "_"),
      body,
    }));
    const text = serializeSnippetBundle(snippets).padEnd(6_298_752, " ");
    expect(parseSnippetBundle(text)).toEqual({
      snippets,
    });
  });

  it("入力の上限を超えたテキストを JSON として解析しない", () => {
    expect(parseSnippetBundle(" ".repeat(6_298_753))).toEqual({
      issue: "tooLarge",
    });
  });
});
