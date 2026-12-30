import { expect, it } from "vitest";
import { analyzeXmlAttributes } from "./xmlAttributes.ts";

it("カーソルの要素だけを開き、既存の引用符と UTF-16 の位置を保って値を変える", () => {
  const source =
    "\uFEFF<r>\r\n  🐿<item value = 'old'/><item value=\"old\"/>\r\n</r>";
  expect(analyzeXmlAttributes({ source, cursor: 15 })).toEqual({
    kind: "target",
    element: "item",
    attributes: [{ name: "value", value: "old" }],
    hasSiblings: true,
  });
  expect(
    analyzeXmlAttributes({
      source,
      cursor: 15,
      edit: {
        operation: "change",
        name: "value",
        value: "<'&\t\r\n",
        siblings: false,
      },
    }),
  ).toEqual({
    kind: "preview",
    edits: [{ from: 25, to: 28, text: "&lt;&apos;&amp;&#9;&#13;&#10;" }],
    replacement:
      "\uFEFF<r>\r\n  🐿<item value = '&lt;&apos;&amp;&#9;&#13;&#10;'/><item value=\"old\"/>\r\n</r>",
  });
});

it("兄弟の要素と属性を名前空間 URI で照合し、実体参照を展開した値が同じ場合だけ変える", () => {
  const source = `<root xmlns="urn:items" xmlns:a="urn:attr" xmlns:b="urn:attr" xmlns:n="urn:items">
  <item a:state="g&amp;o"/>
  <n:item b:state='g&#38;o'/>
  <item a:state="stop"/>
  <item state="g&amp;o"/>
  <item xmlns="" a:state="g&amp;o"/>
  <other a:state="g&amp;o"/>
  <group><item a:state="g&amp;o"/></group>
</root>`;
  const cursor = source.indexOf("<item");
  expect(
    analyzeXmlAttributes({
      source,
      cursor,
      edit: {
        operation: "change",
        name: "a:state",
        value: "next",
        siblings: true,
      },
    }),
  ).toMatchObject({
    kind: "preview",
    replacement: `<root xmlns="urn:items" xmlns:a="urn:attr" xmlns:b="urn:attr" xmlns:n="urn:items">
  <item a:state="next"/>
  <n:item b:state='next'/>
  <item a:state="stop"/>
  <item state="g&amp;o"/>
  <item xmlns="" a:state="g&amp;o"/>
  <other a:state="g&amp;o"/>
  <group><item a:state="g&amp;o"/></group>
</root>`,
  });
});

it("同名の兄弟で属性が欠ける箇所だけに追加し、別 URI に束縛された接頭辞を使わない", () => {
  const source = `<r xmlns="urn:items" xmlns:p="urn:attr">
  <item p:state="kept" />
  <item xmlns:p="urn:other" xmlns:a="urn:attr" />
  <item xmlns:p="urn:other"/>
  <item />
</r>`;
  expect(
    analyzeXmlAttributes({
      source,
      cursor: source.indexOf("<item"),
      edit: { operation: "add", name: "p:state", value: '"&', siblings: true },
    }),
  ).toMatchObject({
    kind: "preview",
    replacement: `<r xmlns="urn:items" xmlns:p="urn:attr">
  <item p:state="kept" />
  <item xmlns:p="urn:other" xmlns:a="urn:attr" a:state="&quot;&amp;" />
  <item xmlns:p="urn:other"/>
  <item p:state="&quot;&amp;" />
</r>`,
  });
});

