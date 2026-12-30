import { describe, expect, test } from "vitest";
import {
  delimitedTableLimits,
  parseDelimitedTable,
  replaceDelimitedCell,
} from "./delimitedTable.ts";

function parsed(source: string, format: "csv" | "tsv" = "csv") {
  const result = parseDelimitedTable(source, format);
  if (result.kind !== "table") throw Error(result.kind);
  return result;
}

describe("区切りテキストの表", () => {
  test("引用・二重引用符・セル内改行を文字列として読み、末尾の改行は行に数えない", () => {
    const source = '001,"x,""y""\r\n z"\r\n 02 ,""\r\n';
    const table = parsed(source);
    expect(table.rows.map((row) => row.map((cell) => cell.value))).toEqual([
      ["001", 'x,"y"\r\n z'],
      [" 02 ", ""],
    ]);
    expect(
      table.rows.flat().map((cell) => source.slice(cell.start, cell.end)),
    ).toEqual(["001", '"x,""y""\r\n z"', " 02 ", '""']);
  });

  test("元の引用を保って対象セルの範囲だけを書き換える", () => {
    const table = parsed('001,"old"\r\n002," kept "\r\n');
    expect(replaceDelimitedCell(table, 0, 1, '新,"\n値', "\r\n")).toMatchObject(
      {
        kind: "edit",
        start: 4,
        end: 9,
        text: '"新,""\r\n値"',
        table: { source: '001,"新,""\r\n値"\r\n002," kept "\r\n' },
      },
    );
    expect(replaceDelimitedCell(table, 0, 1, "new", "\r\n")).toMatchObject({
      kind: "edit",
      text: '"new"',
    });
  });

  test("CRLF の値をテキスト入力欄と同じ LF にして確定しても変更しない", () => {
    const table = parsed('"a\r\nb","quoted"\r\n');
    expect(replaceDelimitedCell(table, 0, 0, "a\nb", "\r\n")).toEqual({
      kind: "unchanged",
    });
  });

  test("TSV の引用符とカンマは値として扱い、タブと改行の追加を拒否する", () => {
    const table = parsed('001\t"a,b"\n 002 \t', "tsv");
    expect(table.rows.map((row) => row.map((cell) => cell.value))).toEqual([
      ["001", '"a,b"'],
      [" 002 ", ""],
    ]);
    for (const input of ["x\ty", "x\ny", "x\ry"])
      expect(replaceDelimitedCell(table, 0, 1, input, "\n")).toEqual({
        kind: "tsvSeparator",
      });
    expect(replaceDelimitedCell(table, 1, 1, "09", "\n")).toMatchObject({
      kind: "edit",
      start: 16,
      end: 16,
      text: "09",
      table: { source: '001\t"a,b"\n 002 \t09' },
    });
  });

  test("最後の一列の値を空にしても、CSV の行と末尾改行の有無を保つ", () => {
    expect(replaceDelimitedCell(parsed("009"), 0, 0, "", "\n")).toMatchObject({
      kind: "edit",
      text: '""',
      table: { source: '""' },
    });
    expect(
      replaceDelimitedCell(parsed("id\n009\n"), 1, 0, "", "\n"),
    ).toMatchObject({
      kind: "edit",
      text: '""',
      table: { source: 'id\n""\n' },
    });
    const table = parsed("id\n009");
    expect(replaceDelimitedCell(table, 1, 0, "", "\n")).toMatchObject({
      kind: "edit",
      text: '""',
      table: { source: 'id\n""' },
    });
    expect(
      replaceDelimitedCell(parsed("id\n009", "tsv"), 1, 0, "", "\n"),
    ).toEqual({ kind: "shape" });
    expect(
      replaceDelimitedCell(parsed("id\n009\n", "tsv"), 1, 0, "", "\n"),
    ).toEqual({ kind: "shape" });
    expect(
      replaceDelimitedCell(parsed("a\tb", "tsv"), 0, 1, "", "\n"),
    ).toMatchObject({
      kind: "edit",
      table: { source: "a\t" },
    });
  });

  test("先頭のセルの追加文字が BOM として扱われないようにする", () => {
    expect(
      replaceDelimitedCell(parsed("a"), 0, 0, "\uFEFFb", "\n"),
    ).toMatchObject({
      kind: "edit",
      text: '"\uFEFFb"',
    });
    expect(
      replaceDelimitedCell(parsed("a", "tsv"), 0, 0, "\uFEFFb", "\n"),
    ).toEqual({ kind: "tsvBom" });
    expect(
      replaceDelimitedCell(parsed("a\tb", "tsv"), 0, 1, "\uFEFFb", "\n"),
    ).toMatchObject({
      kind: "edit",
      text: "\uFEFFb",
    });
  });

  test.each(['a,"no end', 'a,b"c', '"a"x,b', "a,b\n1", "a,b\n1,2,3"])(
    "列数または引用が不正なら開かない %j",
    (source) =>
      expect(parseDelimitedTable(source, "csv")).toEqual({ kind: "invalid" }),
  );
});

test.each(["a\rb", "a\r\nb\nc", '"a\r\nb"\n"c"'])(
  "混在改行や単独の CR を含む本文を拒否する %j",
  (source) =>
    expect(parseDelimitedTable(source, "csv")).toEqual({ kind: "lineEndings" }),
);

test("容量、行、列、セルの各上限までは開けて超過を拒否する", () => {
  const { bytes, rows, columns, cells } = delimitedTableLimits;
  const column = Array(columns).fill("").join(",");
  const fullTable = Array(cells / columns).fill(column);
  const boundaries = [
    ["界".repeat(Math.floor(bytes / 3)) + "a".repeat(bytes % 3), "a"],
    [Array(rows).fill("a").join("\n"), "\na"],
    [column, ","],
    [fullTable.join("\n"), "\n" + column],
  ] as const;
  for (const [allowed, excess] of boundaries) {
    expect(parseDelimitedTable(allowed, "csv").kind).toBe("table");
    expect(parseDelimitedTable(allowed + excess, "csv")).toEqual({
      kind: "limit",
    });
  }
  const table = parsed("a");
  expect(
    replaceDelimitedCell(table, 0, 0, "a".repeat(bytes + 1), "\n"),
  ).toEqual({ kind: "limit" });
  expect(
    replaceDelimitedCell(
      table,
      0,
      0,
      "界".repeat(Math.floor(bytes / 3) + 1),
      "\n",
    ),
  ).toEqual({ kind: "limit" });
  expect(replaceDelimitedCell(table, 0, 0, "\0", "\n")).toEqual({
    kind: "invalidInput",
  });
  expect(replaceDelimitedCell(table, 4, 0, "outside", "\n")).toEqual({
    kind: "shape",
  });
});
