import { execFileSync } from "node:child_process";
import { expect, test, vi } from "vitest";
import { inspectJavaCodePattern } from "../src/modules/java/java.ts";
import { jdkCompilerAvailable } from "./fixtures/jdkCompiler.ts";

const compiler = jdkCompilerAvailable();
const compilerVersion = compiler
  ? Number(
      /^jdk\.compiler@(\d+)/.exec(
        execFileSync("java", ["--describe-module", "jdk.compiler"], {
          encoding: "utf8",
        }),
      )?.[1],
    )
  : 0;
const options = { skip: !compiler, timeout: 45_000 };

function range(source: string, expression: string) {
  const start = source.indexOf(expression);
  if (start < 0) throw Error(`試験用の式 ${expression} がありません。`);
  return { start, end: start + expression.length };
}

test(
  "Java のコメントと文字列を除き、Unicode エスケープと CRLF の元の範囲を返す",
  options,
  async () => {
    const escapedCall = String.raw`l\u0065gacyLog( first("🌱") )`;
    const nested = "legacyLog(legacyLog(nested))";
    const visibleThroughEscape = "legacyLog(visible)";
    const source = [
      "class Log {",
      '  String example = "😀 legacyLog(other)";',
      "  void report() {",
      "    // legacyLog(comment)",
      String.raw`    // legacyLog(escapedComment);`,
      String.raw`    // comment
 ${visibleThroughEscape};`,
      `    ${escapedCall};`,
      `    ${nested};`,
      "    other.legacyLog(no);",
      "    legacyLog(extra, arg);",
      "  }",
      "}",
    ].join("\r\n");
    const pattern = "legacyLog($value$)";
    expect(
      await inspectJavaCodePattern("Log.java", { text: source, pattern }),
    ).toEqual({
      kind: "matches",
      matches: [
        range(source, visibleThroughEscape),
        range(source, escapedCall),
        range(source, nested),
        range(source, "legacyLog(nested)"),
      ],
      limited: false,
    });
    expect(
      await inspectJavaCodePattern("Log.java", {
        text: source,
        pattern,
        replace: {
          expression: "logger.info($value$)",
          ranges: [range(source, nested), range(source, escapedCall)],
        },
      }),
    ).toEqual({
      kind: "preview",
      edits: [
        { ...range(source, escapedCall), text: 'logger.info(first("🌱"))' },
        { ...range(source, nested), text: "logger.info(legacyLog(nested))" },
      ],
    });
    expect(
      await inspectJavaCodePattern("Log.java", {
        text: source,
        pattern,
        replace: {
          expression: "logger.info($value$)",
          ranges: [range(source, nested), range(source, "legacyLog(nested)")],
        },
      }),
    ).toEqual({ kind: "selection" });
  },
);

test(
  "同名の捕捉は構造が同じ式へ一致し、異なる演算子やリテラルを区別する",
  options,
  async () => {
    const matching = "check(a /* left */ + 1, a+1)";
    const source = `class Check { Object choose() { return ${matching} + check(a + 1, a - 1) + check(a, "a") + check("a", "a") + check("a" + "b", "ab"); } }`;
    expect(
      await inspectJavaCodePattern("Check.java", {
        text: source,
        pattern: "check($arg$, $arg$)",
      }),
    ).toEqual({
      kind: "matches",
      matches: [range(source, matching), range(source, 'check("a", "a")')],
      limited: false,
    });
  },
);

test(
  "文字列の連結を二項演算のまま調べ、同じ値のリテラルに一致させない",
  options,
  async () => {
    const concatenation = '"a" /* 文言 */ + "b"';
    const text = `class Demo { String one = ${concatenation}; String two = "ab"; }`;
    expect(
      await inspectJavaCodePattern("Demo.java", {
        text,
        pattern: "$left$ + $right$",
      }),
    ).toEqual({
      kind: "matches",
      matches: [range(text, concatenation)],
      limited: false,
    });
    expect(
      await inspectJavaCodePattern("Demo.java", { text, pattern: '"ab"' }),
    ).toEqual({
      kind: "matches",
      matches: [range(text, '"ab"')],
      limited: false,
    });
  },
);

test(
  "捕捉式と置換全体の演算子優先順位を再解析し、式のまとまりを保てるときだけ差分を返す",
  options,
  async () => {
    const source = "class Scale { int get() { return scale(3 + 4); } }";
    const unsafe = "class Scale { int get() { return 2 * scale(3 + 4); } }";
    const call = "scale(3 + 4)";
    for (const [text, expression] of [
      [source, "$arg$ * 2"],
      [unsafe, "$arg$ + 2"],
    ]) {
      expect(
        await inspectJavaCodePattern("Scale.java", {
          text,
          pattern: "scale($arg$)",
          replace: { expression, ranges: [range(text, call)] },
        }),
      ).toEqual({ kind: "unsafe-replacement" });
    }
    expect(
      await inspectJavaCodePattern("Scale.java", {
        text: unsafe,
        pattern: "scale($arg$)",
        replace: { expression: "(($arg$) + 2)", ranges: [range(unsafe, call)] },
      }),
    ).toEqual({
      kind: "preview",
      edits: [{ ...range(unsafe, call), text: "((3 + 4) + 2)" }],
    });
  },
);

