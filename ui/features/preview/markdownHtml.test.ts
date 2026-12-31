// @vitest-environment jsdom
import { expect, it } from "vitest";
import { markdownHtml, markdownWordBody } from "./markdownHtml.ts";

function readHtml(text: string, title = "案内.md"): Document {
  return new DOMParser().parseFromString(
    markdownHtml(text, title),
    "text/html",
  );
}

it("Markdown の見出しと段落を、別に開ける HTML 文書に保存する", () => {
  const exported = readHtml("# 準備\n\n作業を **始める**。");

  expect(exported.doctype?.name).toBe("html");
  expect(exported.title).toBe("案内.md");
  expect(
    exported.head.querySelector("meta[charset]")?.getAttribute("charset"),
  ).toBe("utf-8");
  expect(exported.body.querySelector("main > h1")?.textContent).toBe("準備");
  expect(exported.body.querySelector("main > p > strong")?.textContent).toBe(
    "始める",
  );
});

it.each(["html", "pdf", "docx"] as const)(
  "%s の本文からコメントアウトした行だけを除く",
  (format) => {
    const source = "最初の段落\n\n<!-- 伏せる行 -->\n\n次の段落";
    const html =
      format === "docx"
        ? markdownWordBody(source)
        : markdownHtml(source, "原稿", format);
    const output = new DOMParser().parseFromString(html, "text/html");

    expect(output.querySelector("pre")).toBeNull();
    expect(
      Array.from(output.querySelectorAll("p"), (node) => node.textContent),
    ).toEqual(["最初の段落", "次の段落"]);
  },
);

it("複数行のコメントと段落の途中のコメントを隠し、前後の文字を残す", () => {
  const output = readHtml(
    "<!--\n伏せる説明\n# 伏せる見出し\n-->\n\n前<!-- 伏せる語 -->**後**",
  );

  expect(output.querySelector("pre, h1")).toBeNull();
  expect(output.querySelector("main > p")?.textContent).toBe("前後");
  expect(output.querySelector("main > p > strong")?.textContent).toBe("後");
});

it("コメントの終了記号と同じ行にある文字と HTML タグを残す", () => {
  const output = readHtml("<!--\n伏せる文\n--> 続き <kbd>Tab</kbd>\n# 次");

  expect(output.querySelector("main > pre > code")?.textContent).toBe(
    " 続き <kbd>Tab</kbd>\n",
  );
  expect(output.querySelector("kbd")).toBeNull();
  expect(output.querySelector("main > h1")?.textContent).toBe("次");
});

it("同じ行で連続したコメントも、文字を挟むコメントもすべて隠す", () => {
  const output = readHtml(
    '<!-- 先頭 --><!-- 隣接 --> 文字 <kbd title="<!-- 属性の例 -->">途中</kbd> <!-- 後方 --> 末尾',
  );

  expect(output.querySelector("main > pre > code")?.textContent).toBe(
    ' 文字 <kbd title="<!-- 属性の例 -->">途中</kbd>  末尾',
  );
  expect(
    readHtml("<!-- 先頭 --><!-- 隣接 -->").querySelector("pre"),
  ).toBeNull();
});

it("コードと独立した raw HTML の例、エスケープしたコメントの原文を残す", () => {
  const example = "<!-- 記法の例 -->";
  const html = `<div>\n  ${example}\n</div>`;
  const output = readHtml(
    [
      `\`\`\`html\n${example}\n\`\`\``,
      html,
      `記法 \`${example}\``,
      `記法 \\${example}`,
      `記法 <code>${example}</code>`,
    ].join("\n\n"),
  );

  expect(
    Array.from(
      output.querySelectorAll("pre > code"),
      (node) => node.textContent,
    ),
  ).toEqual([`${example}\n`, html]);
  expect(
    Array.from(output.querySelectorAll("p"), (node) => node.textContent),
  ).toEqual([
    `記法 ${example}`,
    `記法 ${example}`,
    `記法 <code>${example}</code>`,
  ]);
});

