import { expect, test } from "vitest";
import { markdownInlineFormat } from "./markdownInlineFormat.ts";

test("同じ語が繰り返されても選んだ位置だけを太字にし、再実行で戻す", () => {
  const source = "重要😀ここは重要です";
  const edit = markdownInlineFormat(source, 7, 9, "bold");
  expect(edit).toEqual({ from: 7, to: 9, text: "**重要**", start: 9, end: 11 });

  const formatted = "重要😀ここは**重要**です";
  expect(markdownInlineFormat(formatted, edit.start, edit.end, "bold")).toEqual(
    {
      from: 7,
      to: 13,
      text: "重要",
      start: 7,
      end: 9,
    },
  );
});

test.each([
  ["リンク先", "[同じ](https://example.test/同じ)", 25, 27, "bold"],
  ["インラインコードの中", "前 `const x` 後", 9, 10, "bold"],
  ["数式の中", "求める値 $x + 1$ です", 6, 7, "italic"],
  ["HTML タグの属性", '本文 <a title="重要">重要</a>', 13, 15, "bold"],
  ["別のブロックになる解除", "**- 項目**", 2, 6, "bold"],
  ["強調が成立しない記号", "文+続き", 1, 2, "bold"],
] as const)("%s を変更しない", (_context, source, start, end, format) => {
  expect(() => markdownInlineFormat(source, start, end, format)).toThrow(
    "structure",
  );
});

test.each([
  ["日本語の斜体", "前重要後", "重要", "italic", "前*重要*後"],
  [
    "リストの本文",
    "- 先\n- 選択\n  - 子",
    "選択",
    "strike",
    "- 先\n- ~~選択~~\n  - 子",
  ],
  ["タスクリストの本文", "- [x] 作業", "作業", "bold", "- [x] **作業**"],
  [
    "表のセル",
    "| 項目 | 値 |\n| --- | --- |\n| 温度 | 10 |",
    "温度",
    "bold",
    "| 項目 | 値 |\n| --- | --- |\n| **温度** | 10 |",
  ],
  [
    "リンクラベル",
    "[表示](https://example.test/表示)",
    "表示",
    "bold",
    "[**表示**](https://example.test/表示)",
  ],
  ["既存の斜体", "*重要*", "重要", "bold", "***重要***"],
  ["既存の太字", "**重要**", "重要", "italic", "**_重要_**"],
  [
    "インラインコード",
    "文中 count を選ぶ",
    "count",
    "code",
    "文中 `count` を選ぶ",
  ],
  [
    "コードの途中のバッククォート",
    "文中 a`b を選ぶ",
    "a`b",
    "code",
    "文中 ``a`b`` を選ぶ",
  ],
  [
    "コードの端のバッククォート",
    "文中 `value を選ぶ",
    "`value",
    "code",
    "文中 `` `value `` を選ぶ",
  ],
  [
    "行末が CRLF の本文",
    "# 見出し\r\n\r\n対象\r\n",
    "対象",
    "bold",
    "# 見出し\r\n\r\n**対象**\r\n",
  ],
] as const)(
  "%s の書式を切り替えて元に戻す",
  (_context, source, selected, format, expected) => {
    const start = source.indexOf(selected);
    const added = markdownInlineFormat(
      source,
      start,
      start + selected.length,
      format,
    );
    expect(
      source.slice(0, added.from) + added.text + source.slice(added.to),
    ).toBe(expected);
    expect(expected.slice(added.start, added.end)).toBe(selected);

    const removed = markdownInlineFormat(
      expected,
      added.start,
      added.end,
      format,
    );
    expect(
      expected.slice(0, removed.from) +
        removed.text +
        expected.slice(removed.to),
    ).toBe(source);
    expect(source.slice(removed.start, removed.end)).toBe(selected);
  },
);

test("選択した前後の空白を装飾の外に残す", () => {
  expect(markdownInlineFormat("前  選択  後", 1, 7, "italic")).toEqual({
    from: 3,
    to: 5,
    text: "*選択*",
    start: 4,
    end: 6,
  });
});

test("既存の区切り記号ごと選択して書式を解除する", () => {
  expect(markdownInlineFormat("前 __選択__ 後", 2, 8, "bold")).toEqual({
    from: 2,
    to: 8,
    text: "選択",
    start: 2,
    end: 4,
  });
});

test.each([
  ["空", "文字", 1, 1],
  ["空白だけ", "文字  文", 2, 4],
  ["複数行", "前\r\n後", 0, 4],
  ["サロゲートペアの途中で終わる", "前😀後", 1, 2],
  ["サロゲートペアの途中から始まる", "前😀後", 2, 3],
  ["文書外", "文字", 0, 3],
] as const)("%s の選択を拒否する", (_context, source, start, end) => {
  expect(() => markdownInlineFormat(source, start, end, "bold")).toThrow(
    "selection",
  );
});

