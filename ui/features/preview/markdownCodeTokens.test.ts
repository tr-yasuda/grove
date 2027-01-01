// @vitest-environment jsdom
import { deferred } from "../../../test/deferred.ts";
import { expect, test, vi } from "vitest";
import { codeLanguage, codeSpans } from "./markdownCodeTokens.ts";

test("初めて開いた JavaScript の未完成なコード例を色分けする", async () => {
  const text = '// 😀説明\nconst name = "Grove";\ndocument.wr';
  const language = codeLanguage("javascript");
  expect(language).toBeDefined();
  const spans = await codeSpans(
    text,
    language!,
    100,
    new AbortController().signal,
  );

  expect(
    spans.map(({ from, to, color }) => [text.slice(from, to), color]),
  ).toEqual([
    ["// 😀説明", "comment"],
    ["const", "keyword"],
    ['"Grove"', "string"],
  ]);
});

test("言語指定の最初の語だけから同梱の字句解析を選ぶ", () => {
  expect(
    [" JS example.js", "TS", "json", "JSONC", "Py", "bash", "C++", "yml"].map(
      codeLanguage,
    ),
  ).toEqual([
    "grove-js",
    "grove-ts",
    "grove-js",
    "grove-js",
    "python",
    "shell",
    "cpp",
    "yaml",
  ]);
  expect(
    ["", "plain", "unknown", "constructor", "grove-js"].map(codeLanguage),
  ).toEqual([undefined, undefined, undefined, undefined, undefined]);
});

test("JSON の文字列、数値、真偽値に対応する範囲を返す", async () => {
  const text = '{"message": "😀", "count": 42, "visible": true}';
  const language = codeLanguage("json");
  expect(language).toBeDefined();
  const spans = await codeSpans(
    text,
    language!,
    100,
    new AbortController().signal,
  );

  expect(
    spans.map(({ from, to, color }) => [text.slice(from, to), color]),
  ).toEqual([
    ['"message"', "string"],
    ['"😀"', "string"],
    ['"count"', "string"],
    ["42", "number"],
    ['"visible"', "string"],
    ["true", "keyword"],
  ]);
});

test("色付けの範囲数が上限を超えたらブロックを単色で表示する", async () => {
  const text = 'const name = "Grove";';
  const signal = new AbortController().signal;

  expect(await codeSpans(text, "grove-js", 2, signal)).toHaveLength(2);
  expect(await codeSpans(text, "grove-js", 1, signal)).toEqual([]);
});

test("字句解析器の準備中に中止したブロックを色付けしない", async () => {
  const { editor } = await import("monaco-editor/editor/editor.api.js");
  const ready = deferred<string>();
  const colorize = vi
    .spyOn(editor, "colorize")
    .mockReturnValueOnce(ready.promise);
  const tokenize = vi.spyOn(editor, "tokenize");
  const controller = new AbortController();
  try {
    const result = codeSpans(
      "const value: number = 42;",
      "grove-ts",
      100,
      controller.signal,
    );
    await vi.waitFor(() =>
      expect(colorize).toHaveBeenCalledWith("", "grove-ts", {}),
    );
    controller.abort();
    ready.resolve("");
    expect(await result).toEqual([]);
    expect(tokenize).not.toHaveBeenCalled();
  } finally {
    colorize.mockRestore();
    tokenize.mockRestore();
  }
});

test.each(["php", "html"])(
  "初回の %s フェンスでタグと埋め込み言語を色分けする",
  async (name) => {
    const text =
      '<style>body { color: green }</style>\n<script>const x = "ok";</script>';
    const language = codeLanguage(name);
    expect(language).toBeDefined();
    const spans = await codeSpans(
      text,
      language!,
      100,
      new AbortController().signal,
    );

    const coloredText = spans.map(({ from, to, color }) => [
      text.slice(from, to),
      color,
    ]);
    expect(coloredText).toEqual(
      expect.arrayContaining([
        ["style", "type"],
        ["body", "type"],
        ["const", "keyword"],
      ]),
    );
  },
);

