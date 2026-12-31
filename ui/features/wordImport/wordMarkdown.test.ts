import { expect, it } from "vitest";
import { marked } from "marked";
import { wordMarkdown } from "./wordMarkdown.ts";
it("見出し、強調、完了状態と段落を編集可能な Markdown にする", () => {
  const html =
    '<h1>作業</h1><p><strong>手順</strong> を確認</p><ul><li><input type="checkbox" checked="checked" /> 完了</li><li><input type="checkbox" /> 未対応</li></ul>';
  expect(wordMarkdown(html)).toEqual({
    markdown: "# 作業\n\n**手順** を確認\n\n- [x] 完了\n- [ ] 未対応\n",
    warnings: false,
  });
});
it("表に含まれる縦棒を隣の列に分けない", () => {
  const html =
    "<table><tr><th>担当</th><th>件数</th></tr><tr><td><p>A|B</p></td><td>12</td></tr></table>";
  expect(wordMarkdown(html).markdown).toBe(
    "| 担当 | 件数 |\n| --- | --- |\n| A\\|B | 12 |\n",
  );
});
it("見出しのない表は先頭行をデータとして残す", () => {
  const result = wordMarkdown("<table><tr><td>A</td><td>B</td></tr></table>");
  expect(result.markdown).toContain("| --- | --- |\n| A | B |");
  expect(result.warnings).toBe(true);
});
it("リンクは表示名と画像の説明に置き換え、本文のタグやリンク構文を実行しない", () => {
  const result = wordMarkdown(
    '<p><a href="https://example.invalid">案内</a><img src="a.png" alt="概要"></p><p>&lt;img src="a"&gt; [link](file:///tmp/a) &amp;copy;</p>',
  );
  const rendered = marked.parse(result.markdown, { async: false });
  expect(rendered).toContain("案内概要");
  expect(rendered).not.toMatch(/<(a |img )/);
  expect(rendered).toContain("&amp;copy;");
  expect(result.warnings).toBe(true);
});
it("順序付きリストの下に箇条書きを入れる", () => {
  const result = wordMarkdown(
    "<ol><li>準備<ul><li>印刷</li></ul></li><li>提出</li></ol>",
  );
  expect(result.markdown).toBe("1. 準備\n   - 印刷\n2. 提出\n");
});
it("深すぎる文書は部分的に書き出さない", () => {
  expect(() =>
    wordMarkdown("<ul><li>".repeat(80) + "a" + "</li></ul>".repeat(80)),
  ).toThrow(RangeError);
});
it("引用内の改行とコードのバッククォートを保つ", () => {
  const quote = wordMarkdown(
    "<blockquote><p>一行目<br>二行目</p></blockquote><pre>  x = ```<br>末尾</pre>",
  );
  expect(quote.markdown).toContain("> 一行目  \n> 二行目");
  expect(quote.markdown).toContain("````\n  x = ```\n末尾\n````");
});
it("表の列を埋めて上限を超える場合は Markdown の組み立て前に止める", () => {
  expect(() =>
    wordMarkdown(
      "<table><tr>" +
        "<th>列</th>".repeat(100) +
        "</tr>" +
        "<tr><td>値</td></tr>".repeat(100) +
        "</table>",
    ),
  ).toThrow(RangeError);
});
it("画像や削除線、斜体とコードに本文がある場合は残す", () => {
  const text = wordMarkdown(
    '<p><img alt="図"><s>旧版</s> <em>新版</em> <code>cmd</code></p>',
  );
  expect(text.markdown).toContain("図~~旧版~~ *新版* ` cmd `");
  expect(text.warnings).toBe(true);
});
it("長い段落や大量の段落は途中までを返さない", () => {
  for (const html of [
    "<p>段落</p>".repeat(20001),
    "文".repeat(524289),
    "文".repeat(2097153),
  ])
    expect(() => wordMarkdown(html)).toThrow(RangeError);
});
it("元の段落にある番号とピリオドにバックスラッシュを表示しない", () => {
  const { markdown } = wordMarkdown("<p>1. そのまま</p>");
  expect(marked.parse(markdown, { async: false })).toBe("<p>1. そのまま</p>\n");
});
it("セル結合は警告し値を保持する。空表は内容として扱わない", () => {
  const { markdown, warnings } = wordMarkdown(
    '<table></table><table><tr><td colspan="2">結合</td></tr></table>',
  );
  expect(warnings).toBe(true);
  expect(markdown).toContain("結合");
});
it("末尾の改行も含めて Markdown の出力上限を照合する", () => {
  expect(wordMarkdown("文".repeat(524287)).markdown.length).toBe(524288);
  expect(() => wordMarkdown("文".repeat(524288))).toThrow(RangeError);
});
it.each([
  ["<code>A|B</code>", /<code>A\|B<\/code>/, false],
  ["<table><tr><td>内側</td><td>右</td></tr></table>", /内側.*右/, true],
])(
  "コードや入れ子の表の縦棒で後ろの列が消えない (%#)",
  (inner, pattern, simplified) => {
    const { markdown, warnings } = wordMarkdown(
      "<table><tr><th>例</th><th>説明</th></tr><tr><td>" +
        inner +
        "</td><td>保持</td></tr></table>",
    );
    const html = marked.parse(markdown, { async: false });
    expect(html).toContain("<td>保持</td>");
    expect(html).toMatch(pattern);
    expect(warnings).toBe(simplified);
  },
);
it("先頭のタブで通常の段落をコードに変えない", () => {
  const { markdown } = wordMarkdown("<p>\t記録</p><p>    次の段落</p>");
  const html = marked.parse(markdown, { async: false });
  expect(html).not.toContain("<code>");
  expect(html).toContain("記録");
});
it("チェック欄に続く空白を Word が省略しても Markdown にチェック状態が残る", () => {
  const { markdown } = wordMarkdown(
    '<ul><li><input type="checkbox" checked>完了</li><li><input type="checkbox">未完了</li></ul>',
  );
  expect(markdown).toBe("- [x] 完了\n- [ ] 未完了\n");
});
it("コードのバックスラッシュを列区切りのエスケープとして消費しない", () => {
  const { markdown } = wordMarkdown(
    "<table><tr><th>例</th><th>説明</th></tr><tr><td><code>left\\|right</code></td><td>保持</td></tr></table>",
  );
  const html = marked.parse(markdown, { async: false });
  expect(html).toContain("left\\|right");
  expect(html).toContain("<td>保持</td>");
});
it("チェック欄だけに装飾を付けても段落と箇条書きの状態が残る", () => {
  const { markdown } = wordMarkdown(
    '<p><input type="checkbox" checked>出荷</p><p><input type="checkbox">承認</p><ul><li><strong><input type="checkbox"></strong>連絡</li><li><em><input type="checkbox" checked></em>提出</li></ul>',
  );
  const html = marked.parse(markdown, { async: false });
  expect(html.match(/type="checkbox"/g)).toHaveLength(4);
  expect(html.match(/checked/g)).toHaveLength(2);
  expect(html).not.toContain("**");
});
it("結合セルがある表は空欄を補い、同じ列に値を残す", () => {
  const result = wordMarkdown(
    '<table><tr><th>日</th><th>朝</th><th>昼</th></tr><tr><td rowspan="2">月</td><td>1</td><td>2</td></tr><tr><td>3</td><td>4</td></tr><tr><td colspan="2">火・朝</td><td>5</td></tr></table>',
  );
  expect(result.markdown).toContain("|  | 3 | 4 |\n| 火・朝 |  | 5 |");
  expect(result.warnings).toBe(true);
});
it("ノーブレークスペースが続くチェック欄にも Markdown の空白区切りを置く", () => {
  const { markdown } = wordMarkdown(
    '<ul><li><input type="checkbox" checked>&nbsp;完了</li></ul>',
  );
  expect(marked.parse(markdown, { async: false })).toContain('type="checkbox"');
});
it.each(['rowspan="2"', 'colspan="-1"', 'colspan="1.2"'])(
  "表の範囲を決められない結合指定は出力しない (%s)",
  (span) => {
    expect(() =>
      wordMarkdown("<table><tr><td " + span + ">値</td></tr></table>"),
    ).toThrow(Error);
  },
);
it("異なる結合セルの範囲が重複する表を出力しない", () => {
  expect(() =>
    wordMarkdown(
      '<table><tr><td>列1</td><td rowspan="2">列2</td></tr><tr><td colspan="2">重複</td></tr></table>',
    ),
  ).toThrow(Error);
});
