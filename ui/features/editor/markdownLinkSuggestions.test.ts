import { expect, it, vi } from "vitest";
import { markdownLinkSuggestions } from "./markdownLinkSuggestions.ts";

const path = "docs/start.md";
const files = [
  path,
  "docs/setup.md",
  "docs/file.txt",
  "docs/概要.md",
  "docs/my(copy).md",
];
const read = vi.fn<(path: string) => Promise<string>>();
function complete(text: string) {
  const [before, after, extra] = text.split("|");
  if (after === undefined || extra !== undefined)
    throw Error("補完位置を1か所だけ指定してください");
  return markdownLinkSuggestions(
    { path, files, source: before + after, offset: before.length },
    read,
  );
}
it("保存前の同名見出しを区別し、ファイルを読み直さない", async () => {
  read.mockReset();
  const result = await complete("# 準備\n\n## 準備\n\n[導入](#準|備)");
  expect(read).not.toHaveBeenCalled();
  expect(result?.items.map((item) => item.insertText)).toEqual([
    "準備",
    "準備-1",
  ]);
});
it("別の文書は指定したファイルだけを読み、先頭のBOMを除き見出しを探す", async () => {
  read.mockReset().mockResolvedValue("\uFEFF# 導入\n\n> ## 導入\n\n## 導入");
  const result = await complete("[補足](./%E6%A6%82%E8%A6%81.md#|)");
  expect(read).toHaveBeenCalledExactlyOnceWith("docs/概要.md");
  expect(result?.items.map((item) => item.insertText)).toEqual([
    "導入",
    "導入-2",
  ]);
});
it.each([
  "[例](missing.md#|)",
  "[例](file.txt#|)",
  "[例](../../setup.md#|)",
  "[例](https://example.invalid/#|)",
  "![画像](setup.md#|)",
  "`[例](setup.md#|)`",
])("対象外では候補のために原稿を読まない %s", async (text) => {
  read.mockReset();
  expect(await complete(text)).toBeUndefined();
  expect(read).not.toHaveBeenCalled();
});
it("ファイル名だけを置き換え、見出しとタイトルを保つ", async () => {
  read.mockReset();
  const result = await complete('[参照](se|t.md#top "メモ")');
  expect(result?.items).toContainEqual({
    label: "setup.md",
    insertText: "setup.md",
  });
  expect(result?.start).toBe(5);
  expect(result?.end).toBe(11);
  expect(read).not.toHaveBeenCalled();
});

it.each([
  "[例](|https://example.invalid/setup.md)",
  "[例](|//example.invalid/setup.md)",
  "[例](|/docs/setup.md)",
  "[例](|https&colon;//example.invalid/setup.md)",
  "[例](|%68ttps%3A//example.invalid/setup.md)",
  String.raw`[例](|https\://example.invalid/setup.md)`,
])("相対リンクではない入力済みのリンク先は上書きしない %s", async (text) => {
  read.mockReset();
  expect(await complete(text)).toBeUndefined();
  expect(read).not.toHaveBeenCalled();
});

it.each(["&num;", "&#35;", "&#x23;"])(
  "%s で区切った見出しをファイル補完で残す",
  async (separator) => {
    const source = `[参照](set.md${separator}top)`;
    const result = await complete(`[参照](se|t.md${separator}top)`);
    expect(result?.items).toContainEqual({
      label: "setup.md",
      insertText: "setup.md",
    });
    if (!result) throw Error("置換範囲が取得できない");
    expect(
      source.slice(0, result.start) + "setup.md" + source.slice(result.end),
    ).toBe(`[参照](setup.md${separator}top)`);
  },
);

it("括弧をエスケープしたパスで別の文書の見出しを補完する", async () => {
  read.mockReset().mockResolvedValue("# 使い方");
  const result = await complete(String.raw`[参照](my\(copy\).md#|古い見出し)`);
  expect(read).toHaveBeenCalledExactlyOnceWith("docs/my(copy).md");
  expect(result?.items).toEqual([{ label: "使い方", insertText: "使い方" }]);
});

it("現在の文書で引用とリストの見出しをプレビューと同じ順に補完する", async () => {
  const result = await complete(
    "> # 導入\n\n- # 導入\n\n## 導入\n\n[ここ](#|)",
  );
  expect(result?.items.map((item) => item.insertText)).toEqual([
    "導入",
    "導入-1",
    "導入-2",
  ]);
});
it("日本語をパーセント符号化して入力しても見出しを補完する", async () => {
  const result = await complete("# 準備\n\n[導入](#%E6%BA%96|)");
  expect(result?.items.map((item) => item.insertText)).toEqual(["準備"]);
});
it("多数の見出しを検索しても候補の送信を60件に抑える", async () => {
  const result = await complete("# 節\n".repeat(1000) + "\n[導入](#|)");
  expect(result?.items).toHaveLength(60);
});
it("空白を含む見出しの表示名からも補完できる", async () => {
  const result = await complete("# Build steps\n\n[手順](#Build%20s|)");
  expect(result?.items).toEqual([
    { label: "Build steps", insertText: "build-steps" },
  ]);
});
it.each(["hidden", "inert"])(
  "プレビューで %s の内側にある見出しは飛ばし、同名の表示中の見出しの番号を保つ",
  async (attribute) => {
    const result = await complete(
      `<div ${attribute}>\n\n## Secret\n\n</div>\n\n## Secret\n\n[移動](#|)`,
    );
    expect(result?.items).toEqual([
      { label: "Secret", insertText: "secret-1" },
    ]);
  },
);