test("文法の準備が失敗しても他の言語の色分けは使える", async () => {
  const { editor } = await import("monaco-editor/editor/editor.api.js");
  const load = vi
    .spyOn(editor, "colorize")
    .mockRejectedValueOnce(Error("grammar"));
  const signal = new AbortController().signal;
  try {
    await expect(codeSpans("return 42", "python", 5, signal)).rejects.toThrow(
      "grammar",
    );
    expect(await codeSpans("return 42", "grove-js", 5, signal)).toContainEqual({
      from: 7,
      to: 9,
      color: "number",
    });
  } finally {
    load.mockRestore();
  }
});
test("JavaScript の正規表現は文字列として着色する", async () => {
  const text = "const rx = /ab/i;";
  const spans = await codeSpans(
    text,
    "grove-js",
    20,
    new AbortController().signal,
  );
  expect(
    spans
      .filter((s) => s.color === "string")
      .map((s) => text.slice(s.from, s.to))
      .join(""),
  ).toContain("ab");
});
test("JSON ファイルを開く前でも HTML に埋め込んだ JSON の値に色が付く", async () => {
  const text = '<script type="application/json">{"x":42}</script>';
  const spans = await codeSpans(
    text,
    "html",
    100,
    new AbortController().signal,
  );
  expect(spans.map((s) => [text.slice(s.from, s.to), s.color])).toContainEqual([
    "42",
    "number",
  ]);
});
test.each([
  ["html", "application/json"],
  ["php", "application/ld+json"],
  ["php", "JSON"],
])(
  "%s に埋め込んだ %s のコメントを複数行にわたって色分けする",
  async (language, type) => {
    const body = `{/* 😀コメント
  "hidden": 31
*/ "visible": 42}`;
    const openingTag = `<script type="${type}">`;
    const text = `${openingTag}${body}</script>`;
    const spans = await codeSpans(
      text,
      language,
      100,
      new AbortController().signal,
    );
    expect(
      spans
        .filter(
          ({ from }) =>
            from >= openingTag.length && from < openingTag.length + body.length,
        )
        .map(({ from, to, color }) => [text.slice(from, to), color]),
    ).toEqual([
      ["/* 😀コメント", "comment"],
      ['  "hidden": 31', "comment"],
      ["*/", "comment"],
      ['"visible"', "string"],
      ["42", "number"],
    ]);
  },
);

