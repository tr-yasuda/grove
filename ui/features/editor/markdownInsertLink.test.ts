import { expect, it } from "vitest";
import { markdownInsertLink } from "./markdownInsertLink.ts";

function insert(
  text: string,
  label = "",
  destination = "guide.md",
  title = "",
) {
  const [left, selected, right] = text.split("¦");
  const source = left + selected + right;
  const {
    from,
    to,
    text: replacement,
  } = markdownInsertLink(
    source,
    left.length,
    left.length + selected.length,
    label,
    destination,
    title,
  );
  return source.slice(0, from) + replacement + source.slice(to);
}

it.each(["本文", "**太字**", "\\[角括弧\\]", "`式`", "&amp;"])(
  "選択した %s の表示と前後を保ってリンクで包む",
  (label) => {
    expect(insert("前 ¦" + label + "¦ 後")).toBe(
      "前 [" + label + "](guide.md) 後",
    );
  },
);
it("選択の前後の空白をリンクの外へ残す", () => {
  expect(insert("前¦ ここ ¦後")).toBe("前 [ここ](guide.md) 後");
});
it("同じラベルの二つ目だけにタイトル付きのリンクを付ける", () => {
  expect(insert("資料と¦資料¦を読む", "", "#使い方", "目次")).toBe(
    '資料と[資料](#使い方 "目次")を読む',
  );
});
it.each(["¦¦", "先頭の¦¦を探す", "先頭\n\n¦¦", "- 項目の¦¦です"])(
  "カーソル位置に新しいリンクを書き込む %s",
  (value) => {
    expect(insert(value, "資料")).toBe(value.replace("¦¦", "[資料](guide.md)"));
  },
);
it.each([
  "!¦語¦",
  "[前 ¦語¦ 後](outer.md)",
  "¦[外](outer.md)¦",
  "**前 ¦語**¦ 後",
  "<a href='a'>¦語¦</a>",
  "`¦語¦`",
  "```\n¦語¦\n```",
  "---\nkey: ¦語¦\n---\n",
  "前\n¦¦\n後",
  "前\\¦語¦",
  "¦一\n二¦",
  "![語](¦a¦.png)",
])("周囲を変えるかリンクにならない %s には挿入しない", (value) => {
  expect(() => insert(value, "資料")).toThrow(/structure|selection/);
});

it.each(["[資料](guide.md) と ¦資料¦", "¦資料¦ と [資料](guide.md)"])(
  "同じリンクがある原稿にも挿入する %s",
  (source) => {
    expect(insert(source)).toBe("[資料](guide.md) と [資料](guide.md)");
  },
);
it("入力した表示テキストで既存リンクの外へ文字を足さない", () => {
  expect(() => insert("前¦¦後", "abc](x) [追加")).toThrow(
    /structure|selection/,
  );
});
it("インライン HTML のアンカー内にリンクを重ねない", () => {
  expect(() => insert('前 <a href="old">¦語¦</a> 後')).toThrow(
    /structure|selection/,
  );
});
it("見出しやコードを含む段落間の空行がなくならない", () => {
  expect(() => insert("前\n¦¦\n後", "資料")).toThrow(/structure|selection/);
});

it.each([
  "http://localhost:8080",
  "https://[::1]",
  "https://example.test/a?q=a&lang=en",
])("URLの末尾のポートやホストを変えずに挿入する %s", (url) => {
  expect(insert("¦見本¦", "", url)).toMatch(/^\[見本\]\(http/);
});

it.each([
  "&nbsp;",
  "<!--備考-->",
  "<em></em>",
  "<span hidden>語</span>",
  "<script>語</script>",
  "![例](image.png)",
])("プレビューから読めない表示テキスト %s を使わない", (label) => {
  expect(() => insert("前¦¦後", label)).toThrow(/label|structure/);
});
it("見出しの文字をリンクにしても元の参照を守り、識別子を変える文字の追加を拒否する", () => {
  expect(insert("# ¦手順¦\n\n[参照](#手順)")).toBe(
    "# [手順](guide.md)\n\n[参照](#手順)",
  );
  expect(() => insert("# 手順¦¦\n\n[参照](#手順)", "追加")).toThrow("heading");
});

it.each([
  "&ZeroWidthSpace;",
  "&zwj;",
  "<video>資料</video>",
  "<audio>資料</audio>",
])("無害化後に表示が消えるラベル %s は断る", (label) => {
  expect(() => insert("前¦¦後", label)).toThrow("label");
});
it.each(["hidden", "inert"])("%s の領域にリンクを付けない", (attribute) => {
  expect(() => insert("前 <span " + attribute + ">¦語¦</span> 後")).toThrow(
    "structure",
  );
});
it("十分な空行の中央に独立したリンクの段落を挿入する", () => {
  expect(insert("前\n\n¦¦\n\n後", "資料")).toBe("前\n\n[資料](guide.md)\n\n後");
});

it("読み上げ対象外の行内要素にはリンクを追加しない", () => {
  expect(() => insert('前 <span aria-hidden="true">¦語¦</span> 後')).toThrow(
    "structure",
  );
  expect(() => insert("前¦¦後", '<span aria-hidden="true">語</span>')).toThrow(
    "label",
  );
});
it.each(["> 上\n>\n> ¦¦\n>\n> 下", "- 上\n\n  ¦¦\n\n  下"])(
  "引用やリスト内の独立した空き段落 %s に挿入する",
  (source) => {
    expect(insert(source, "資料")).toBe(
      source.replace("¦¦", "[資料](guide.md)"),
    );
  },
);
