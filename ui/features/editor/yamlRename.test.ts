import { expect, it } from "vitest";
import { planYamlRename } from "./yamlRename.ts";

it("エイリアスにカーソルを置くと、アンカーと参照の名前だけを編集する", () => {
  const text = "base: &old value\nref: *old\n";
  const cursor = text.indexOf("*old") + 2;

  expect(
    planYamlRename({
      text,
      start: cursor,
      end: cursor,
      name: "shared",
      maxEdits: 999,
    }),
  ).toEqual({
    kind: "plan",
    edits: [
      { start: 7, end: 10 },
      { start: 23, end: 26 },
    ],
    after: "base: &shared value\nref: *shared\n",
  });
});

it("選択したエイリアスが属する文書の直前の定義を返す", () => {
  const text = "--- &shared first\n--- &shared [*shared]\n";
  const start = text.indexOf("*shared");
  const definition = text.lastIndexOf("&shared");
  const expected = {
    kind: "target",
    name: "shared",
    document: 2,
    definition,
    count: 2,
  };
  for (const [from, to] of [
    [start, start + 7],
    [start + 1, start + 7],
    [start + 7, start + 7],
  ] as const) {
    expect(
      planYamlRename({ text, start: from, end: to, maxEdits: 999 }),
    ).toEqual(expected);
  }
  expect(
    planYamlRename({ text, start: start + 2, end: start + 7, maxEdits: 999 }),
  ).toEqual({ kind: "outside" });
});

it.each([
  ["変更した参照が別の定義を指す", "a: &old one\nb: &new two\nref: *old\n"],
  ["未編集の参照が別の定義を指す", "a: &new one\nb: &old two\nref: *new\n"],
  ["未解決の参照が改名した定義を指す", "a: &old one\nref: *new\n"],
])("%sときは変更を止める", (_condition, text) => {
  const start = text.indexOf("&old");
  expect(
    planYamlRename({ text, start, end: start, name: "new", maxEdits: 999 }),
  ).toEqual({ kind: "conflict" });
});

it("同名の再定義、別文書、未解決の参照がある本文で、選んだ定義だけを変更する", () => {
  const text =
    "---\r\n🚀: &old {self: *old}\r\nref: *old\r\n" +
    'other: &old [*old]\r\nquoted: "&old *old" # *old\r\n' +
    "---\r\nunresolved: *old\r\nnew: &日本🚀 [*日本🚀]\r\n";
  const start = text.indexOf("self: *old") + "self: *".length;
  const result = planYamlRename({
    text,
    start,
    end: start,
    name: "日本🚀",
    maxEdits: 999,
  });

  expect(result).toMatchObject({
    kind: "plan",
    after:
      "---\r\n🚀: &日本🚀 {self: *日本🚀}\r\nref: *日本🚀\r\n" +
      'other: &old [*old]\r\nquoted: "&old *old" # *old\r\n' +
      "---\r\nunresolved: *old\r\nnew: &日本🚀 [*日本🚀]\r\n",
  });
});

it("使用する定義が変わらないときは同じ文書の既存の名前を使える", () => {
  const text = "a: &new one\nra: *new\nb: &old two\nrb: *old\n";
  const start = text.indexOf("&old");
  expect(
    planYamlRename({ text, start, end: start, name: "new", maxEdits: 999 }),
  ).toMatchObject({
    kind: "plan",
    after: "a: &new one\nra: *new\nb: &new two\nrb: *new\n",
  });
});

it.each([
  "",
  "two names",
  "tab\tname",
  "new\n",
  "a,b",
  "a[",
  "a]",
  "a{",
  "a}",
  "a\0b",
  "a\u007fb",
  "a\uFEFFb",
  "a\uD800b",
  "a\uFFFFb",
])("YAML のアンカー名に使えない %j を拒否する", (name) => {
  const text = "base: &old value\nref: *old\n";
  const start = text.indexOf("&old");
  expect(
    planYamlRename({ text, start, end: start, name, maxEdits: 999 }),
  ).toEqual({ kind: "invalid" });
});

