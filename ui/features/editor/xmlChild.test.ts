import { expect, it } from "vitest";
import { analyzeXmlEdit } from "./xmlEditPlan.ts";

it("カーソルのある空要素だけを展開し、属性と周囲の本文を保つ", () => {
  const source = "<r>🐿<item title='x/>y' /><item/></r>";
  const cursor = source.indexOf("<item") + 2;
  expect(
    analyzeXmlEdit({
      source,
      cursor,
      edit: {
        operation: "child",
        name: "price",
        value: "",
        siblings: false,
        skipExisting: true,
      },
    }),
  ).toMatchObject({
    kind: "preview",
    replacement: "<r>🐿<item title='x/>y' ><price/></item><item/></r>",
    edits: [
      {
        from: source.indexOf(" /><") + 1,
        to: source.indexOf(" /><") + 3,
        text: "><price/></item>",
      },
    ],
  });
});

it("同じ親の同名要素で追加する子の名前空間を保ち、別の接頭辞でも同じ直下の子は除外する", () => {
  const source = `<r xmlns="urn:items" xmlns:p="urn:a&amp;b" xmlns:q="urn:a&amp;b" xmlns:i="urn:items">
  <item/>
  <i:item><q:price/></i:item>
  <item xmlns:p="urn:wrong"><p:price/></item>
  <item><holder><p:price/></holder></item>
  <item xmlns=""/>
  <holder><item/></holder>
</r>`;
  const cursor = source.indexOf("<item") + 1;
  expect(
    analyzeXmlEdit({
      source,
      cursor,
      edit: {
        operation: "child",
        name: "p:price",
        value: "",
        siblings: true,
        skipExisting: true,
      },
    }),
  ).toMatchObject({
    kind: "preview",
    replacement: `<r xmlns="urn:items" xmlns:p="urn:a&amp;b" xmlns:q="urn:a&amp;b" xmlns:i="urn:items">
  <item><p:price/></item>
  <i:item><q:price/></i:item>
  <item xmlns:p="urn:wrong"><p:price/><p:price xmlns:p="urn:a&amp;b"/></item>
  <item><holder><p:price/></holder><p:price/></item>
  <item xmlns=""/>
  <holder><item/></holder>
</r>`,
    skippedExisting: 1,
  });
});

it("混在コンテンツ・CRLF・BOM を保ち、指定した文字列を XML のテキストとして追加する", () => {
  const source =
    "\uFEFF<?xml version='1.0'?>\r\n" +
    "<r xml:space='preserve'>\r\n  🐿<item>  hello<![CDATA[</item>]]>" +
    "<!-- </item> --><?view </item>?>  </item >\r\n</r>";
  const cursor = source.indexOf("hello");
  const result = analyzeXmlEdit({
    source,
    cursor,
    edit: {
      operation: "child",
      name: "価格",
      value: '&< ]]> "\t\r\n',
      siblings: false,
      skipExisting: true,
    },
  });
  const offset = source.lastIndexOf("</item >");
  const text = '<価格>&amp;&lt; ]]&gt; "\t&#13;&#10;</価格>';
  expect(result).toEqual({
    kind: "preview",
    replacement: source.slice(0, offset) + text + source.slice(offset),
    edits: [{ from: offset, to: offset, text }],
    skippedExisting: 0,
  });
});

it("無接頭辞の子の既定名前空間をそろえ、名前空間なしの場合は子の上で継承を解除する", () => {
  const source =
    '<r xmlns="urn:doc" xmlns:i="urn:item"><i:item xmlns=""/><i:item/></r>';
  const edit = {
    operation: "child",
    name: "price",
    value: "",
    siblings: true,
    skipExisting: true,
  } as const;
  expect(
    analyzeXmlEdit({ source, cursor: source.indexOf("<i:item"), edit }),
  ).toMatchObject({
    kind: "preview",
    replacement:
      '<r xmlns="urn:doc" xmlns:i="urn:item"><i:item xmlns=""><price/></i:item><i:item><price xmlns=""/></i:item></r>',
  });
  expect(
    analyzeXmlEdit({
      source,
      cursor: source.lastIndexOf("<i:item"),
      edit,
    }),
  ).toMatchObject({
    kind: "preview",
    replacement:
      '<r xmlns="urn:doc" xmlns:i="urn:item"><i:item xmlns=""><price xmlns="urn:doc"/></i:item><i:item><price/></i:item></r>',
  });
});

it("既存の子だけの場合は追加を止め、除外を外したときは既存の子を残して追加する", () => {
  const source = "<r><item><price>10</price></item></r>";
  const cursor = source.indexOf("<item");
  const edit = {
    operation: "child",
    name: "price",
    value: "20",
    siblings: false,
    skipExisting: true,
  } as const;
  expect(analyzeXmlEdit({ source, cursor, edit })).toEqual({
    kind: "childExists",
  });
  expect(
    analyzeXmlEdit({
      source,
      cursor,
      edit: { ...edit, skipExisting: false },
    }),
  ).toMatchObject({
    kind: "preview",
    replacement: "<r><item><price>10</price><price>20</price></item></r>",
    skippedExisting: 0,
  });
});

it("XML 要素名として使えない入力と未定義の接頭辞を拒否し、予約済みの xml 接頭辞を解決する", () => {
  const source = "<r/>";
  const edit = {
    operation: "child",
    name: "",
    value: "",
    siblings: false,
    skipExisting: true,
  } as const;
  for (const name of [
    "bad name",
    "a:b:c",
    "xmlns:x",
    "unknown:price",
    "x/><y",
  ]) {
    expect(
      analyzeXmlEdit({ source, cursor: 1, edit: { ...edit, name } }),
    ).toEqual({ kind: "childName" });
  }
  for (const name of ["xml:lang", "xmlns"]) {
    expect(
      analyzeXmlEdit({ source, cursor: 1, edit: { ...edit, name } }),
    ).toMatchObject({ kind: "preview", replacement: `<r><${name}/></r>` });
  }
  expect(
    analyzeXmlEdit({
      source,
      cursor: 1,
      edit: { ...edit, name: "price", value: "\u0000" },
    }),
  ).toEqual({ kind: "output" });
});

it("同じ名前空間に別名の子があっても目的の子は追加する", () => {
  const source = '<item xmlns="urn:shop"><stock/></item>';
  expect(
    analyzeXmlEdit({
      source,
      cursor: 1,
      edit: {
        operation: "child",
        name: "price",
        value: "0",
        siblings: false,
        skipExisting: true,
      },
    }),
  ).toMatchObject({
    kind: "preview",
    skippedExisting: 0,
    replacement: '<item xmlns="urn:shop"><stock/><price>0</price></item>',
  });
});