it("既定名前空間の要素でも無修飾属性は名前空間なしで追加し、xml 接頭辞を認識する", () => {
  const source =
    '<section xmlns="urn:doc"><item p:key="old" xmlns:p="urn:keys"/></section>';
  const cursor = source.indexOf("<item") + 3;
  expect(
    analyzeXmlAttributes({
      source,
      cursor,
      edit: { operation: "add", name: "key", value: "new", siblings: false },
    }),
  ).toMatchObject({
    kind: "preview",
    replacement:
      '<section xmlns="urn:doc"><item p:key="old" xmlns:p="urn:keys" key="new"/></section>',
  });
  expect(
    analyzeXmlAttributes({
      source,
      cursor,
      edit: {
        operation: "add",
        name: "xml:lang",
        value: "ja",
        siblings: false,
      },
    }),
  ).toMatchObject({
    kind: "preview",
    replacement:
      '<section xmlns="urn:doc"><item p:key="old" xmlns:p="urn:keys" xml:lang="ja"/></section>',
  });
});

it("内容のカーソルから属性を削除し、コメント・CDATA・処理命令と別の値を保つ", () => {
  const source = `<?view data="<fake/>"?><r>
<item keep="1" value='old'>here<!-- <item value='old'/> --><![CDATA[<item value='old'/>]]></item>
<item value="old" keep='2'/>
<item value="new"/>
</r>`;
  expect(
    analyzeXmlAttributes({
      source,
      cursor: source.indexOf("here"),
      edit: { operation: "remove", name: "value", value: "", siblings: true },
    }),
  ).toMatchObject({
    kind: "preview",
    replacement: `<?view data="<fake/>"?><r>
<item keep="1">here<!-- <item value='old'/> --><![CDATA[<item value='old'/>]]></item>
<item keep='2'/>
<item value="new"/>
</r>`,
  });
  for (const cursor of [
    source.indexOf("fake"),
    source.indexOf("<!--") + 6,
    source.indexOf("<![CDATA[") + 10,
  ])
    expect(analyzeXmlAttributes({ source, cursor })).toEqual({
      kind: "cursor",
    });
});

it("DTD は実体を展開する前に拒否し、コメントに現れる同じ文字列は許す", () => {
  expect(
    analyzeXmlAttributes({
      source: '<!-- <!DOCTYPE r> --><r a="1"/>',
      cursor: 23,
    }),
  ).toMatchObject({ kind: "target" });
  expect(
    analyzeXmlAttributes({
      source:
        '<?xml version="1.0"?><!DOCTYPE r [<!ENTITY e "secret">]><r a="&e;"/>',
      cursor: 54,
    }),
  ).toEqual({ kind: "doctype" });
  expect(
    analyzeXmlAttributes({ source: '<r a="1"><x></r>', cursor: 4 }),
  ).toEqual({ kind: "syntax" });
});

it("名前空間宣言と未定義の接頭辞、XML で無効な出力を編集しない", () => {
  const source = '<r xmlns:p="urn:attr" empty=""/>';
  expect(analyzeXmlAttributes({ source, cursor: 1 })).toEqual({
    kind: "target",
    element: "r",
    attributes: [{ name: "empty", value: "" }],
    hasSiblings: false,
  });
  for (const name of ["xmlns", "xmlns:p", "unknown:new", "bad name", "a:b:c"]) {
    expect(
      analyzeXmlAttributes({
        source,
        cursor: 1,
        edit: { operation: "add", name, value: "", siblings: false },
      }),
    ).toEqual({ kind: "name" });
  }
  expect(
    analyzeXmlAttributes({
      source,
      cursor: 1,
      edit: {
        operation: "change",
        name: "empty",
        value: "\u0000",
        siblings: false,
      },
    }),
  ).toEqual({ kind: "output" });
  expect(
    analyzeXmlAttributes({
      source,
      cursor: 1,
      edit: { operation: "change", name: "empty", value: "", siblings: false },
    }),
  ).toEqual({ kind: "noChange" });
  expect(
    analyzeXmlAttributes({
      source,
      cursor: 1,
      edit: {
        operation: "remove",
        name: "xmlns:p",
        value: "",
        siblings: false,
      },
    }),
  ).toEqual({ kind: "name" });
  expect(
    analyzeXmlAttributes({
      source,
      cursor: 1,
      edit: {
        operation: "add",
        name: "empty",
        value: "changed",
        siblings: false,
      },
    }),
  ).toEqual({ kind: "noChange" });
});