test(
  "文法が壊れた本文、複数の式、未定義の捕捉と任意の置換位置を拒否する",
  options,
  async () => {
    const source =
      "class Log { void run() { legacyLog(current); legacyLog(other); } }";
    const pattern = "legacyLog($value$)";
    const selected = range(source, "legacyLog(current)");
    expect(
      await inspectJavaCodePattern("Log.java", {
        text: "class Log {",
        pattern,
      }),
    ).toEqual({ kind: "source-syntax" });
    expect(
      await inspectJavaCodePattern("Log.java", {
        text: source,
        pattern: "legacyLog(a); legacyLog(b)",
      }),
    ).toEqual({ kind: "pattern-syntax" });
    expect(
      await inspectJavaCodePattern("Log.java", {
        text: source,
        pattern,
        replace: { expression: "next($missing$)", ranges: [selected] },
      }),
    ).toEqual({ kind: "unbound-placeholder" });
    expect(
      await inspectJavaCodePattern("Log.java", {
        text: source,
        pattern,
        replace: { expression: "next($value$", ranges: [selected] },
      }),
    ).toEqual({ kind: "replacement-syntax" });
    expect(
      await inspectJavaCodePattern("Log.java", {
        text: source,
        pattern,
        replace: {
          expression: "next($value$)",
          ranges: [range(source, "current")],
        },
      }),
    ).toEqual({ kind: "selection" });
  },
);

test("結果は先頭から最大100件を返す", options, async () => {
  const calls = Array.from({ length: 102 }, (_, index) => `log(${index})`);
  const text = `class Log { void run() { ${calls.join("; ")}; } }`;
  expect(
    await inspectJavaCodePattern("Log.java", { text, pattern: "log($_$)" }),
  ).toEqual({
    kind: "matches",
    limited: true,
    matches: calls.slice(0, 100).map((call) => range(text, call)),
  });
});

test("バイト上限と壊れた UTF-16 を JVM 起動前に扱う", async () => {
  const pattern = "log($value$)";
  const text = "class Log {}";
  expect(
    await inspectJavaCodePattern("Log.java", {
      text: "🎋".repeat(140_000),
      pattern,
    }),
  ).toEqual({ kind: "limit" });
  expect(
    await inspectJavaCodePattern("Log.java", {
      text,
      pattern: "森".repeat(1_500),
    }),
  ).toEqual({ kind: "limit" });
  expect(
    await inspectJavaCodePattern("Log.java", {
      text,
      pattern,
      replace: {
        expression: "森".repeat(1_500),
        ranges: [{ start: 1, end: 2 }],
      },
    }),
  ).toEqual({ kind: "limit" });
  expect(
    await inspectJavaCodePattern("Log.java", { text: "\uD800", pattern }),
  ).toEqual({ kind: "source-syntax" });
  expect(
    await inspectJavaCodePattern("Log.java", { text, pattern: "\uD800" }),
  ).toEqual({ kind: "pattern-syntax" });
  expect(
    await inspectJavaCodePattern("Log.java", {
      text,
      pattern,
      replace: { expression: "\uD800", ranges: [{ start: 1, end: 2 }] },
    }),
  ).toEqual({ kind: "replacement-syntax" });
});

test(
  "大きい捕捉式を複製した結果が上限を超えると差分を返さない",
  options,
  async () => {
    const capture = `log("${"x".repeat(280_000)}")`;
    const text = `class Log { Object value = ${capture}; }`;
    expect(
      await inspectJavaCodePattern("Log.java", {
        text,
        pattern: "log($value$)",
        replace: {
          expression: "next($value$, $value$)",
          ranges: [range(text, capture)],
        },
      }),
    ).toEqual({ kind: "replacement-limit" });
  },
);