test("埋め込み JSON のコメントを次の script 要素へ引き継がない", async () => {
  const text =
    '<script type="application/json">/* 注記</script>\n<script type="application/json">75</script>';
  const spans = await codeSpans(
    text,
    "html",
    100,
    new AbortController().signal,
  );
  expect(
    spans
      .filter(({ color }) => color === "comment" || color === "number")
      .map(({ from, to, color }) => [text.slice(from, to), color]),
  ).toEqual([
    ["/* 注記", "comment"],
    ["75", "number"],
  ]);
});
test("開始タグのない PHP の例でも原稿どおりの位置で色分けする", async () => {
  const text = 'echo "probe";\n$count = 123;';
  const spans = await codeSpans(text, "php", 100, new AbortController().signal);
  expect(spans.map((s) => text.slice(s.from, s.to))).toEqual(
    expect.arrayContaining(["echo", '"probe"', "123"]),
  );
});
test("HTML に埋め込んだ JSON-LD の値を色分けする", async () => {
  const text = '<script type="application/ld+json">{"count":567}</script>';
  const spans = await codeSpans(
    text,
    "html",
    100,
    new AbortController().signal,
  );
  expect(spans.map((s) => [text.slice(s.from, s.to), s.color])).toContainEqual([
    "567",
    "number",
  ]);
});
test("埋め込み JSON の先頭にある数値も欠けない", async () => {
  const text = '<script type="application/json">123</script>';
  const spans = await codeSpans(
    text,
    "html",
    100,
    new AbortController().signal,
  );
  expect(spans.map((s) => [text.slice(s.from, s.to), s.color])).toContainEqual([
    "123",
    "number",
  ]);
});
test.each([
  'echo "<?php";',
  "/* <?php */ echo 12;",
  "echo '<?=';",
  "// <?php\necho 12;",
])("PHP 断片の文字列やコメントの開始タグを無視する %s", async (text) => {
  const spans = await codeSpans(text, "php", 100, new AbortController().signal);
  expect(spans.map((s) => text.slice(s.from, s.to))).toContain("echo");
});
test("本文に続いて PHP の開始タグがあれば本文を PHP として色分けしない", async () => {
  const text = "echo 42 <?php echo 123; ?>";
  const spans = await codeSpans(text, "php", 100, new AbortController().signal);
  expect(
    spans.filter((s) => text.slice(s.from, s.to) === "echo").map((s) => s.from),
  ).toEqual([text.lastIndexOf("echo")]);
});
test.each([
  'Search results include "<strong><?= 42 ?></strong>".',
  "Search for '<strong><?= 42 ?></strong>'.",
  'Welcome "<strong><?= 42 ?></strong>"!',
  'Welcome "\n<strong><?= 42 ?></strong>\n"!',
])("HTML 本文の引用符の内側にある PHP を色分けする %s", async (text) => {
  const spans = await codeSpans(text, "php", 100, new AbortController().signal);
  expect(
    spans.map(({ from, to, color }) => [text.slice(from, to), color]),
  ).toEqual([
    ["strong", "type"],
    ["42", "number"],
    ["strong", "type"],
  ]);
});
test.each([
  "It's",
  "https://example.com",
  "It's ready.\n",
  "We're ready.\n\nHere:",
])(
  "開始タグの前に引用符や URL を含む本文があっても PHP に切り替える %s",
  async (prefix) => {
    const text = `${prefix} <?php echo 123; ?>`;
    const spans = await codeSpans(
      text,
      "php",
      100,
      new AbortController().signal,
    );
    expect(
      spans.map(({ from, to, color }) => [text.slice(from, to), color]),
    ).toEqual([
      ["echo", "keyword"],
      ["123", "number"],
    ]);
  },
);
test.each([
  ['echo "It\'s <?php echo 123; ?>";', "string"],
  ["b'before <?php echo 123; ?>';", "string"],
  ["echo 'before\n<?php echo 123; ?>';", "string"],
  ['echo "before\n<?php echo 123; ?>";', "string"],
  ["echo'before <?php echo 123; ?>';", "string"],
  ["yield from'before <?php echo 123; ?>';", "string"],
  ['yield\nfrom "<?php echo 123; ?>";', "string"],
  ['$source = "<strong><?php echo 123; ?></strong>";', "string"],
  ['render("<strong><?php echo 123; ?></strong>");', "string"],
  ['FEATURE and print "<strong><?php echo 123; ?></strong>";', "string"],
  ["// https://example.com <?php echo 123; ?>\necho 42;", "comment"],
])(
  "PHP 断片の文字列やコメントに含まれるタグを開始タグとして扱わない %s",
  async (text, color) => {
    const spans = await codeSpans(
      text,
      "php",
      100,
      new AbortController().signal,
    );
    const from = text.indexOf("<?php");
    const to = text.indexOf("123") + 3;
    expect(
      spans.find((span) => span.from <= from && span.to >= to)?.color,
    ).toBe(color);
  },
);
test.each([
  '<script type="<?= 42 ?>">text</script>',
  "<style type='text/<?php echo 42; ?>'></style>",
  'Hello <a href="<?php echo 42; ?>">link</a>',
  "<a href='/article/<?= 42 ?>'>link</a>",
  '<?php echo 1; ?> <a title="prefix <?php echo 42; ?> suffix">link</a>',
  'Hello <a title=\n"before &quot;here&quot;\n\n<?php echo 42; ?>">link</a>',
])(
  "HTML 属性の中でも PHP の数値を原稿と同じ位置に表示する %s",
  async (text) => {
    const spans = await codeSpans(
      text,
      "php",
      100,
      new AbortController().signal,
    );
    const colors = spans.map((s) => [text.slice(s.from, s.to), s.color]);
    expect(colors).toContainEqual(["42", "number"]);
    expect(
      spans
        .filter(
          (s) => s.color === "keyword" && text.slice(s.from, s.to) === "echo",
        )
        .map((s) => s.from),
    ).toEqual(Array.from(text.matchAll(/echo/g), (match) => match.index));
  },
);