test("先頭のメタデータを変更しない", () => {
  const source = "---\ntitle: 重要\n---\n\n本文";
  const start = source.indexOf("重要");
  expect(() => markdownInlineFormat(source, start, start + 2, "bold")).toThrow(
    "structure",
  );
});

test.each([
  ["インライン HTML のコード本文", "前 <code>重要</code> 後", "重要", "bold"],
  ["コードフェンス内", "見出し\n\n```md\n重要\n```", "重要", "bold"],
  ["表示数式の中", "$$\nx = 1\n$$", "x", "bold"],
  ["解除で箇条書きになる選択", "**- 項目**", "**- 項目**", "bold"],
  [
    "解除で別のリンク先が選ばれる参照定義",
    "[参照][id]\n\n**[id]: /next**\n\n[id]: /current",
    "[id]: /next",
    "bold",
  ],
  ["文字参照の途中", "前 &amp; 後", "amp", "bold"],
] as const)("%s を変更しない", (_context, source, selected, format) => {
  const start = source.indexOf(selected);
  expect(() =>
    markdownInlineFormat(source, start, start + selected.length, format),
  ).toThrow("structure");
});

test("エスケープされたパイプを含む表セルの区切りを保つ", () => {
  const source = "| A | B |\n| --- | --- |\n| 重要\\|注意 | 値 |";
  const selected = "重要\\|注意";
  const start = source.indexOf(selected);
  const formatted = "| A | B |\n| --- | --- |\n| **重要\\|注意** | 値 |";

  const added = markdownInlineFormat(
    source,
    start,
    start + selected.length,
    "bold",
  );
  expect(
    source.slice(0, added.from) + added.text + source.slice(added.to),
  ).toBe(formatted);
  expect(formatted.slice(added.start, added.end)).toBe(selected);

  const removed = markdownInlineFormat(
    formatted,
    added.start,
    added.end,
    "bold",
  );
  expect(
    formatted.slice(0, removed.from) +
      removed.text +
      formatted.slice(removed.to),
  ).toBe(source);
});

test("文書と表にそれぞれ解析の上限を適用する", () => {
  expect(() => markdownInlineFormat("x".repeat(524289), 0, 1, "bold")).toThrow(
    "limit",
  );
  const row = "|" + " A |".repeat(100);
  const delimiter = "|" + " --- |".repeat(100);
  const table = row + "\n" + delimiter + ("\n" + row).repeat(100);
  expect(() => markdownInlineFormat(table, 2, 3, "bold")).toThrow("limit");
});

test.each(["&copycat;", "&notit;"])(
  "%s の画面に表示される文字をコードの付け外しで変えない",
  (body) => {
    expect(() => markdownInlineFormat(body, 0, body.length, "code")).toThrow(
      "structure",
    );
    expect(() =>
      markdownInlineFormat("`" + body + "`", 1, 1 + body.length, "code"),
    ).toThrow("structure");
  },
);

test("セミコロンのない &copy はインラインコードの付け外しができる", () => {
  expect(markdownInlineFormat("&copy", 0, 5, "code")).toEqual({
    from: 0,
    to: 5,
    text: "`&copy`",
    start: 1,
    end: 6,
  });
  expect(markdownInlineFormat("`&copy`", 1, 6, "code")).toEqual({
    from: 0,
    to: 7,
    text: "&copy",
    start: 0,
    end: 5,
  });
});

test.each([
  ["本文を選んで太字を解除", 3, 6, "bold", "*abc*"],
  ["本文を選んで斜体を解除", 3, 6, "italic", "**abc**"],
  ["区切りごと選んで太字を解除", 0, 9, "bold", "*abc*"],
  ["区切りごと選んで斜体を解除", 0, 9, "italic", "**abc**"],
] as const)(
  "太字と斜体が重なるときに%sできる",
  (_case, start, end, format, expected) => {
    const source = "***abc***";
    const edit = markdownInlineFormat(source, start, end, format);

    expect(source.slice(0, edit.from) + edit.text + source.slice(edit.to)).toBe(
      expected,
    );
    expect(expected.slice(edit.start, edit.end)).toBe("abc");
  },
);

test("文字参照の解釈を変える途中の太字を拒否する", () => {
  expect(() => markdownInlineFormat("a &copycat; b", 2, 4, "bold")).toThrow(
    "structure",
  );
});

test("HTML 要素の開始タグだけを含む範囲の太字を拒否する", () => {
  const source = "a <mark>bc</mark> d";
  expect(() =>
    markdownInlineFormat(source, 0, "a <mark>b".length, "bold"),
  ).toThrow("structure");
});