test(
  "型名や注釈の要素名を値式として扱わず、同じ名前の値を検索できる",
  options,
  async () => {
    const text = [
      "@Label(name = 1)",
      "class Demo {",
      "  Object type = String.class;",
      "  Object direct = String.valueOf(x);",
      "  Object invoked = factory().valueOf(x);",
      "  Object name = name;",
      "  Runnable task = factory()::run;",
      "}",
    ].join("\n");
    const empty = { kind: "matches", matches: [], limited: false };
    expect(
      await inspectJavaCodePattern("Demo.java", {
        text,
        pattern: "$type$.class",
      }),
    ).toEqual(empty);
    expect(
      await inspectJavaCodePattern("Demo.java", {
        text,
        pattern: "$name$ = 1",
      }),
    ).toEqual(empty);
    expect(
      await inspectJavaCodePattern("Demo.java", { text, pattern: "Label" }),
    ).toEqual(empty);
    expect(
      await inspectJavaCodePattern("Demo.java", { text, pattern: "Label" }),
    ).toEqual(empty);
    for (const [pattern, expression] of [
      ["name", "name;"],
      ["1", "1)"],
      ["$receiver$.valueOf($value$)", "factory().valueOf(x)"],
    ]) {
      const { start } = range(text, expression);
      const end =
        start +
        (expression === "name;" || expression === "1)"
          ? pattern.length
          : expression.length);
      expect(
        await inspectJavaCodePattern("Demo.java", { text, pattern }),
      ).toEqual({ kind: "matches", matches: [{ start, end }], limited: false });
    }
    expect(
      await inspectJavaCodePattern("Demo.java", { text, pattern: "factory()" }),
    ).toEqual({
      kind: "matches",
      limited: false,
      matches: [
        range(text, "factory()"),
        {
          start: text.lastIndexOf("factory()"),
          end: text.lastIndexOf("factory()") + "factory()".length,
        },
      ],
    });
  },
);

test(
  "引数として捕捉した変数を置換先の呼び出しのレシーバーにできる",
  options,
  async () => {
    const text = "class Demo { String value() { return original(item); } }";
    const selected = range(text, "original(item)");
    expect(
      await inspectJavaCodePattern("Demo.java", {
        text,
        pattern: "original($value$)",
        replace: { expression: "$value$.toString()", ranges: [selected] },
      }),
    ).toEqual({
      kind: "preview",
      edits: [{ ...selected, text: "item.toString()" }],
    });
  },
);

test(
  "Java 21 の switch の定数ラベルとガード式を検索する",
  { ...options, skip: compilerVersion < 21 },
  async () => {
    const text = `class Demo { int choose(Object input) {
    return switch (input) {
      case "hit" -> 1;
      case String s when allowed() -> 2;
      default -> 0;
    };
  } }`;
    for (const pattern of ['"hit"', "allowed()"]) {
      expect(
        await inspectJavaCodePattern("Demo.java", { text, pattern }),
      ).toEqual({
        kind: "matches",
        limited: false,
        matches: [range(text, pattern)],
      });
    }
  },
);

test("走査順とは独立に本文で先に出る100件を返す", options, async () => {
  const fields = Array.from(
    { length: 99 },
    (_, index) => `String f${index} = "hit";`,
  ).join("\n");
  const text = `class Demo {\n${fields}\nvoid run() { target("hit").<@Tag("hit") @Tag2("hit") String>run(); }\n}`;
  const expected = [...text.matchAll(/"hit"/g)]
    .slice(0, 100)
    .map(({ index }) => ({ start: index, end: index + 5 }));
  expect(
    await inspectJavaCodePattern("Demo.java", { text, pattern: '"hit"' }),
  ).toEqual({
    kind: "matches",
    limited: true,
    matches: expected,
  });
});

test("深く入れ子になった式の解析を中断し、原因を伝える", options, async () => {
  const expression = `${"(".repeat(25_000)}1${")".repeat(25_000)}`;
  const text = `class Demo { int value = ${expression}; }`;
  expect(
    await inspectJavaCodePattern("Demo.java", { text, pattern: "1" }),
  ).toEqual({ kind: "depth-limit" });
});

test(
  "列挙定数の合成コンストラクターを候補にせず、実際に書かれた引数を検索する",
  options,
  async () => {
    const text = "enum E { RED(1), BLUE(2); E(int value) {} }";
    expect(
      await inspectJavaCodePattern("E.java", {
        text,
        pattern: "new E($value$)",
      }),
    ).toEqual({ kind: "matches", matches: [], limited: false });
    const start = text.indexOf("1");
    expect(
      await inspectJavaCodePattern("E.java", { text, pattern: "1" }),
    ).toEqual({
      kind: "matches",
      matches: [{ start, end: start + 1 }],
      limited: false,
    });
  },
);

test(
  "制御文に必須の丸括弧を除き、式のグループ化に使った括弧だけを置換する",
  options,
  async () => {
    const text =
      "class Demo { void run() { if (count < 0) return; while ((count > 0)) step(); } }";
    const pattern = "($value$)";
    const selected = range(text, "(count > 0)");
    expect(
      await inspectJavaCodePattern("Demo.java", { text, pattern }),
    ).toEqual({ kind: "matches", matches: [selected], limited: false });
    expect(
      await inspectJavaCodePattern("Demo.java", {
        text,
        pattern,
        replace: { expression: "$value$", ranges: [selected] },
      }),
    ).toEqual({ kind: "preview", edits: [{ ...selected, text: "count > 0" }] });
  },
);