it("終了記号のない HTML コメントの後ろにある本文を残す", () => {
  const source = "<!-- 入力途中\n\n続く本文";
  expect(readHtml(source).querySelector("main")?.textContent).toContain(source);
});

it("画像とリンクは名前だけを表示し、raw HTML やファイル名からタグを作らない", () => {
  const title = "記録 & </title><p>改変</p>.md";
  const exported = readHtml(
    [
      "[手順 **PDF**](https://example.test/readme.pdf)",
      "![正常 &amp; **終了**](https://example.test/result.png)",
      "![画面](./result.png)",
      '<iframe src="https://example.test/frame"></iframe>',
      "開始 <kbd>Enter &amp; & <</kbd> 終了",
    ].join("\n\n"),
    title,
  );

  expect(exported.title).toBe(title);
  expect(exported.body.textContent).toContain("手順 PDF");
  expect(exported.body.textContent).toContain("正常 & 終了");
  expect(exported.body.textContent).toContain("画面");
  expect(exported.body.textContent).toContain("<kbd>Enter &amp; & <</kbd>");
  expect(exported.body.textContent).not.toContain("改変");
  expect(
    exported.querySelector(
      "a, iframe, img, kbd, script, [href], [src], [srcset]",
    ),
  ).toBeNull();
  const policy = exported.head.querySelector(
    'meta[http-equiv="Content-Security-Policy"]',
  );
  expect(policy?.getAttribute("content")).toContain("default-src 'none'");
});

it("チェックの状態と列の揃え、コードの字下げと Mermaid の原文を残す", () => {
  const exported = readHtml(
    [
      "- [x] 完了",
      "- [ ] 未完了",
      "",
      "| 左 | 中 | 右 |",
      "| :--- | :---: | ---: |",
      "| A | B | C |",
      "",
      "```html",
      "  <div> &amp; </div>",
      "```",
      "",
      "```mermaid",
      "graph LR",
      "  A --> B",
      "```",
    ].join("\n"),
  );

  expect(
    Array.from(
      exported.querySelectorAll<HTMLInputElement>(
        'li > input[type="checkbox"]',
      ),
      (checkbox) => [checkbox.checked, checkbox.disabled],
    ),
  ).toEqual([
    [true, true],
    [false, true],
  ]);
  expect(
    Array.from(exported.querySelectorAll("th, td"), (cell) => cell.className),
  ).toEqual([
    "align-left",
    "align-center",
    "align-right",
    "align-left",
    "align-center",
    "align-right",
  ]);
  expect(
    Array.from(
      exported.querySelectorAll("pre > code"),
      (code) => code.textContent,
    ),
  ).toEqual(["  <div> &amp; </div>\n", "graph LR\n  A --> B\n"]);
  expect(exported.querySelector("svg")).toBeNull();
});

it("狭い画面と印刷に使うスタイルを文書内に含める", () => {
  const exported = readHtml("| 列 |\n| --- |\n| 例 |\n\n```text\n長い行\n```");
  const css = exported.head.querySelector("style")?.textContent;

  expect(
    exported.head
      .querySelector('meta[name="viewport"]')
      ?.getAttribute("content"),
  ).toContain("width=device-width");
  expect(exported.querySelector("table")?.parentElement?.className).toBe(
    "table-scroll",
  );
  expect(css).toMatch(/\.table-scroll,\s*pre\s*\{[^}]*overflow-x:\s*auto/);
  expect(css).toContain("@media print");
  expect(exported.querySelector("link[rel=stylesheet]")).toBeNull();
});

