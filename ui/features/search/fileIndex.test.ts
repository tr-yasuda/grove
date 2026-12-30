import { it, expect } from "vitest";
import { createFileIndex } from "./fileIndex.ts";
import { rank, rankGroups } from "./search.ts";

it("検索語を変更しても、ファイルを先に絞る場合とセッション・履歴をまとめて検索する場合で結果が一致する", () => {
  const paths = Array.from(
    { length: 1500 },
    (_, index) => `src/日本語/${index}/handler.ts`,
  );
  const files = paths.map((label) => ({ type: "File", label }));
  const matchFiles = createFileIndex(paths);
  const queries = [
    "",
    "  ",
    "日本",
    "ts",
    "H Ts",
    "han",
    "handler.ts",
    "h",
    "nonexistent",
    ...Array.from({ length: 30 }, (_, index) => String(index)),
    "h",
    "日本",
  ];
  for (const [turn, query] of queries.entries()) {
    const sessions = [{ type: "Session", label: paths[turn] }];
    const history = [{ type: "History", label: "handler.ts", seq: turn }];
    expect(
      rankGroups(
        [{ rows: sessions }, { rows: matchFiles(query) }, { rows: history }],
        query,
      ),
    ).toEqual(rank([...sessions, ...files, ...history], query));
  }
});
it("キャッシュを更新しても更新前後のパスが混ざらない", () => {
  const before = createFileIndex(["before.ts"]);
  expect(before("ts")).toEqual([{ type: "File", label: "before.ts" }]);
  const after = createFileIndex(["after.ts"]);
  expect(after("ts")).toEqual([{ type: "File", label: "after.ts" }]);
  expect(before("ts")).toEqual([{ type: "File", label: "before.ts" }]);
  expect(after("ts")).toEqual([{ type: "File", label: "after.ts" }]);
});

it("索引で末尾を照合しても飛び飛びの文字、繰り返し、Unicode、大小文字の違いを正しく扱う", () => {
  const paths = [
    "aa",
    "a-a",
    "a.aaa",
    "src/a b.ts",
    "ab",
    "a名bb",
    "a😀b",
    "README.md",
  ];
  const match = createFileIndex(paths);
  const expected = [
    ["aaa", ["a.aaa"]],
    ["a aa", ["a.aaa"]],
    ["a名b", ["a名bb"]],
    ["a😀", ["a😀b"]],
    ["😀b", ["a😀b"]],
    ["a.t", ["src/a b.ts"]],
    ["a.b", []],
    ["RdM", ["README.md"]],
    ["abc", []],
    ["aab", []],
    ["A BB", ["a名bb"]],
    ["aa", ["aa", "a-a", "a.aaa"]],
  ] as const;
  for (const [query, labels] of expected) {
    expect(
      match(query).map((row) => row.label),
      query,
    ).toEqual(labels);
  }
});

it("異なる記号のサロゲートをつなぎ合わせて別の絵文字に一致させない", () => {
  const matchFiles = createFileIndex(["😁🌀.ts", "🜀.ts"]);
  expect(matchFiles("🜀")).toEqual([{ type: "File", label: "🜀.ts" }]);
});

it("大文字小文字も一致するパス、表記違い、同名ファイルの順で並べ、部分一致は通常の順位を保つ", () => {
  const paths = [
    "aNotInvoice.ts",
    "dir/invoice.ts",
    "INVOICE.ts",
    "Invoice.ts",
    "invoice.ts",
    "sub/Invoice.ts",
    "invoice.ts/extra",
    "other.ts",
  ];
  const match = createFileIndex(paths);
  const ordinary = rank(
    paths.map((label) => ({ type: "File", label })),
    "Invoice.ts",
  );
  const preferred = [
    "Invoice.ts",
    "INVOICE.ts",
    "invoice.ts",
    "dir/invoice.ts",
    "sub/Invoice.ts",
  ];
  expect(match("Invoice.ts", true).map((row) => row.label)).toEqual([
    ...preferred,
    ...ordinary
      .map((row) => row.label)
      .filter((label) => !preferred.includes(label)),
  ]);
  expect(match("Invoice.ts")).toEqual(ordinary);
  expect(match("Invoice.ts", false)).toEqual(ordinary);
});

it("ファイル限定で同名候補が上限を超えても後から来た指定パスを落とさない", () => {
  const paths = Array.from(
    { length: 75 },
    (_, index) => "dir" + index + "/main.ts",
  );
  const match = createFileIndex([...paths, "main.ts"]);
  expect(match("main.ts", true).map((row) => row.label)).toEqual([
    "main.ts",
    ...paths.slice(0, 59),
  ]);
});

it("表記違いだけで候補が埋まっても、大文字小文字が一致するパスを先頭にする", () => {
  const variants = Array.from(
    { length: 64 },
    (_, index) =>
      Array.from("report", (letter, bit) =>
        index & (1 << bit) ? letter.toUpperCase() : letter,
      ).join("") + ".ts",
  );
  const match = createFileIndex(variants);
  expect(match("REPORT.ts", true).map((row) => row.label)).toEqual([
    "REPORT.ts",
    ...variants.slice(0, 59),
  ]);
});
