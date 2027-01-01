import { expect, it, vi } from "vitest";
import { analyzeXmlEdit } from "./xmlEditPlan.ts";
import type { XmlEditRequest } from "./xmlEditRequest.ts";

it("編集ワーカーがカーソルを置いた要素のタグだけを外す", async () => {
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
          source: "<r><w>A &amp; <x/> B</w><w/></r>",
          cursor: 4,
          edit: { operation: "unwrap", scope: "single" },
        },
      }),
    );
    expect(worker.postMessage).toHaveBeenCalledExactlyOnceWith({
      kind: "preview",
      replacement: "<r>A &amp; <x/> B<w/></r>",
      edits: [
        { from: 3, to: 6, text: "" },
        { from: 20, to: 24, text: "" },
      ],
      unwrap: { count: 1, attributes: 0, empty: 0, rootExcluded: false },
    });
  } finally {
    vi.unstubAllGlobals();
  }
});

it("ルートを除き、接頭辞の異なる同名の兄弟と入れ子の要素を範囲別に外す", () => {
  const source =
    '<a:w xmlns:a="urn:w" xmlns:b="urn:w"><a:w title="outer">' +
    '<b:w title="inner">α&amp;<![CDATA[<a:w>]]></b:w><x/></a:w>' +
    '<b:w flag="empty"/><a:w></a:w><w>keep</w><p xmlns:a="urn:other"><a:w>keep</a:w></p></a:w>';
  const cursor = source.indexOf("<a:w title=");
  expect(analyzeXmlEdit({ source, cursor, inspectUnwrap: true })).toMatchObject(
    {
      kind: "target",
      unwrap: { siblings: 3, file: 4, rootExcluded: true },
    },
  );
  expect(
    analyzeXmlEdit({
      source,
      cursor,
      edit: { operation: "unwrap", scope: "siblings" },
    }),
  ).toMatchObject({
    kind: "preview",
    replacement:
      '<a:w xmlns:a="urn:w" xmlns:b="urn:w">' +
      '<b:w title="inner">α&amp;<![CDATA[<a:w>]]></b:w><x/>' +
      '<w>keep</w><p xmlns:a="urn:other"><a:w>keep</a:w></p></a:w>',
    unwrap: { count: 3, attributes: 2, empty: 2, rootExcluded: false },
  });
  expect(
    analyzeXmlEdit({
      source,
      cursor,
      edit: { operation: "unwrap", scope: "file" },
    }),
  ).toMatchObject({
    kind: "preview",
    replacement:
      '<a:w xmlns:a="urn:w" xmlns:b="urn:w">α&amp;<![CDATA[<a:w>]]><x/>' +
      '<w>keep</w><p xmlns:a="urn:other"><a:w>keep</a:w></p></a:w>',
    unwrap: { count: 4, attributes: 3, empty: 2, rootExcluded: true },
  });
});

it("ルートにカーソルを置いた操作を初回の解析と編集計画の両方で拒否する", () => {
  const source = "<w><w><x/></w></w>";
  expect(analyzeXmlEdit({ source, cursor: 1, inspectUnwrap: true })).toEqual({
    kind: "unwrapRoot",
  });
  expect(
    analyzeXmlEdit({
      source,
      cursor: 1,
      edit: { operation: "unwrap", scope: "file" },
    }),
  ).toEqual({ kind: "unwrapRoot" });
});

it.each([
  '<w xmlns="urn:inner"><x/></w>',
  '<w xmlns=""><x/></w>',
  '<w xmlns:p="urn:inner"><x xsi:type="p:T"/></w>',
  '<w xml:base="sub/"><x href="target"/></w>',
  '<w xml:lang="en">text</w>',
  '<w xml:space="preserve"> </w>',
])("残る本文の文脈を失う場合は開始タグの行を返す: %s", (wrapper) => {
  const source =
    '<r xmlns="urn:outer" xmlns:p="urn:outer" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" xml:base="sub/">\r\n' +
    "  " +
    wrapper +
    "\r\n</r>";
  expect(
    analyzeXmlEdit({
      source,
      cursor: source.indexOf("<w"),
      edit: { operation: "unwrap", scope: "single" },
    }),
  ).toEqual({ kind: "unwrapContext", line: 2 });
});

it("親と同じ名前空間宣言と空要素の属性を数え、一括でタグだけを外す", () => {
  const source =
    '<r xmlns:p="urn:outer"><w xmlns:p="urn:outer" xmlns:xml="http://www.w3.org/XML/1998/namespace"><p:x/></w>' +
    '<w xmlns:p="urn:inner" xml:lang="en"/></r>';
  expect(
    analyzeXmlEdit({
      source,
      cursor: source.indexOf("<w"),
      edit: { operation: "unwrap", scope: "file" },
    }),
  ).toMatchObject({
    kind: "preview",
    replacement: '<r xmlns:p="urn:outer"><p:x/></r>',
    unwrap: { count: 2, attributes: 4, empty: 1, rootExcluded: false },
  });
});

it("ある兄弟だけが名前空間の宣言を失う場合も、一括編集を止める", () => {
  const source =
    '<r xmlns:w="urn:w" xmlns:p="urn:outer">\n' +
    '<w:item><p:x/></w:item>\n<w:item xmlns:p="urn:inner"><p:x/></w:item>\n</r>';
  expect(
    analyzeXmlEdit({
      source,
      cursor: source.indexOf("<w:item"),
      edit: { operation: "unwrap", scope: "siblings" },
    }),
  ).toEqual({ kind: "unwrapContext", line: 3 });
});

it("有効な XML でも、まとめてタグを外して不正な文字列が現れれば止める", () => {
  const source = "<r>]<w/>]<w/>></r>";
  const cursor = source.indexOf("<w");
  expect(
    analyzeXmlEdit({
      source,
      cursor,
      edit: { operation: "unwrap", scope: "single" },
    }),
  ).toMatchObject({ kind: "preview", replacement: "<r>]]<w/>></r>" });
  expect(
    analyzeXmlEdit({
      source,
      cursor,
      edit: { operation: "unwrap", scope: "file" },
    }),
  ).toEqual({ kind: "output" });
});

it("開始タグと終了タグを別々に数え、512か所を超える編集を計画しない", () => {
  const within = "<r>" + "<w></w>".repeat(256) + "</r>";
  const overflow = "<r>" + "<w></w>".repeat(256) + "<w/>" + "</r>";
  const edit = { operation: "unwrap", scope: "file" } as const;
  expect(analyzeXmlEdit({ source: within, cursor: 4, edit })).toMatchObject({
    kind: "preview",
    replacement: "<r></r>",
    unwrap: { count: 256, attributes: 0, empty: 256, rootExcluded: false },
  });
  expect(analyzeXmlEdit({ source: overflow, cursor: 4, edit })).toEqual({
    kind: "editLimit",
  });
});

it("既定の名前空間がない親では同じ指定を明示する空の名前空間宣言を外せる", () => {
  expect(
    analyzeXmlEdit({
      source: '<r><w xmlns=""><x/></w></r>',
      cursor: 4,
      edit: { operation: "unwrap", scope: "single" },
    }),
  ).toMatchObject({
    kind: "preview",
    replacement: "<r><x/></r>",
    unwrap: { attributes: 1, empty: 0, count: 1 },
  });
});
