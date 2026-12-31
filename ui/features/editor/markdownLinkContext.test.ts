import { expect, test } from "vitest";
import { markdownLinkContext } from "./markdownLinkContext.ts";

test("既存リンクの途中ではパス全体を置換し候補にはカーソル左側を渡す", () => {
  const source = "😀\r\n[資料](docs/guide.md)";
  expect(markdownLinkContext(source, 14)).toEqual({
    kind: "path",
    start: 9,
    end: 22,
    prefix: "docs/",
    href: "docs/guide.md",
    image: false,
  });
});

test("画像の見出しの途中ではパスと山括弧とタイトルを残す", () => {
  const source = '![図]( <docs/my notes.md#既存の見出し> "説明")';
  expect(markdownLinkContext(source, 26)).toEqual({
    kind: "heading",
    start: 24,
    end: 30,
    prefix: "既存",
    href: "docs/my notes.md",
    image: true,
  });
});

test("閉じ括弧がないリンクでパスの後ろの見出しを残す", () => {
  const source = "[資料](docs/既存.md#使い方";
  expect(markdownLinkContext(source, 10)).toEqual({
    kind: "path",
    start: 5,
    end: 15,
    prefix: "docs/",
    href: "docs/既存.md",
    image: false,
  });
});

test.each([
  [
    "山括弧のないリンクの括弧",
    '[資料](docs/(案)¦/guide.md "説明")',
    "docs/(案)/guide.md",
    "docs/(案)",
    '[資料](置換 "説明")',
  ],
  [
    "エスケープされている閉じ括弧",
    String.raw`[資料](docs/案\)¦.md)`,
    "docs/案).md",
    String.raw`docs/案\)`,
    "[資料](置換)",
  ],
  [
    "山括弧を閉じていないリンク",
    "[資料](<my¦ notes.md",
    "my notes.md",
    "my",
    "[資料](<置換",
  ],
  ["パスが空のリンク", "[資料](¦", "", "", "[資料](置換"],
  ["同じ文書の見出し", "[資料](#¦使い方)", "", "", "[資料](#置換)"],
  [
    "文字参照で区切った同じ文書の見出し",
    "[資料](&num;¦使い方)",
    "",
    "",
    "[資料](&num;置換)",
  ],
  [
    "パス中の文字参照やパーセント符号化に続く見出し",
    "[資料](A&#66;%23.md#¦使い方)",
    "A&#66;%23.md",
    "",
    "[資料](A&#66;%23.md#置換)",
  ],
  [
    "Markdown のエスケープを含む区切りに続く見出し",
    String.raw`[資料](my\(copy\).md\&#35\;使¦い方)`,
    "my(copy).md",
    "使",
    String.raw`[資料](my\(copy\).md\&#35\;置換)`,
  ],
  [
    "パスの後ろの空白",
    "[資料](docs/¦案.md   ",
    "docs/案.md",
    "docs/",
    "[資料](置換   ",
  ],
])("%sで指定範囲だけを入れ替えられる", (_, marked, href, prefix, expected) => {
  const offset = marked.indexOf("¦");
  const source = marked.replace("¦", "");
  const context = markdownLinkContext(source, offset);
  expect(context).toMatchObject({ href, prefix, image: false });
  if (!context) throw Error("置換範囲が取得できない");
  expect(
    source.slice(0, context.start) + "置換" + source.slice(context.end),
  ).toBe(expected);
});

test.each([
  ["エスケープされたラベル", String.raw`\[資料](docs/¦guide.md)`],
  ["参照リンク定義", "[資料]: docs/¦guide.md"],
  ["一行のコードスパン", "`[資料](docs/¦guide.md)`"],
  ["パスの途中で閉じるコードスパン", "`[資料](docs/¦guide.md`)"],
  ["複数行のコードスパン", "説明 `例\n[資料](docs/¦guide.md)\n` を参照"],
  ["閉じていないコードスパン", "説明 `[資料](docs/¦guide.md)"],
  ["引用内のコードフェンス", "> ```md\n> [資料](docs/¦guide.md)\n> ```"],
  ["インデントされたコードブロック", "    [資料](docs/¦guide.md)"],
  ["HTML のコード要素", "例 <code>[資料](docs/¦guide.md)</code>"],
  ["複数行のコメント", "<!-- 例\n[資料](docs/¦guide.md)\n-->"],
  ["閉じていないコメント", "説明 <!-- [資料](docs/¦guide.md)"],
  ["タイトル中のリンクらしい文字", '[資料](docs.md "[例](案/¦guide.md)")'],
  ["リンク先に含まれない空白", '[資料](docs.md ¦"説明")'],
  ["文字参照で書いた区切りの途中", "[資料](docs.md&#3¦5;使い方)"],
  ["ラベルとリンク先が別の行", "[資\n料](docs/¦guide.md)"],
])("%sでは候補を出さない", (_, marked) => {
  const offset = marked.indexOf("¦");
  expect(markdownLinkContext(marked.replace("¦", ""), offset)).toBeUndefined();
});

test("前のコードスパンやコメントを閉じた後のリンクは補完できる", () => {
  const marked = "`<!--` <!-- comment --> [資料](docs/¦guide.md)";
  const offset = marked.indexOf("¦");
  expect(markdownLinkContext(marked.replace("¦", ""), offset)).toMatchObject({
    kind: "path",
    prefix: "docs/",
    href: "docs/guide.md",
  });
});

test("文書に仮の識別子と同じ文字があってもリンク先の範囲を返す", () => {
  const source = "[資料](grove-link-destination-0-#使い方)";
  expect(markdownLinkContext(source, 5)).toEqual({
    kind: "path",
    start: 5,
    end: 30,
    prefix: "",
    href: "grove-link-destination-0-",
    image: false,
  });
});

test("閉じ括弧が入力されていなくてもタイトルと空白を残す", () => {
  const source = '[資料](docs.md "説明"';
  expect(markdownLinkContext(source, 9)).toEqual({
    kind: "path",
    start: 5,
    end: 12,
    prefix: "docs",
    href: "docs.md",
    image: false,
  });
});
test("外部リンクの先頭でもローカルファイルへの置換範囲を作らない", () => {
  expect(markdownLinkContext("[外部](https://example.org)", 5)).toBeUndefined();
});
test("エスケープした括弧に続く見出しの区切りの直前までをファイル名として扱う", () => {
  const source = String.raw`[資料](my\(copy\).md#導入)`;
  const cursor = source.indexOf("#");
  const result = markdownLinkContext(source, cursor);
  expect(result).toMatchObject({
    kind: "path",
    href: "my(copy).md",
    end: cursor,
  });
});
test("数式ブロックの中にあるリンク風の文字列は置換しない", () => {
  const source = "$$\n[x](file.md)\n$$";
  expect(markdownLinkContext(source, source.indexOf("file"))).toBeUndefined();
});
test.each([
  '[x](guide.md?q=a#next "title")',
  "[x](guide.md&quest;key=1)",
  '[x](guide.md\n "説明")',
  "[x](guide.md\n)",
])("クエリや複数行を含む既存のリンクは置換しない（%s）", (source) => {
  expect(markdownLinkContext(source, source.indexOf("guide"))).toBeUndefined();
});
