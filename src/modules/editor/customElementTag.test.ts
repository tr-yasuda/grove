import { expect, test } from "vitest";
import { customElementTagAt } from "./customElementTag.ts";

test("HTML の開始タグと終了タグでは名前の位置だけに反応する", () => {
  const source = `<ORDER-CARD title="x-card">領収書</ORDER-CARD>`;
  expect(customElementTagAt(source, 1)).toBe("order-card");
  expect(customElementTagAt(source, source.lastIndexOf("ORDER-CARD") + 5)).toBe(
    "order-card",
  );
  expect(customElementTagAt(source, 0)).toBeUndefined();
  expect(customElementTagAt(source, source.indexOf("title"))).toBeUndefined();
  expect(customElementTagAt(source, source.indexOf("領収書"))).toBeUndefined();
  expect(customElementTagAt(source, source.indexOf("</") + 1)).toBeUndefined();
});

test("テンプレートや HTML 統合点にある独自タグを選べる", () => {
  const source = `<template><x-写真></x-写真></template><svg><foreignObject><x-card></x-card></foreignObject></svg>`;
  expect(customElementTagAt(source, source.indexOf("x-写真"))).toBe("x-写真");
  expect(customElementTagAt(source, source.lastIndexOf("x-card"))).toBe(
    "x-card",
  );
});

test.each([
  "<!-- <x-card> -->",
  "<textarea><x-card></textarea>",
  '<script>const html = "<x-card>"</script>',
  '<div title="<x-card>"></div>',
  "<svg><x-card></x-card></svg>",
  "<x-card",
  "<annotation-xml></annotation-xml>",
  '<div is="x-card"></div>',
])("%s にある文字列は独自タグの参照として扱わない", (source) => {
  const marker = source.includes("x-card") ? "x-card" : "annotation-xml";
  expect(
    customElementTagAt(source, source.indexOf(marker) + 2),
  ).toBeUndefined();
});
