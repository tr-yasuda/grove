import { expect, it, vi } from "vitest";
import { analyzeXmlEdit } from "./xmlEditPlan.ts";
import type { XmlEditRequest } from "./xmlEditRequest.ts";

it("編集ワーカーがカーソルを置いた要素だけを親要素で囲む", async () => {
  const worker = {
    onmessage: undefined as
      | ((event: MessageEvent<XmlEditRequest>) => void)
      | undefined,
    postMessage: vi.fn(),
  };
  vi.stubGlobal("self", worker);
  try {
    await import("./xmlEdit.worker.ts");
    worker.onmessage?.(
      new MessageEvent("message", {
        data: {
          source: "<r><item/><item/></r>",
          cursor: 4,
          edit: {
            operation: "wrap",
            name: "group",
            siblings: false,
            contents: false,
          },
        },
      }),
    );
    expect(worker.postMessage).toHaveBeenCalledExactlyOnceWith({
      kind: "preview",
      replacement: "<r><group><item/></group><item/></r>",
      edits: [
        { from: 3, to: 3, text: "<group>" },
        { from: 10, to: 10, text: "</group>" },
      ],
      wrappedCount: 1,
    });
  } finally {
    vi.unstubAllGlobals();
  }
});

it("属性の引用符、混在するテキスト、CDATA、コメント、処理命令、改行をそのまま保つ", () => {
  const source =
    "\uFEFF<?xml version='1.0'?>\r\n" +
    "<r xml:space='preserve'><item title='a>b'> 🐿&#x20;<![CDATA[</item>]]>" +
    "\r\n<!-- </item> --><?view </item>?><child/>  </item ></r>";
  expect(
    analyzeXmlEdit({
      source,
      cursor: source.indexOf("<item") + 1,
      edit: {
        operation: "wrap",
        name: "内容",
        siblings: false,
        contents: true,
      },
    }),
  ).toMatchObject({
    kind: "preview",
    replacement:
      "\uFEFF<?xml version='1.0'?>\r\n" +
      "<r xml:space='preserve'><item title='a>b'><内容> 🐿&#x20;<![CDATA[</item>]]>" +
      "\r\n<!-- </item> --><?view </item>?><child/>  </内容></item ></r>",
    wrappedCount: 1,
  });
});

it("名前の接頭辞を挿入先で解決し、未束縛の接頭辞と名前以外の入力を拒否する", () => {
  const source = '<r xmlns:p="urn:p"><item xmlns:q="urn:q"/></r>';
  const cursor = source.indexOf("<item");
  for (const name of ["q:group", "xmlns:group", "p:a:b", "group a='b'"]) {
    expect(
      analyzeXmlEdit({
        source,
        cursor,
        edit: { operation: "wrap", name, siblings: false, contents: false },
      }),
    ).toEqual({ kind: "wrapName" });
  }
  for (const name of ["p:group", "xml:group", "xmlns"]) {
    expect(
      analyzeXmlEdit({
        source,
        cursor,
        edit: { operation: "wrap", name, siblings: false, contents: false },
      }),
    ).toMatchObject({
      kind: "preview",
      replacement: `<r xmlns:p="urn:p"><${name}><item xmlns:q="urn:q"/></${name}></r>`,
    });
  }
});

it("内容を囲む兄弟で接頭辞または既定名前空間の束縛が異なれば一括変更を止める", () => {
  const source =
    '<r xmlns:p="urn:item" xmlns:q="urn:outer" xmlns="urn:default">' +
    '<p:item><q:value type="q:Value"/><plain/></p:item>' +
    '<p:item xmlns:q="urn:inner" xmlns=""><q:value type="q:Value"/><plain/></p:item>' +
    "</r>";
  const cursor = source.indexOf("<p:item");
  for (const name of ["q:group", "group"]) {
    expect(
      analyzeXmlEdit({
        source,
        cursor,
        edit: { operation: "wrap", name, siblings: true, contents: true },
      }),
    ).toEqual({ kind: "wrapNamespace" });
  }
  expect(
    analyzeXmlEdit({
      source,
      cursor: source.lastIndexOf("<p:item"),
      edit: {
        operation: "wrap",
        name: "q:group",
        siblings: false,
        contents: true,
      },
    }),
  ).toMatchObject({
    kind: "preview",
    replacement:
      '<r xmlns:p="urn:item" xmlns:q="urn:outer" xmlns="urn:default">' +
      '<p:item><q:value type="q:Value"/><plain/></p:item>' +
      '<p:item xmlns:q="urn:inner" xmlns=""><q:group><q:value type="q:Value"/><plain/></q:group></p:item>' +
      "</r>",
  });
});