it("今と同じ名前なら編集計画を作らない", () => {
  const text = "base: &old value\nref: *old\n";
  const start = text.indexOf("&old");
  expect(
    planYamlRename({ text, start, end: start, name: "old", maxEdits: 999 }),
  ).toEqual({ kind: "unchanged" });
});

it("構文エラーがある文書の編集中の本文は変更しない", () => {
  const text = "base: &old [*old\n";
  const start = text.indexOf("&old");
  expect(
    planYamlRename({ text, start, end: start, name: "new", maxEdits: 999 }),
  ).toEqual({ kind: "syntax" });
});

it("置換後の名前で暗黙のマッピングキーが上限を超えるときは変更しない", () => {
  const text = "base: &old value\n*old : another\n";
  const start = text.indexOf("*old");
  expect(
    planYamlRename({
      text,
      start,
      end: start,
      name: "x".repeat(1024),
      maxEdits: 999,
    }),
  ).toEqual({ kind: "syntax" });
});

it("定義と参照の合計が編集上限を超えるときは部分的な計画を返さない", () => {
  const text = "--- &old [*old, *old]\n";
  const start = text.indexOf("&old");
  expect(planYamlRename({ text, start, end: start, maxEdits: 2 })).toEqual({
    kind: "limit",
  });
  expect(
    planYamlRename({ text, start, end: start, name: "new", maxEdits: 2 }),
  ).toEqual({ kind: "limit" });
  expect(
    planYamlRename({ text, start, end: start, name: "new", maxEdits: 3 }),
  ).toMatchObject({ kind: "plan", after: "--- &new [*new, *new]\n" });
});

it("元の本文や変更後の本文が UTF-16 の解析上限を超えるときは変更しない", () => {
  const prefix = "--- &old [*old]\n# ";
  const text = prefix + "a".repeat(512 * 1024 - prefix.length);
  const start = text.indexOf("&old");
  expect(
    planYamlRename({
      text: text + "a",
      start,
      end: start,
      name: "new",
      maxEdits: 999,
    }),
  ).toEqual({ kind: "limit" });
  expect(
    planYamlRename({ text, start, end: start, name: "larger", maxEdits: 999 }),
  ).toEqual({ kind: "limit" });
});
it("上限を超えた原稿からは、短い名前に変えられる場合も部分結果を返さない", () => {
  const text = "a: &old 1\n#" + "x".repeat(512 * 1024);
  expect(planYamlRename({ text, start: 4, end: 4, maxEdits: 999 })).toEqual({
    kind: "limit",
  });
});
it.each(["\u0085", "\u2028", "\u2029"])(
  "YAML 1.1 の改行文字 %j を名前に入れない",
  (separator) => {
    const text = "%YAML 1.1\n---\nbase: &old value\nref: *old\n";
    const start = text.indexOf("&old");
    expect(
      planYamlRename({
        text,
        start,
        end: start,
        name: "new" + separator + "name",
        maxEdits: 999,
      }),
    ).toEqual({ kind: "invalid" });
  },
);
it.each(["\u0085", "\u2028", "\u2029"])(
  "既存の YAML 1.1 改行 %j をアンカー名の一部として置き換えない",
  (lineBreak) => {
    const text = "%YAML 1.1\n---\na: &old" + lineBreak + "  42\nb: *old\n";
    const start = text.indexOf("&old");
    expect(
      planYamlRename({ text, start, end: start, name: "new", maxEdits: 999 }),
    ).toEqual({ kind: "lineBreak" });
  },
);
it.each(["# comment\u0085%YAML 1.1\n---\n", "%YAML 01.01\n---\n", ""])(
  "YAML の版が判別できなくても NEL を名前と一緒に削除しない %j",
  (prefix) => {
    const text = prefix + "a: &old\u0085  42\nb: *old\n";
    const start = text.indexOf("&old");
    expect(
      planYamlRename({ text, start, end: start, name: "new", maxEdits: 999 }),
    ).toEqual({ kind: "lineBreak" });
  },
);
