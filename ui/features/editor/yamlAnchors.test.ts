import { expect, it } from "vitest";
import { readYamlAnchors } from "./yamlAnchors.ts";

it("アンカーとそれを参照するエイリアスの範囲を返す", () => {
  const source = "base: &defaults {port: 80}\nref: *defaults\n";

  expect(readYamlAnchors(source)).toEqual({
    kind: "ready",
    anchors: [
      {
        name: "defaults",
        start: 6,
        end: 15,
        document: 1,
        references: [{ name: "defaults", start: 32, end: 41, document: 1 }],
      },
    ],
    unresolved: [],
    invalidDocuments: [],
  });
});

it("同じ名前のアンカーを直前の定義と文書の範囲で区別する", () => {
  const source = [
    "--- &root",
    "? [&name old, *name]",
    ": &name { self: *name }",
    "merge: { <<: *name }",
    "outer: *root",
    "unused: &name",
    "---",
    "other: *name",
    "forward: *later",
    "eventually: &later value",
    "after: *later",
  ].join("\n");

  const result = readYamlAnchors(source);
  expect(result.kind).toBe("ready");
  if (result.kind !== "ready") return;
  expect(
    result.anchors.map((anchor) => [
      source.slice(anchor.start, anchor.end),
      anchor.document,
      anchor.references.map((reference) => reference.start),
    ]),
  ).toEqual([
    ["&root", 1, [source.indexOf("*root")]],
    ["&name", 1, [source.indexOf("*name")]],
    [
      "&name",
      1,
      [
        source.indexOf("*name }"),
        source.indexOf("*name }", source.indexOf("merge:")),
      ],
    ],
    ["&name", 1, []],
    ["&later", 2, [source.lastIndexOf("*later")]],
  ]);
  expect(
    result.unresolved.map((occurrence) => [
      source.slice(occurrence.start, occurrence.end),
      occurrence.document,
    ]),
  ).toEqual([
    ["*name", 2],
    ["*later", 2],
  ]);
});

it("CRLF と絵文字を含んでも日本語名の範囲を UTF-16 で返す", () => {
  const source =
    "\uFEFF--- &空\r\n🚀: !Custom &日本語 [*空]\r\nref: *日本語\r\n";

  expect(readYamlAnchors(source)).toEqual({
    kind: "ready",
    anchors: [
      {
        name: "空",
        start: 5,
        end: 7,
        document: 1,
        references: [{ name: "空", start: 27, end: 29, document: 1 }],
      },
      {
        name: "日本語",
        start: 21,
        end: 25,
        document: 1,
        references: [{ name: "日本語", start: 37, end: 41, document: 1 }],
      },
    ],
    unresolved: [],
    invalidDocuments: [],
  });
});

it("引用符、コメント、ブロックスカラー内に書かれた記号を数えない", () => {
  const source =
    'unused: &base {}\nquoted: "*base &fake" # *base\nplain: text *base\nblock: |\n  *base &fake\n';

  expect(readYamlAnchors(source)).toEqual({
    kind: "ready",
    anchors: [{ name: "base", start: 8, end: 13, document: 1, references: [] }],
    unresolved: [],
    invalidDocuments: [],
  });
});

it("構文エラーがある文書を除き後続の正常な文書を索引に残す", () => {
  const source = [
    "---",
    "broken: &one [*one",
    "---",
    "valid: &two x",
    "ref: *two",
    "dangling: *one",
  ].join("\n");

  const result = readYamlAnchors(source);
  expect(result.kind).toBe("ready");
  if (result.kind !== "ready") return;
  expect(result.invalidDocuments).toEqual([1]);
  expect(result.anchors).toHaveLength(1);
  expect(result.anchors[0]).toMatchObject({
    name: "two",
    document: 2,
    references: [{ name: "two", document: 2 }],
  });
  expect(result.unresolved).toMatchObject([{ name: "one", document: 2 }]);
});

it("ファイル全体のアンカーとエイリアスが1万件を超えると部分結果を返さない", () => {
  const atLimit = "--- &base\n" + "- *base\n".repeat(9_999);

  const result = readYamlAnchors(atLimit);
  expect(result.kind).toBe("ready");
  if (result.kind !== "ready") return;
  expect(result.anchors).toHaveLength(1);
  expect(result.anchors[0]?.references).toHaveLength(9_999);
  expect(readYamlAnchors(atLimit + "--- &second value\n").kind).toBe("limit");
});

it("編集中にキーが重複しても記号の位置が確定した参照先を調べられる", () => {
  const result = readYamlAnchors("item: &shared red\nitem: *shared\n");
  expect(result).toMatchObject({
    kind: "ready",
    invalidDocuments: [],
    anchors: [
      { name: "shared", start: 6, references: [{ name: "shared", start: 24 }] },
    ],
  });
});
