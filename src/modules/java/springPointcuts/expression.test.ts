import { expect, test } from "vitest";
import { pointcutReferenceAt } from "./expression.ts";

test("論理演算子や括弧を挟んだ複数の参照をカーソル位置で区別する", () => {
  const expression =
    "local()  && !(example.shared.Common . excluded ( ) || other())";
  expect(pointcutReferenceAt(expression, 1)).toEqual({ method: "local" });
  expect(pointcutReferenceAt(expression, 38)).toEqual({
    type: "example.shared.Common",
    method: "excluded",
  });
  expect(pointcutReferenceAt(expression, 54)).toEqual({ method: "other" });
});

test("組み込みのデザイネーターの引数と演算子の位置は参照に含めない", () => {
  const expression =
    "execution(* example.Order.local()) || @annotation(example.Audit) || local()";
  expect(pointcutReferenceAt(expression, 1)).toBeUndefined();
  expect(
    pointcutReferenceAt(expression, expression.indexOf("local")),
  ).toBeUndefined();
  expect(
    pointcutReferenceAt(expression, expression.indexOf("example.Audit")),
  ).toBeUndefined();
  expect(
    pointcutReferenceAt(expression, expression.indexOf("||")),
  ).toBeUndefined();
  expect(
    pointcutReferenceAt(expression, expression.lastIndexOf("local")),
  ).toEqual({ method: "local" });
  expect(pointcutReferenceAt("adviceexecution()", 4)).toBeUndefined();
});

test.each([
  ["call(x)", 2],
  ["!local(", 4],
  ["(local()", 4],
  ["local())", 4],
  ["local() ||", 4],
  ["local() | other()", 4],
  ["local() other()", 4],
  ["nested..Type.local()", 14],
  ["()", 0],
  ["", 0],
] as const)("式 %j の位置 %i を参照として扱わない", (expression, cursor) => {
  expect(pointcutReferenceAt(expression, cursor)).toBeUndefined();
});

test("空白や引用符付きの引数が隣にあっても名前の範囲を保つ", () => {
  const expression = ' \tbean("left)right") && (local (\n)) && scoped(other)';
  const start = expression.indexOf("local");
  expect(pointcutReferenceAt(expression, start)).toEqual({ method: "local" });
  expect(pointcutReferenceAt(expression, start + 5)).toBeUndefined();
  expect(
    pointcutReferenceAt(expression, expression.indexOf("scoped")),
  ).toBeUndefined();
  expect(
    pointcutReferenceAt('bean("unterminated) && local()', 24),
  ).toBeUndefined();
});

test("Java 識別子に使える日本語とドル記号を照合する", () => {
  expect(pointcutReferenceAt("$確認()", 1)).toEqual({ method: "$確認" });
});

test("Spring が変換する論理演算子でも元の式のカーソルを使う", () => {
  const expression = "local() and !other() or ( not example.Common.excluded())";
  expect(pointcutReferenceAt(expression, 2)).toEqual({ method: "local" });
  expect(pointcutReferenceAt(expression, 15)).toEqual({ method: "other" });
  expect(pointcutReferenceAt(expression, 47)).toEqual({
    type: "example.Common",
    method: "excluded",
  });
  expect(pointcutReferenceAt("local()\tand\tother()", 2)).toBeUndefined();
});
