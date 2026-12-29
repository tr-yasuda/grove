import { runInNewContext } from "node:vm";
import { typescript as ts } from "monaco-editor/languages/features/typescript/lib/typescriptServices.js";
import { expect, it } from "vitest";
import { joinIfText } from "./joinIfText.ts";

function join(markedSource: string, path = "report.js") {
  const start = markedSource.indexOf("⟦");
  const end = markedSource.indexOf("⟧") - 1;
  const source = markedSource.replace("⟦", "").replace("⟧", "");
  return joinIfText(source, path, start, end);
}

it.each([
  "⟦if (a) { if (b) { report(); } } else { recover(); }⟧",
  "⟦if (a) { if (b) { report(); } else { recover(); } }⟧",
  "⟦if (a) if (b) { report(); }⟧",
  "⟦if (a) { if (b) report(); }⟧",
  "⟦if (a) { ; if (b) { report(); } }⟧",
  "⟦if (a) { remember(); if (b) { report(); } }⟧",
  "⟦if (a) { if (b) { report(); } clean(); }⟧",
  "if (a) { ⟦if (b) { report(); }⟧ }",
  "⟦if (a) { if (b) { report(); }⟧ }",
  "if (⟦a) { if (b) { report(); } }⟧",
  "⟦if (a) { if (b) { report(); } } twice();⟧",
  'const example = "⟦if (a) { if (b) { report(); } }⟧";',
  "if (a) { ⟦\n ⟧ if (b) { report(); } }",
])("選択の形が異なる場合は変更しない %s", (source) => {
  expect(join(source)).toEqual({ kind: "selection" });
});

it("編集中のファイルに構文エラーがあれば変換しない", () => {
  expect(join("function (\n⟦if (a) { if (b) { report(); } }⟧")).toEqual({
    kind: "syntax",
  });
});

it.each([
  "⟦if (a) { /* レビュー用メモ */ if (b) { report(); } }⟧",
  "⟦if (a) { if (b) { report(); } // レビュー用メモ\n}⟧",
  "⟦if (a) /* レビュー用メモ */ { if (b) { report(); } }⟧",
  "⟦if (a) { if (b) /* レビュー用メモ */ { report(); } }⟧",
  "⟦if (a) { if (b /* レビュー用メモ */) { report(); } }⟧",
  "// @ts-expect-error\n// 理由\n⟦if (a) { if (b) { report(); } }⟧",
  "// @ts-expect-error\nvoid 0; ⟦if (outerUndefined) {\n  if (innerUndefined) {}\n}⟧",

  "⟦if (a) { if (b) { report(); } }⟧ // eslint-disable-line no-undef",
  "⟦if (a) { if (b) {} }⟧/* eslint-disable-line no-undef */",
  "/* @jsx */⟦if (a) { if (b) {} }⟧",
  "/* eslint-disable */⟦if (a) { if (b) {} }⟧",
  '/* eslint   no-undef: "off" */⟦if (a) { if (b) {} }⟧',
  '/* eslint "@typescript-eslint/no-explicit-any": "off" */⟦if (a) { if (b) {} }⟧',
  "⟦if (a /* eslint-disable-next-line no-undef */ && b) { if (b) {} }⟧",
  "⟦if (outerUndefined) {\n  if (innerUndefined) { // eslint-disable-line no-undef\n    report();\n  }\n}⟧",
  "/* eslint-disable-line no-undef */ ⟦if (\n  outerUndefined\n) { if (innerUndefined) {} }⟧",
  "// eslint-disable-next-line no-undef\n⟦if (a) { if (b) {} }⟧",
  "// deno-lint-ignore no-explicit-any\n⟦if ((enabled as any)) {\n  if ((input as any).ready) { report(); }\n}⟧",

  "/* istanbul\n ignore if */\n⟦if (a) { if (b) {} }⟧",
  "/* v8  ignore\t next */\n⟦if (a) { if (b) {} }⟧",
  "⟦if (a) {\n  if (b) {\n    localUnknown(); /* eslint-disable-line no-undef */ }\n}⟧ globalUnknown();",
  "⟦if (a) {\n  if (b) {\n    // eslint-disable-next-line no-undef\n  }\n}⟧ globalUnknown();",
])(
  "コメントが消えたり指示の対象が変わったりする場合は変更しない %s",
  (source) => {
    expect(join(source, "report.ts")).toEqual({ kind: "comment" });
  },
);