it.each(["ja", "en"])("Grove の表示言語 %s を文書に指定する", (locale) => {
  localStorage.setItem("grove.locale", locale);
  try {
    expect(readHtml("# Readme").documentElement.lang).toBe(locale);
  } finally {
    localStorage.removeItem("grove.locale");
  }
});
it("自動リンクは参照先に移動せずアドレスを文字として読める", () => {
  const output = readHtml("<https://example.invalid/notes>");
  expect(output.body.textContent).toContain("https://example.invalid/notes");
  expect(output.querySelector("a")).toBeNull();
});
it("省略された列の補完でセル数が膨らむ表を出力しない", () => {
  const wide = [
    "a|".repeat(100) + "a",
    "-|".repeat(100) + "-",
    "x\n".repeat(99),
  ].join("\n");
  expect(() => markdownHtml(wide, "長い表")).toThrow(/10,000/);
});
it("複数の表の合計で上限を超える場合も切り詰めない", () => {
  const table = [
    "a|".repeat(99) + "a",
    "-|".repeat(99) + "-",
    "x\n".repeat(49),
  ].join("\n");
  expect(() =>
    markdownHtml(table + "\n" + table + "\n|a|b|\n|-|-|", "合計"),
  ).toThrow(/10,000/);
});
it("見出しと区切りの列数が違う通常の段落は表の予算を使わない", () => {
  const paragraph = [
    "| heading |",
    "|-".repeat(40) + "|",
    "| x |\n".repeat(250),
  ].join("\n");
  expect(readHtml(paragraph).querySelector("p")?.textContent).toContain(
    "heading",
  );
});
it("引用中のリストで段落を続けても同じ表を二重に数えない", () => {
  const row = (value: string) => "|" + (value + "|").repeat(100);
  const source = [
    "> - " + row("見出し"),
    ">   " + row("-"),
    ...Array(50).fill(">   " + row("値")),
    ">",
    ">   説明の段落",
    "引用記号を省いた段落の続き",
  ].join("\n");
  const html = markdownHtml(source, "引用中の表");
  expect(html.match(/<t[dh]>/g)).toHaveLength(5100);
});
it("独立した HTML の例はコードとして改行と字下げを表示し、行内タグは段落内に保つ", () => {
  const block = "<pre>\n  左    右\n  次    行\n</pre>";
  const output = readHtml("キー <kbd>Tab</kbd>\n\n" + block);
  expect(output.querySelector("p")?.textContent).toBe("キー <kbd>Tab</kbd>");
  expect(output.querySelector("pre > code")?.textContent).toBe(block);
});

it.each(["html", "pdf", "docx"] as const)(
  "%s に書き出すときは数式を表や強調として再解釈せず TeX 原文を残す",
  (format) => {
    const original = "$$\n# 見出しではない\n\na | b\n---|---\nc | d\n$$";
    const source = "原稿 $a*b*c$\n\n" + original;
    const html =
      format === "docx"
        ? markdownWordBody(source)
        : markdownHtml(source, "原稿", format);
    const doc = new DOMParser().parseFromString(html, "text/html");
    expect(doc.querySelector("h1, table, em")).toBeNull();
    expect(doc.body.textContent).toContain("$a*b*c$");
    expect(doc.body.textContent).toContain(original);
  },
);

it("A4 では横長の表を列ごとに分け、見出しと本文を対応させたまま末尾まで印刷する", () => {
  const row = (prefix: string) =>
    Array.from({ length: 17 }, (_, i) => prefix + (i + 1)).join("|");
  const source = [
    row("列"),
    Array(17).fill("---").join("|"),
    row("上"),
    row("下"),
  ].join("\n");
  const print = new DOMParser().parseFromString(
    markdownHtml(source, "原稿", "pdf"),
    "text/html",
  );
  const tables = [...print.querySelectorAll("table")];
  expect(tables.map((table) => table.rows[0].cells.length)).toEqual([8, 8, 1]);
  for (const [index, prefix] of ["列", "上", "下"].entries()) {
    expect(
      tables
        .flatMap((table) =>
          [...table.rows[index].cells].map((cell) => cell.textContent),
        )
        .join("|"),
    ).toBe(row(prefix));
  }
  expect(print.querySelector("main")?.textContent).toContain("17");
  expect(readHtml(source).querySelectorAll("table")).toHaveLength(1);
});