it("内容のない要素が一つでもあれば適用を止め、空白やコメントだけの内容は囲む", () => {
  const edit = {
    operation: "wrap",
    name: "group",
    siblings: true,
    contents: true,
  } as const;
  for (const empty of ["<item/>", "<item></item>"]) {
    const source = `<r><item> </item><item><!-- keep --></item>${empty}</r>`;
    expect(analyzeXmlEdit({ source, cursor: 4, edit })).toEqual({
      kind: "emptyContents",
    });
  }
  expect(
    analyzeXmlEdit({
      source: "<r><item> </item><item><!-- keep --></item></r>",
      cursor: 4,
      edit,
    }),
  ).toMatchObject({
    kind: "preview",
    replacement:
      "<r><item><group> </group></item><item><group><!-- keep --></group></item></r>",
    wrappedCount: 2,
  });
});

it("接頭辞が異なる同名の兄弟を個別に囲み、隣り合う挿入を正しい順でまとめる", () => {
  const source =
    '<r xmlns:a="urn:shared" xmlns:b="urn:shared"><a:item/><b:item/>' +
    "<item/><parent><a:item/></parent></r>";
  const result = analyzeXmlEdit({
    source,
    cursor: source.indexOf("<a:item"),
    edit: { operation: "wrap", name: "group", siblings: true, contents: false },
  });
  expect(result).toMatchObject({
    kind: "preview",
    replacement:
      '<r xmlns:a="urn:shared" xmlns:b="urn:shared"><group><a:item/></group>' +
      "<group><b:item/></group><item/><parent><a:item/></parent></r>",
    edits: [
      { text: "<group>" },
      { text: "</group><group>" },
      { text: "</group>" },
    ],
    wrappedCount: 2,
  });
});

it("ルート要素を囲むときに XML 宣言と前後のコメントや処理命令を残す", () => {
  const source =
    "\uFEFF<?xml version='1.0'?>\r\n" +
    '<!-- before --><root xmlns="urn:root"/><?after data?>';
  expect(
    analyzeXmlEdit({
      source,
      cursor: source.indexOf("<root"),
      edit: {
        operation: "wrap",
        name: "group",
        siblings: false,
        contents: false,
      },
    }),
  ).toMatchObject({
    kind: "preview",
    replacement:
      "\uFEFF<?xml version='1.0'?>\r\n" +
      '<!-- before --><group><root xmlns="urn:root"/></group><?after data?>',
    wrappedCount: 1,
  });
});

it("同じ位置の挿入をまとめた後の編集数が上限を超える場合は適用を止める", () => {
  const edit = {
    operation: "wrap",
    name: "w",
    siblings: true,
    contents: false,
  } as const;
  const atLimit = analyzeXmlEdit({
    source: `<r>${"<i/>".repeat(511)}</r>`,
    cursor: 4,
    edit,
  });
  expect(atLimit).toMatchObject({ kind: "preview", wrappedCount: 511 });
  expect(atLimit).toHaveProperty("edits.length", 512);
  expect(
    analyzeXmlEdit({ source: `<r>${"<i/>".repeat(512)}</r>`, cursor: 4, edit }),
  ).toEqual({ kind: "editLimit" });
});

it("要素全体を囲んでも属性値と混在する本文の連続した空白を変えない", () => {
  const source = "<r>  <i title='a  b'> x  <b/> y\r\n z </i>  </r>";
  expect(
    analyzeXmlEdit({
      source,
      cursor: source.indexOf("</i>"),
      edit: {
        operation: "wrap",
        name: "group",
        siblings: false,
        contents: false,
      },
    }),
  ).toMatchObject({
    kind: "preview",
    replacement:
      "<r>  <group><i title='a  b'> x  <b/> y\r\n z </i></group>  </r>",
  });
});
