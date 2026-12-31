import { expect, it } from "vitest";
import { markdownListPlan } from "./markdownListPlan.ts";

it("カーソルを置いた項目から番号付きリストを見つけ、開始番号から順に振り直す", () => {
  expect(
    markdownListPlan("導入\n\n4. 一つ目\n9. 二つ目\n\n後文", 4, "sequential"),
  ).toEqual({
    start: 4,
    items: [
      { line: 3, before: "4. 一つ目", after: "4. 一つ目" },
      { line: 4, before: "9. 二つ目", after: "5. 二つ目" },
    ],
  });
});

it("開始番号をゼロに指定し、同じ番号に揃えて区切りや行末の空白を保つ", () => {
  expect(
    markdownListPlan(
      "外側  \r\n\r\n 2) 一つ目\r\n \r\n 7)  二つ目  \r\n2. 別のリスト",
      5,
      "repeat",
      0,
    ),
  ).toEqual({
    start: 0,
    items: [
      { line: 3, before: " 2) 一つ目", after: " 0) 一つ目" },
      { line: 5, before: " 7)  二つ目  ", after: " 0)  二つ目  " },
    ],
  });
});

it.each([
  [
    "9. 一つ目\n1. 二つ目\n   - 子項目\n    子項目の続き\n\n後文",
    9,
    ["10. 二つ目", "    - 子項目", "     子項目の続き"],
  ],
  [
    "1. 一つ目\n99. 二つ目\n    - 子項目\n     子項目の続き\n\n後文",
    1,
    ["2. 二つ目", "   - 子項目", "    子項目の続き"],
  ],
] as const)(
  "番号の桁数が変わっても項目の続きが同じ位置に属する（%#）",
  (source, start, changedLines) => {
    expect(markdownListPlan(source, 2, "sequential", start)).toEqual({
      start,
      items: [
        {
          line: 1,
          before: source.split("\n")[0],
          after: source.split("\n")[0],
        },
        ...changedLines.map((after, index) => ({
          line: index + 2,
          before: source.split("\n")[index + 1],
          after,
        })),
      ],
    });
  },
);

it("連番に直すとリストが直前の段落に取り込まれる場合は拒否する", () => {
  expect(() =>
    markdownListPlan("本文です\n1. 一つ目\n2. 二つ目", 2, "sequential", 5),
  ).toThrow("structure");
});

it.each([
  ["```md\n1. 例\n```\n\n1. 本物", 2],
  ["    1. コード", 1],
  ["> 1. 引用", 1],
  ["1. 親\n   1. 子\n2. 次", 2],
  ["- 親\n  1. 子", 2],
  ["---\ntitle: 例\n\n1. YAML\n...\n\n1. 本文", 4],
  ["+++\ntitle = 例\n\n1. TOML\n+++\n\n1. 本文", 4],
  ["1. 項目\n   続き\n2. 次", 2],
  ["1. 項目\n\n2. 次", 2],
  ["1. 項目", 0],
  ["1. 項目", 2],
] as const)(
  "文書直下の番号付きリストの項目行以外を拒否する（%#）",
  (source, line) => {
    expect(() => markdownListPlan(source, line, "sequential")).toThrow(
      "position",
    );
  },
);

it.each([-1, 1.5, Number.NaN, 1_000_000_000])(
  "開始番号が有効範囲から外れるときは拒否する（%s）",
  (start) => {
    expect(() => markdownListPlan("1. 一つ目", 1, "repeat", start)).toThrow(
      "range",
    );
  },
);

it("開始番号が有効でも連番が9桁を超えるときは全体を拒否する", () => {
  const source = "999999999. 一つ目\n2. 二つ目";
  expect(() => markdownListPlan(source, 1, "sequential")).toThrow("range");
  expect(markdownListPlan(source, 1, "repeat").items[1]).toEqual({
    line: 2,
    before: "2. 二つ目",
    after: "999999999. 二つ目",
  });
});

it("数式ブロックの中にある番号付きの行を除外する", () => {
  const source = "$$\n1. 数式\n$$\n\n1. 項目";
  expect(() => markdownListPlan(source, 2, "repeat", 3)).toThrow("position");
  expect(markdownListPlan(source, 5, "repeat", 3).items).toEqual([
    { line: 5, before: "1. 項目", after: "3. 項目" },
  ]);
});

it("メタデータの直後のリストを本文の行番号で変更する", () => {
  expect(
    markdownListPlan(
      "+++\ntitle = 'メモ'\n+++\n\n1. 項目\n2. 次",
      6,
      "repeat",
      4,
    ).items,
  ).toEqual([
    { line: 5, before: "1. 項目", after: "4. 項目" },
    { line: 6, before: "2. 次", after: "4. 次" },
  ]);
});

