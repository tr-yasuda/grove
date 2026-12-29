import { expect, test } from "vitest";
import { angularJsControllerAt } from "./angularJsControllerAttribute.ts";

test.each([
  [
    '<script type="text/ng-template" id="orders.html"><tr ng-controller="OrderController as vm"><td>注文</td></tr></script>',
    "OrderController",
    "OrderController",
  ],
  [
    '<tr ng-controller="OrderController"><td>注文</td></tr>',
    "OrderController",
    "OrderController",
  ],
  [
    '<td ng-controller="OrderController">注文</td>',
    "OrderController",
    "OrderController",
  ],
  [
    '<html ng-controller="OrderController"><head></head><body></body></html>',
    "OrderController",
    "OrderController",
  ],
  [
    '<!doctype html><body ng-controller="OrderController">注文</body>',
    "OrderController",
    "OrderController",
  ],
  [
    '<div ng-controller="OrderController as order"></div>',
    "OrderController",
    "OrderController",
  ],
  [
    "<div NG-CONTROLLER=OrderController></div>",
    "OrderController",
    "OrderController",
  ],
  [
    "<div data-ng-controller='  OrderController  '></div>",
    "OrderController",
    "OrderController",
  ],
  [
    '<div x-ng:controller="OrderController"></div>',
    "OrderController",
    "OrderController",
  ],
  [
    '<template><div ng_controller="OrderController"></div></template>',
    "OrderController",
    "OrderController",
  ],
  [
    '<div ng-controller="&#32;Ord&#101;rController&#32;as&#32;order"></div>',
    "&#101;",
    "OrderController",
  ],
  [
    '<div ng-controller="\r\n &#128512;Controller as vm"></div>',
    "&#128512;",
    "😀Controller",
  ],
  ['<div ng-controller="Order&der"></div>', "&der", "Order&der"],
  [
    '<svg xmlns="http://www.w3.org/2000/svg" ng-controller="OrderController"/>',
    "OrderController",
    "OrderController",
  ],
])(
  "HTML の属性値を解釈してカーソル位置のコントローラー名を返す %s",
  (source, marker, name) => {
    expect(angularJsControllerAt(source, source.indexOf(marker) + 1)).toBe(
      name,
    );
  },
);

test.each([
  [
    '<script type="text/javascript"><tr ng-controller="OrderController"></tr></script>',
    "OrderController",
  ],
  [
    '<script type="text/ng-template" id="orders.html"><!-- <tr ng-controller="OrderController"></tr> --></script>',
    "OrderController",
  ],
  ['<!-- <div ng-controller="OrderController"></div> -->', "OrderController"],
  [
    "<script>const x = '<div ng-controller=\"OrderController\">';</script>",
    "OrderController",
  ],
  ["<div title='ng-controller=\"OrderController\"'></div>", "OrderController"],
  ['<div ng-controller="Good as Alias"></div>', "Alias"],
  ['<div ng-controller="Good as Alias"></div>', "ng-controller"],
  ['<div ng-controller="{{dynamic}}"></div>', "dynamic"],
  ['<div ng-controller="Good as {{alias}}"></div>', "Good"],
  ['<div ng-attr-ng-controller="Good"></div>', "Good"],
  ['<div ng-controller="Bad input"></div>', "Bad"],
  ['<div ng-controller="Good" data-ng-controller="Conflict"></div>', "Good"],
  ['<div ng-controller="Good></div>', "Good"],
  ["<div ng-controller></div>", "ng-controller"],
])("動的な値と登録名を指していない箇所を検索しない %s", (source, marker) => {
  expect(
    angularJsControllerAt(source, source.indexOf(marker) + 1),
  ).toBeUndefined();
});

test("空白を挟むと名前の前後では名前の端のカーソルだけを受け付ける", () => {
  const source = '<p ng-controller="  Good  as x">';
  const start = source.indexOf("Good");
  expect(angularJsControllerAt(source, start - 1)).toBeUndefined();
  expect(angularJsControllerAt(source, start)).toBe("Good");
  expect(angularJsControllerAt(source, start + 4)).toBe("Good");
  expect(angularJsControllerAt(source, start + 5)).toBeUndefined();
});

test("HTML の重複属性は最初の値の範囲だけを採用する", () => {
  const source =
    '<p class="a" class="b" ng-controller="First" ng-controller="Second">';
  expect(angularJsControllerAt(source, source.indexOf("First") + 1)).toBe(
    "First",
  );
  expect(
    angularJsControllerAt(source, source.indexOf("Second") + 1),
  ).toBeUndefined();
});