test(
  "交差型、ワイルドカードと型注釈付きのキャストを照合し、別の型は除く",
  options,
  async () => {
    const text = [
      "class Demo {",
      "  Object one = (One & Two) first;",
      "  Object other = (Two & One) second;",
      "  Object list = (java.util.List<?>) third;",
      "  Object bound = (java.util.List<? extends One>) second;",
      "  Object marked = (@Ann Thing) fourth;",
      "  Object different = (@Other Thing) fourth;",
      "}",
    ].join("\n");
    for (const [type, value] of [
      ["One & Two", "first"],
      ["java.util.List<?>", "third"],
      ["java.util.List<? extends One>", "second"],
      ["@Ann Thing", "fourth"],
    ]) {
      expect(
        await inspectJavaCodePattern("Demo.java", {
          text,
          pattern: `(${type}) $value$`,
        }),
      ).toEqual({
        kind: "matches",
        matches: [range(text, `(${type}) ${value}`)],
        limited: false,
      });
    }
    expect(
      await inspectJavaCodePattern("Demo.java", {
        text,
        pattern: "(@Ann Thing) $value$",
        replace: {
          expression: "next((@Ann Thing) $value$)",
          ranges: [range(text, "(@Ann Thing) fourth")],
        },
      }),
    ).toEqual({
      kind: "preview",
      edits: [
        {
          ...range(text, "(@Ann Thing) fourth"),
          text: "next((@Ann Thing) fourth)",
        },
      ],
    });
  },
);

test(
  "負の十進整数を元の表記で検索し、単項演算のオペランドと区別する",
  options,
  async () => {
    const text = "class Demo { int x = -1; int y = -other; int z = - 1; }";
    for (const [pattern, expression] of [
      ["-$value$", "-other"],
      ["-1", "-1"],
      ["- 1", "- 1"],
    ]) {
      expect(
        await inspectJavaCodePattern("Demo.java", { text, pattern }),
      ).toEqual({
        kind: "matches",
        matches: [range(text, expression)],
        limited: false,
      });
    }
  },
);

test(
  "代入と増減の対象を明らかな非変数へ変更せず、式全体は置換できる",
  options,
  async () => {
    const text = "class Demo { int a; void apply() { a = 1; a++; (a) += 1; } }";
    for (const [context, offset, expression] of [
      ["a = 1", 0, "2"],
      ["a++", 0, "3"],
      ["(a) += 1", 1, "4"],
    ] as const) {
      const start = range(text, context).start + offset;
      expect(
        await inspectJavaCodePattern("Demo.java", {
          text,
          pattern: "a",
          replace: { expression, ranges: [{ start, end: start + 1 }] },
        }),
      ).toEqual({ kind: "unsafe-replacement" });
    }
    const assignment = range(text, "a = 1");
    expect(
      await inspectJavaCodePattern("Demo.java", {
        text,
        pattern: "a = $value$",
        replace: { expression: "$value$ = 2", ranges: [assignment] },
      }),
    ).toEqual({ kind: "unsafe-replacement" });
    expect(
      await inspectJavaCodePattern("Demo.java", {
        text,
        pattern: "a = $value$",
        replace: { expression: "set($value$)", ranges: [assignment] },
      }),
    ).toEqual({ kind: "preview", edits: [{ ...assignment, text: "set(1)" }] });
    const use = range(text, "a++");
    expect(
      await inspectJavaCodePattern("Demo.java", {
        text,
        pattern: "$value$++",
        replace: { expression: "increment($value$)", ranges: [use] },
      }),
    ).toEqual({ kind: "preview", edits: [{ ...use, text: "increment(a)" }] });
  },
);

test(
  "改行を指定した置換式は CRLF の引数行を維持した差分を返す",
  options,
  async () => {
    const expression = "log(\r\n    draft\r\n  )";
    const text = `class Demo { Object status = ${expression}; }`;
    const selected = range(text, expression);
    expect(
      await inspectJavaCodePattern("Demo.java", {
        text,
        pattern: "log($value$)",
        replace: {
          expression: "logger.info(\r\n    $value$\r\n  )",
          ranges: [selected],
        },
      }),
    ).toEqual({
      kind: "preview",
      edits: [{ ...selected, text: "logger.info(\r\n    draft\r\n  )" }],
    });
  },
);

test("java が見つからないと JDK の準備を促せる", async () => {
  vi.stubEnv("PATH", "");
  try {
    expect(
      await inspectJavaCodePattern("Log.java", {
        text: "class Log {}",
        pattern: "log($value$)",
      }),
    ).toEqual({ kind: "jdk" });
  } finally {
    vi.unstubAllEnvs();
  }
});