it("空行と字下げのない続きは残し、項目内のコードブロックを同じ深さに保つ", () => {
  const source = [
    "9. 一つ目",
    "1. 二つ目",
    "段落の続き",
    "   ",
    "   ~~~sh",
    "     echo test",
    "   ~~~",
    "",
    "後文",
  ].join("\n");
  expect(markdownListPlan(source, 2, "sequential").items).toEqual([
    { line: 1, before: "9. 一つ目", after: "9. 一つ目" },
    { line: 2, before: "1. 二つ目", after: "10. 二つ目" },
    { line: 5, before: "   ~~~sh", after: "    ~~~sh" },
    { line: 6, before: "     echo test", after: "      echo test" },
    { line: 7, before: "   ~~~", after: "    ~~~" },
  ]);
});

it("番号の桁数を縮めても段落の続きに含まれる空白を維持する", () => {
  const source = "9. 一つ目\n10. 二つ目\n   段落の続き\n3. 三つ目";
  expect(markdownListPlan(source, 2, "sequential", 1).items).toContainEqual({
    line: 3,
    before: "   段落の続き",
    after: "      段落の続き",
  });
});

it("別の段落にある表でも短い行の展開が1万セルを超えたら解析を中止する", () => {
  const table = [
    "a|".repeat(101),
    "-|".repeat(101),
    ...Array<string>(100).fill("b|"),
  ].join("\n");
  expect(() =>
    markdownListPlan("1. A\n1. B\n\n" + table, 1, "sequential"),
  ).toThrow("10,000");
});

it("TOML メタデータ直後のリストがプレビューで段落に変わるときは拒否する", () => {
  const source = "+++\ntitle = 'メモ'\n+++\n1. 項目\n2. 次";
  expect(() => markdownListPlan(source, 5, "repeat", 4)).toThrow("structure");
});

it("最終改行のあるリストでも全項目を対象にする", () => {
  const source = "9. 準備\n9. 実行\n   - 入力\n9. 確認\n";
  expect(markdownListPlan(source, 2, "sequential").items).toEqual([
    { line: 1, before: "9. 準備", after: "9. 準備" },
    { line: 2, before: "9. 実行", after: "10. 実行" },
    { line: 3, before: "   - 入力", after: "    - 入力" },
    { line: 4, before: "9. 確認", after: "11. 確認" },
  ]);
});
it("タブで4列字下げした子項目は親の番号が1桁増えると5列になる", () => {
  const source = "9. A\n9. B\n\t- C\n9. D";
  expect(markdownListPlan(source, 1, "sequential").items).toContainEqual({
    line: 3,
    before: "\t- C",
    after: "     - C",
  });
});
it.each([
  ["   \t", "     "],
  ["\t\t", "         "],
])("本文開始列の後ろのタブも桁変更前の幅で扱う（%#）", (before, after) => {
  const source = `9. A\n9. B\n${before}- C\n9. D`;
  expect(markdownListPlan(source, 1, "sequential").items).toContainEqual({
    line: 3,
    before: before + "- C",
    after: after + "- C",
  });
});
it("コード例の空白だけの行も本文と同じ幅だけ字下げを増やす", () => {
  const source = "9. A\n9. B\n\n   ~~~\n   x\n     \n   y\n   ~~~\n9. D";
  expect(markdownListPlan(source, 1, "sequential").items).toContainEqual({
    line: 6,
    before: "     ",
    after: "      ",
  });
});
it("振り直した後の解析にも同じ表の上限を適用する", () => {
  const table = [
    "a|".repeat(40),
    "-|".repeat(40),
    ...Array<string>(174).fill("b|"),
  ].join("\n");
  const source = ["1. A\n2. B", table, table, table].join("\n\n");
  expect(markdownListPlan(source, 1, "sequential", 2).items[1].after).toBe(
    "3. B",
  );
});
it("短くなる番号の下でコード例の空白行が新しい字下げを超えない", () => {
  const source =
    "1. A\n999. B\n\n     ~~~\n     x\n    \n     y\n     ~~~\n1. D";
  expect(markdownListPlan(source, 1, "sequential").items).toContainEqual({
    line: 6,
    before: "    ",
    after: "   ",
  });
});
it("番号直後のタブが新しい桁をまたいでも子項目の位置を維持する", () => {
  const source = "9. A\n9.\t\tB\n         - C\n9. D";
  expect(markdownListPlan(source, 1, "sequential").items).toContainEqual({
    line: 2,
    before: "9.\t\tB",
    after: "10.      B",
  });
});
it("タブに続く段落の文字が子リストとして解釈される場合は反映しない", () => {
  expect(() =>
    markdownListPlan("7. A\n100. B\n\t- C\n1. D", 1, "sequential"),
  ).toThrow("structure");
});