it("条件と本文に含まれる通常のコメントと他の文を保持する", () => {
  expect(
    join(
      "// run reports\n⟦  if (a /* selection */ || b) { if ((c)) { /* report */ report(); } }⟧\nremember();",
    ),
  ).toEqual({
    kind: "ready",
    replacement:
      "// run reports\n  if ((a /* selection */ || b) && ((c))) { /* report */ report(); }\nremember();",
  });
});

it("テンプレート・継続行の文字列・JSX テキスト・コメントの空白を保って字下げを戻す", () => {
  const source = [
    "function publish() {",
    " ⟦ if (a) {",
    "    if (b) {",
    "      report(`first",
    "      second`);",
    '      report("first\\',
    '      second");',
    "      render(<p>first",
    "      second</p>);",
    "      /* first",
    "      second */",
    "    }",
    "  } ⟧",
    "}",
  ].join("\r\n");
  expect(join(source, "report.jsx")).toEqual({
    kind: "ready",
    replacement: [
      "function publish() {",
      "  if ((a) && (b)) {",
      "    report(`first",
      "      second`);",
      '    report("first\\',
      '      second");',
      "    render(<p>first",
      "      second</p>);",
      "    /* first",
      "      second */",
      "  } ",
      "}",
    ].join("\r\n"),
  });
});

it("タブの字下げ、選択外の行末と内側の空ブロックを保持する", () => {
  expect(
    join("before();\n\t⟦if (a) {\n\t\tif (b) {\n\t\t}\n\t}⟧\nafter();"),
  ).toEqual({
    kind: "ready",
    replacement: "before();\n\tif ((a) && (b)) {\n\t}\nafter();",
  });
});

it("内側の if の字下げを外側と比較できない場合は本文の列を保つ", () => {
  expect(join("  ⟦if (a) {\n\tif (b) {\n\t\treport();\n\t}\n  }⟧")).toEqual({
    kind: "ready",
    replacement: "  if ((a) && (b)) {\n\t\treport();\n\t}",
  });
});

const selectedConditions =
  "if (first() || alternate()) { if (second() ?? fallback()) { report(); } }";

function replacementOf(result: ReturnType<typeof join>) {
  expect(result.kind).toBe("ready");
  if (result.kind !== "ready") throw Error("条件をまとめられませんでした。");
  return result.replacement;
}

it.each([
  {
    first: true,
    alt: false,
    second: true,
    calls: ["first", "second", "report"],
  },
  { first: false, alt: false, second: true, calls: ["first", "alternate"] },
  {
    first: false,
    alt: true,
    second: false,
    calls: ["first", "alternate", "second"],
  },
  {
    first: true,
    alt: false,
    second: null,
    calls: ["first", "second", "fallback", "report"],
  },
])("条件を左から一度ずつ評価し、短絡と優先順位を保つ %j", (example) => {
  const updated = replacementOf(join(`⟦${selectedConditions}⟧`));
  for (const script of [selectedConditions, updated]) {
    const calls: string[] = [];
    runInNewContext(script, {
      first: () => {
        calls.push("first");
        return example.first;
      },
      alternate: () => {
        calls.push("alternate");
        return example.alt;
      },
      second: () => {
        calls.push("second");
        return example.second;
      },
      fallback: () => {
        calls.push("fallback");
        return true;
      },
      report: () => calls.push("report"),
    });
    expect(calls).toEqual(example.calls);
  }
});