test.each([
  ["__*abc*__", "italic", "__abc__"],
  ["__*abc*__", "bold", "*abc*"],
  ["___abc___", "italic", "__abc__"],
  ["___abc___", "bold", "_abc_"],
] as const)(
  "複数の区切りがある %s から %s だけを解除する",
  (source, format, expected) => {
    const edit = markdownInlineFormat(source, 0, source.length, format);
    expect(source.slice(0, edit.from) + edit.text + source.slice(edit.to)).toBe(
      expected,
    );
    expect(expected.slice(edit.start, edit.end)).toBe("abc");
  },
);

test("HTML の textarea に含まれる Markdown は書式を変えない", () => {
  const source = "a <textarea>abc</textarea> d";
  const start = source.indexOf("abc");
  expect(() => markdownInlineFormat(source, start, start + 1, "bold")).toThrow(
    "structure",
  );
});

test.each([
  ["見出し", "# 大切 ###", "大切", "# **大切** ###"],
  ["引用の続き", "> 同じ\n> 大切", "大切", "> 同じ\n> **大切**"],
  [
    "参照リンクのラベル",
    "[大切][ref]\n\n[ref]: /docs",
    "大切",
    "[**大切**][ref]\n\n[ref]: /docs",
  ],
  [
    "自動リンクに隣接する文字",
    "大切 https://example.test/",
    "大切",
    "**大切** https://example.test/",
  ],
] as const)(
  "%s を含む段落やブロックの構造を保って太字にする",
  (_case, source, body, expected) => {
    const start = source.indexOf(body);
    const edit = markdownInlineFormat(
      source,
      start,
      start + body.length,
      "bold",
    );
    expect(source.slice(0, edit.from) + edit.text + source.slice(edit.to)).toBe(
      expected,
    );
  },
);

test.each([
  ["`code`", "code"],
  ["`` `code ``", "`code"],
] as const)("コードの区切りを含む %s を選んで解除する", (source, body) => {
  expect(markdownInlineFormat(source, 0, source.length, "code")).toEqual({
    from: 0,
    to: source.length,
    text: body,
    start: 0,
    end: body.length,
  });
});

test("変更後も本文が524,288 UTF-16コード単位に収まる場合に反映する", () => {
  const source = "選択\n\n" + "x".repeat(524280);
  expect(markdownInlineFormat(source, 0, 2, "bold")).toEqual({
    from: 0,
    to: 2,
    text: "**選択**",
    start: 2,
    end: 4,
  });
  expect(() => markdownInlineFormat(source + "x", 0, 2, "bold")).toThrow(
    "limit",
  );
});

test.each([
  ["textarea", "bold"],
  ["textarea", "italic"],
  ["textarea", "strike"],
  ["textarea", "code"],
  ["select", "bold"],
] as const)("%s が別の段落まで続く範囲の書式 %s を変えない", (tag, format) => {
  const source = `前 <${tag}>\n\n対象\n\n</${tag}> 終了`;
  const start = source.indexOf("対象");
  expect(() => markdownInlineFormat(source, start, start + 2, format)).toThrow(
    "structure",
  );
});

test.each([
  "前 <br> 後",
  "<!-- <textarea> の例 -->",
  "前 <textarea>文字</textarea> 後",
] as const)("前の段落に %s があっても独立した本文を変更できる", (previous) => {
  const source = previous + "\n\n対象";
  const start = source.indexOf("対象");
  const edit = markdownInlineFormat(source, start, start + 2, "bold");
  expect(source.slice(0, edit.from) + edit.text + source.slice(edit.to)).toBe(
    previous + "\n\n**対象**",
  );
});

test.each([
  "前 <br> ",
  "前 <!-- 注記 --> ",
  "前 <kbd>Ctrl</kbd> ",
  "前 <code>x</code> ",
])("同じ段落の %s の外では文字を選んで書式を切り替えられる", (prefix) => {
  const source = prefix + "対象";
  const edit = markdownInlineFormat(
    source,
    prefix.length,
    source.length,
    "bold",
  );
  expect(source.slice(0, edit.from) + edit.text).toBe(prefix + "**対象**");
  const reverse = markdownInlineFormat(
    prefix + edit.text,
    edit.start,
    edit.end,
    "bold",
  );
  expect(reverse.text).toBe("対象");
});

test("別段落に HTML があっても選択内のリンクと斜体のタグを変更しない", () => {
  const prefix = "前 <br> 後\n\n";
  const body = "[資料](guide.md) と *要約*";
  const added = markdownInlineFormat(
    prefix + body,
    prefix.length,
    prefix.length + body.length,
    "bold",
  );
  expect(added.text).toBe("**" + body + "**");
  expect(
    markdownInlineFormat(prefix + added.text, added.start, added.end, "bold")
      .text,
  ).toBe(body);
});
