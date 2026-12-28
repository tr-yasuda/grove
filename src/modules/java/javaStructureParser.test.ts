import { expect, it } from "vitest";
import { readJavaStructure } from "./javaStructureParser.ts";

it("Java の構造応答は宣言範囲と階層を保持し、空と構文エラーを区別する", () => {
  expect(
    readJavaStructure(
      "declarations\r\n0\t5\t0\t20\t型\r\n1\t6\t2\t9\t方法\r\n0\t5\t20\t25\t別の型\r\n",
      25,
    ),
  ).toEqual({
    kind: "declarations",
    declarations: [
      {
        name: "型",
        kind: 5,
        start: 0,
        end: 20,
        children: [{ name: "方法", kind: 6, start: 2, end: 9, children: [] }],
      },
      { name: "別の型", kind: 5, start: 20, end: 25, children: [] },
    ],
  });
  expect(readJavaStructure("declarations\n", 0)).toEqual({
    kind: "declarations",
    declarations: [],
  });
  expect(readJavaStructure("syntax\n", 20)).toEqual({ kind: "syntax" });
});

it("位置なし・本文外・階層が壊れた構造応答を拒否する", () => {
  const classRow = "0\t5\t1\t8\tParent\n";
  for (const invalid of [
    "unknown\n",
    "syntax\nunexpected\n",
    "declarations\n0\t6\t-1\t2\tnoStart\n",
    "declarations\n0\t6\t1\t-1\tnoEnd\n",
    "declarations\n0\t6\t2\t2\tempty\n",
    "declarations\n0\t6\t0\t11\toutOfText\n",
    "declarations\n0\t4\t1\t2\tunknownKind\n",
    "declarations\n0\t5\t0\t1\t\n",
    "declarations\n1\t6\t1\t2\tmissingParent\n",
    "declarations\n" + classRow + "1\t6\t0\t2\tbeforeParent\n",
    "declarations\n" + classRow + "1\t6\t6\t9\tafterParent\n",
    "declarations\n0\t6\t1\t8\tmethod\n1\t6\t2\t3\tnested\n",
  ]) {
    expect(() => readJavaStructure(invalid, 10), invalid).toThrow(
      "Java の構造を読み取れませんでした。",
    );
  }
});

it("同じ位置に移動する複数のフィールド名は、宣言の行を共有する", () => {
  expect(
    readJavaStructure(
      "declarations\n0\t5\t0\t32\tInvoice\n1\t8\t2\t20\ta\n1\t8\t2\t23\tb\n1\t8\t2\t27\tc\n1\t8\t28\t31\td\n",
      32,
    ),
  ).toEqual({
    kind: "declarations",
    declarations: [
      {
        name: "Invoice",
        kind: 5,
        start: 0,
        end: 32,
        children: [
          { name: "a, b, c", kind: 8, start: 2, end: 27, children: [] },
          { name: "d", kind: 8, start: 28, end: 31, children: [] },
        ],
      },
    ],
  });
});
