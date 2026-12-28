import { expect, test } from "vitest";
import { staticFragmentExpression } from "./fragmentExpression.ts";

test("文字列と入れ子の引数を読み飛ばしテンプレートのパスと名前を保つ", () => {
  expect(
    staticFragmentExpression(
      " ~{ '12/3' :: siteNav(active=${orders[0]}, title='Shop\\'s ) menu', body=~{::body}) } ",
    ),
  ).toEqual({
    file: "12/3.html",
    name: "siteNav",
  });
});

test.each([
  "~{header :: siteNav + 'other'}",
  "~{header :: siteNav('閉じていない文字列)}",
  "~{header :: siteNav(${orders[0)})}",
  "~{true :: siteNav}",
  "~{FALSE :: siteNav}",
  "~{header :: FaLsE}",
])("文字列の境界や式の構造が確定しない参照のパスを返さない (%s)", (value) => {
  expect(staticFragmentExpression(value)).toBeUndefined();
});