it.each(["**前 <!-- 別の注記 --> 後**", "[前 <!-- 別の注記 --> 後](guide.md)"])(
  "コメントの閉じ行の %s に含まれる注記も書き出さない",
  (tail) => {
    const source = "<!-- 先頭 --> " + tail;
    const expected = " " + tail.replace("<!-- 別の注記 -->", "");
    for (const html of [
      markdownHtml(source, "原稿"),
      markdownHtml(source, "原稿", "pdf"),
      markdownWordBody(source),
    ]) {
      const doc = new DOMParser().parseFromString(html, "text/html");
      expect(doc.querySelector("pre > code")?.textContent).toBe(expected);
    }
  },
);

it("最初のコメントの終了行で次の複数行コメントを開始しても本文に戻さない", () => {
  const source =
    "<!-- 最初 --> 前 <!-- 共有前の注記\n二行目 --> 後\n\n公開本文";
  const output = readHtml(source);
  expect(output.querySelector("pre > code")?.textContent?.trimEnd()).toBe(
    " 前  後",
  );
  expect(output.querySelector("p")?.textContent).toBe("公開本文");
});
it("閉じ行のキーボード入力の例は原文を保つ", () => {
  const example = "<kbd>キー<!-- 記法の例 --></kbd>";
  expect(
    readHtml("<!-- 最初 --> " + example).querySelector("pre > code")
      ?.textContent,
  ).toBe(" " + example);
});

it("同じ行の入れ子の注記だけを除き、タグと属性中の開始記号を保つ", () => {
  const output = readHtml(
    '<!-- 先頭 --> <span>外<b>中<!-- 注記 --></b></span><kbd title="<!--">例</kbd>\n\n公開',
  );
  expect(output.querySelector("pre > code")?.textContent?.trimEnd()).toBe(
    ' <span>外<b>中</b></span><kbd title="<!--">例</kbd>',
  );
  expect(output.querySelector("p")?.textContent).toBe("公開");
});
it.each(["<!-->", "<!--->"])(
  "短い空コメント %s の後ろの文字を残す",
  (empty) => {
    const output = readHtml("<!-- 注記 -->" + empty + "公開");
    expect(output.querySelector("pre > code")?.textContent).toBe("公開");
  },
);

it("コメントが閉じた後に書いたコード例やエスケープを本文として残す", () => {
  const examples = "`<!-- 例 -->` と \\<!-- 記法 -->";
  expect(
    readHtml("<!-- 注記 --> " + examples).querySelector("pre > code")
      ?.textContent,
  ).toBe(" " + examples);
});
it("コードに書いた開始記号から次の注記までの本文を消さない", () => {
  const source =
    "<!-- 最初 --> `<!-- 開始記号` 後\n\n公開本文\n\n<!-- 伏せる -->\n\n公開末尾";
  for (const html of [
    markdownHtml(source, "原稿"),
    markdownHtml(source, "原稿", "pdf"),
    markdownWordBody(source),
  ]) {
    const doc = new DOMParser().parseFromString(html, "text/html");
    expect(doc.querySelector("pre > code")?.textContent).toContain(
      "`<!-- 開始記号` 後",
    );
    expect(Array.from(doc.querySelectorAll("p"), (p) => p.textContent)).toEqual(
      ["公開本文", "公開末尾"],
    );
  }
});

it("閉じ行に含まれる強調とリンク内のコード例だけを残す", () => {
  const first = "**例 `<!-- 注記 -->`**";
  const second = "[記法 `<!-- 注記 -->`](guide.md)";
  const source = "<!-- 作業中 --> " + first + "<!-- 除外 -->" + second;
  expect(readHtml(source).querySelector("pre > code")?.textContent).toBe(
    " " + first + second,
  );
});