it("一括変更の件数、入力する値と本文の長さを制限する", () => {
  expect(
    analyzeXmlAttributes({ source: " ".repeat(262_145), cursor: 0 }),
  ).toEqual({ kind: "sourceLimit" });
  const source = `<r>${'<item state="open"/>'.repeat(513)}</r>`;
  expect(
    analyzeXmlAttributes({
      source,
      cursor: 4,
      edit: {
        operation: "change",
        name: "state",
        value: "closed",
        siblings: true,
      },
    }),
  ).toEqual({ kind: "editLimit" });
  expect(
    analyzeXmlAttributes({
      source: "<r/>",
      cursor: 1,
      edit: {
        operation: "add",
        name: "state",
        value: "a".repeat(4_097),
        siblings: false,
      },
    }),
  ).toEqual({ kind: "valueLimit" });
  const long = `<r>${'<item a=""/>'.repeat(50)}</r>`;
  expect(
    analyzeXmlAttributes({
      source: long,
      cursor: 4,
      edit: {
        operation: "change",
        name: "a",
        value: "&".repeat(4_096),
        siblings: true,
      },
    }),
  ).toEqual({ kind: "sourceLimit" });
});

it("兄弟で接頭辞が上書きされても同じ URI を指す別の有効な宣言を祖先から選ぶ", () => {
  const source =
    '<r xmlns:p="urn:x" xmlns:q="urn:x"><item/><item xmlns:p="urn:y"/></r>';
  expect(
    analyzeXmlAttributes({
      source,
      cursor: source.indexOf("<item"),
      edit: { operation: "add", name: "p:k", value: "next", siblings: true },
    }),
  ).toMatchObject({
    kind: "preview",
    replacement:
      '<r xmlns:p="urn:x" xmlns:q="urn:x"><item p:k="next"/><item xmlns:p="urn:y" q:k="next"/></r>',
  });
});

it.each([
  "<r/><!----",
  "<r/></r>",
  "<r></r",
  "<r",
  "<r a='open'",
  "< r/>",
  "<r>content",
  " ",
  '<r a="1" a="2"/>',
  '<r a="&unknown;"/>',
])("無効な入力 %s では対象を作らない", (source) => {
  expect(analyzeXmlAttributes({ source, cursor: 1 })).toEqual({
    kind: "syntax",
  });
});

it("別 URI に上書きされた接頭辞を飛ばし、必要な宣言がない兄弟はそのままにする", () => {
  const source =
    '<r xmlns:q="urn:x"><item xmlns:p="urn:x"/><item xmlns:p="urn:y" xmlns:q="urn:y"/></r>';
  expect(
    analyzeXmlAttributes({
      source,
      cursor: source.indexOf("<item"),
      edit: { operation: "add", name: "p:k", value: "", siblings: true },
    }),
  ).toMatchObject({
    kind: "preview",
    replacement:
      '<r xmlns:q="urn:x"><item xmlns:p="urn:x" p:k=""/><item xmlns:p="urn:y" xmlns:q="urn:y"/></r>',
  });
});

it("XML 1.1 で正規化後の旧値が異なる兄弟の編集を止める", () => {
  const source =
    '<?xml version="1.1"?><r><item a="x&#133;y"/><item a="x\u0085y"/></r>';
  expect(
    analyzeXmlAttributes({
      source,
      cursor: source.indexOf("<item"),
      edit: { operation: "remove", name: "a", value: "", siblings: true },
    }),
  ).toEqual({ kind: "version" });
});