it.each([
  { failing: "first", calls: ["first"] },
  { failing: "second", calls: ["first", "second"] },
  { failing: "report", calls: ["first", "second", "report"] },
])("例外をそのまま呼び出し元に伝えて後続の処理を止める %j", (example) => {
  const updated = replacementOf(join(`⟦${selectedConditions}⟧`));
  const failure = Error("order system failed");
  for (const script of [selectedConditions, updated]) {
    const calls: string[] = [];
    const invoke = (name: string) => () => {
      calls.push(name);
      if (name === example.failing) throw failure;
      return true;
    };
    let thrown: unknown;
    try {
      runInNewContext(script, {
        first: invoke("first"),
        second: invoke("second"),
        report: invoke("report"),
      });
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBe(failure);
    expect(calls).toEqual(example.calls);
  }
});

it("TypeScript の絞り込みを次の条件と本文で使える", () => {
  const source = [
    'type Status = { kind: "ready"; order: { amount: number } } | { kind: "pending" };',
    "declare function send(amount: number): void;",
    "export function confirm(status: Status | null) {",
    '  ⟦if (status !== null && status.kind === "ready") {',
    "    if (status.order.amount > 0) {",
    "      send(status.order.amount);",
    "    }",
    "  }⟧",
    "}",
  ].join("\n");
  const filename = "/report.ts";
  const updated = replacementOf(join(source, filename));
  for (const script of [source.replace(/[⟦⟧]/gu, ""), updated]) {
    const language = ts.createLanguageService({
      getCompilationSettings: () => ({ strict: true, noLib: true }),
      getCurrentDirectory: () => "/",
      getDefaultLibFileName: () => "lib.d.ts",
      getScriptFileNames: () => [filename],
      getProjectVersion: () => "1",
      getScriptVersion: () => "1",
      getScriptSnapshot: (name) =>
        name === filename ? ts.ScriptSnapshot.fromString(script) : undefined,
      fileExists: (name) => name === filename,
      readFile: (name) => (name === filename ? script : undefined),
      useCaseSensitiveFileNames: () => true,
    });
    try {
      expect(language.getSyntacticDiagnostics(filename)).toEqual([]);
      expect(language.getSemanticDiagnostics(filename)).toEqual([]);
    } finally {
      language.dispose();
    }
  }
});

it.each([
  ["report.cts", "import thing = require('./thing');\n", "return true;"],
  ["report.cjs", "", "return true;"],
  ["report.mts", "", "await report();"],
  ["report.mjs", "", "await report();"],
  ["report.tsx", "const size: number = 3;\n", "draw(<span>{size}</span>);"],
  ["report.ts", "@sealed class Item {}\n", "report();"],
  ["report.ts", "export @sealed class Item {}\n", "report();"],
])("%s の構文でファイル全体を解析して条件をまとめる", (path, before, body) => {
  expect(join(`${before}⟦if (a) { if (b) { ${body} } }⟧`, path)).toEqual({
    kind: "ready",
    replacement: `${before}if ((a) && (b)) { ${body} }`,
  });
});

it("解析前に本文の大きさを制限する", () => {
  expect(join("⟦if (a) { if (b) {} }⟧\n//" + "a".repeat(131_072))).toEqual({
    kind: "sourceLimit",
  });
});

it("残すブロックで次の文に適用する指示コメントは対象の文と一緒に保持する", () => {
  expect(
    join(
      "⟦if (a) {\n  if (b) {\n    // @ts-expect-error\n    report();\n  }\n}⟧",
    ),
  ).toEqual({
    kind: "ready",
    replacement: "if ((a) && (b)) {\n  // @ts-expect-error\n  report();\n}",
  });
});

it("前の文だけを対象とする指示があっても次の if はまとめられる", () => {
  expect(join("// @ts-expect-error\nother();\n⟦if (a) { if (b) {} }⟧")).toEqual(
    {
      kind: "ready",
      replacement: "// @ts-expect-error\nother();\nif ((a) && (b)) {}",
    },
  );
});

it("同じ行の前後にある通常のコメントを残す", () => {
  expect(join("/* before */⟦if (a) { if (b) {} }⟧/* after */")).toEqual({
    kind: "ready",
    replacement: "/* before */if ((a) && (b)) {}/* after */",
  });
});

it("次の文だけを対象とする指示コメントとコメントではない指示の文字列を保つ", () => {
  const before = 'const note = "eslint-disable-line";\n/* ordinary */ ';
  const after = "\n// eslint-disable-next-line no-undef\nother();";
  expect(join(`${before}⟦if (a) { if (b) {} }⟧${after}`)).toEqual({
    kind: "ready",
    replacement: `${before}if ((a) && (b)) {}${after}`,
  });
});

it("タブを残して内側の空白だけを外し、無関係な空行を詰めない", () => {
  expect(
    join("\t⟦if (a) {\n\t  if (b) {\n \n\t    job();\n\t  }\n\t}⟧"),
  ).toEqual({
    kind: "ready",
    replacement: "\tif ((a) && (b)) {\n \n\t  job();\n\t}",
  });
});

it("本文が上限と同じ長さなら差分を作る", () => {
  const nested = "if (a) { if (b) {} }";
  const after = "\n//" + "x".repeat(131_072 - nested.length - 3);
  const result = join(`⟦${nested}⟧${after}`);
  expect(result).toEqual({
    kind: "ready",
    replacement: `if ((a) && (b)) {}${after}`,
  });
});