test.each(["echo <<<END", 'echo <<<"END"', "echo <<<'END'", "<<<END"])(
  "PHP の複数行文字列は開始タグのような本文も文字列として表示する %s",
  async (opening) => {
    const body = "<?php echo 123; ?>";
    const text = `${opening}\n${body}\nEND;\necho 42;`;
    const spans = await codeSpans(
      text,
      "php",
      100,
      new AbortController().signal,
    );
    const colorAt = (offset: number) =>
      spans.find((span) => span.from <= offset && offset < span.to)?.color;
    const from = text.indexOf(body);
    for (let offset = from; offset < from + body.length; offset++) {
      expect(colorAt(offset)).toBe("string");
    }
    expect(colorAt(text.lastIndexOf("echo"))).toBe("keyword");
    expect(colorAt(text.indexOf("42"))).toBe("number");
  },
);

test("PHP の文字列に含まれる属性の例を HTML として解析しない", async () => {
  const text = `echo '<a href="<?php echo 42; ?>">';`;
  const spans = await codeSpans(text, "php", 100, new AbortController().signal);
  expect(spans.map((s) => text.slice(s.from, s.to))).toEqual([
    "echo",
    text.slice(5, -1),
  ]);
});

test.each(['title="', 'title=\n"'])(
  "PHP の複数行文字列に含まれる HTML 属性は文字列のまま表示する %s",
  async (attribute) => {
    const body = "<?php echo 42; ?>";
    const text = `echo '<a ${attribute}before &quot;here&quot;\n\n${body}">';`;
    const spans = await codeSpans(
      text,
      "php",
      100,
      new AbortController().signal,
    );
    const from = text.indexOf(body);
    expect(
      spans.find((span) => span.from <= from && span.to >= from + body.length)
        ?.color,
    ).toBe("string");
  },
);

test.each(['"', "'"])(
  "HTML 属性と PHP 文字列で同じ引用符を使っても色分けする %s",
  async (quote) => {
    const text = `Hello <a href=${quote}<?php echo ${quote}value${quote}; echo 87; ?>${quote}>link</a>`;
    const spans = await codeSpans(
      text,
      "php",
      100,
      new AbortController().signal,
    );
    expect(
      spans
        .filter((span) => span.color !== "type")
        .map(({ from, to, color }) => [text.slice(from, to), color]),
    ).toEqual([
      ["echo", "keyword"],
      [`${quote}value${quote}`, "string"],
      ["echo", "keyword"],
      ["87", "number"],
    ]);
  },
);

test.each(["css", "less", "scss", "postcss"])(
  "%s の宣言で数値を属性名から区別する",
  async (language) => {
    const text = ".box { margin: 12px; opacity: 0.75; color: #fff; }";
    const spans = await codeSpans(
      text,
      language,
      100,
      new AbortController().signal,
    );
    const colorAt = (offset: number) =>
      spans.find((span) => span.from <= offset && offset < span.to)?.color;
    for (const value of ["12px", "0.75", "#fff"]) {
      for (let i = 0; i < value.length; i++)
        expect(colorAt(text.indexOf(value) + i)).toBe("number");
    }
    expect(colorAt(text.indexOf("margin"))).not.toBe("number");
  },
);