it("先頭以外の U+FEFF を属性値の一部として扱い、空白が複数ある属性を変える", () => {
  const source = '<r><item\n   a="data\uFEFF"/><item a="data"/></r>';
  expect(
    analyzeXmlAttributes({
      source,
      cursor: source.indexOf("<item"),
      edit: { operation: "change", name: "a", value: "", siblings: true },
    }),
  ).toMatchObject({
    kind: "preview",
    replacement: '<r><item\n   a=""/><item a="data"/></r>',
  });
});

it("コメントの開始では対象を選ばず、コメントの直後と閉じタグではその要素を選ぶ", () => {
  const source = "<root><item><!-- note --></item></root>";
  expect(
    analyzeXmlAttributes({ source, cursor: source.indexOf("<!--") }),
  ).toEqual({ kind: "cursor" });
  expect(
    analyzeXmlAttributes({ source, cursor: source.indexOf("</item") }),
  ).toMatchObject({ kind: "target", element: "item" });
  expect(
    analyzeXmlAttributes({ source, cursor: source.indexOf("</root") }),
  ).toMatchObject({ kind: "target", element: "root" });
  expect(analyzeXmlAttributes({ source, cursor: source.length })).toEqual({
    kind: "cursor",
  });
});

it("BOM と XML 空白がある 1.1 宣言を拒否し、CDATA に書いた宣言の例は許す", () => {
  expect(
    analyzeXmlAttributes({
      source: "\uFEFF<?xml  version \t= \t'1.1'?>\n<r/>",
      cursor: 30,
    }),
  ).toEqual({ kind: "version" });
  const source = '<r><note><![CDATA[<?xml version="1.1"?>]]></note><item/></r>';
  expect(
    analyzeXmlAttributes({ source, cursor: source.indexOf("<item") }),
  ).toMatchObject({ kind: "target", element: "item" });
});

it("元の入力と変更後の本文、変更対象数が上限に一致する場合も処理する", () => {
  const source = '<r a="x">' + "a".repeat(262_144 - 14) + "</r>";
  expect(source.length).toBe(262_143);
  expect(
    analyzeXmlAttributes({ source: source + "\n", cursor: 1 }),
  ).toMatchObject({ kind: "target", element: "r" });
  expect(
    analyzeXmlAttributes({
      source,
      cursor: 1,
      edit: { operation: "change", name: "a", value: "xy", siblings: false },
    }),
  ).toMatchObject({ kind: "preview", edits: [{ from: 6, to: 7, text: "xy" }] });
  const siblings = `<r>${'<item state="open"/>'.repeat(512)}</r>`;
  const result = analyzeXmlAttributes({
    source: siblings,
    cursor: 4,
    edit: { operation: "remove", name: "state", value: "", siblings: true },
  });
  expect(result.kind === "preview" && result.replacement).toBe(
    `<r>${"<item/>".repeat(512)}</r>`,
  );
});

it("一つ目の編集で一時的に上限を超えても、全変更後の本文が上限内ならプレビューする", () => {
  const opening = '<r><item a="&amp;"/><item a="&#000000000000000000038;"/>';
  const content = "x".repeat(262_140 - opening.length);
  const source = opening + content + "</r>";
  const expected =
    '<r><item a="&amp;&amp;"/><item a="&amp;&amp;"/>' + content + "</r>";
  const result = analyzeXmlAttributes({
    source,
    cursor: 4,
    edit: { operation: "change", name: "a", value: "&&", siblings: true },
  });
  expect(result).toMatchObject({ kind: "preview", replacement: expected });
});

it("先頭に BOM が2個ある不正な文書を XML 1.1 の検査から漏らさない", () => {
  const source =
    '\uFEFF\uFEFF<?xml version="1.1"?><r><item a="x&#133;y"/><item a="x\u0085y"/></r>';
  expect(
    analyzeXmlAttributes({
      source,
      cursor: source.indexOf("<item"),
      edit: { operation: "remove", name: "a", value: "", siblings: true },
    }),
  ).toEqual({ kind: "syntax" });
});
