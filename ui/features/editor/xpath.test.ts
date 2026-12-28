import { expect, test, vi } from "vitest";
import { evaluateXml } from "./xpath.ts";
import {
  MAX_XPATH_DOCUMENT_CHARS,
  MAX_XPATH_EXPRESSION_CHARS,
  MAX_XPATH_NAMESPACES_CHARS,
  MAX_XPATH_RESULTS,
} from "./xpathQuery.ts";

test("既定名前空間に別名を付け、属性と分割されたテキストを評価する", async () => {
  const text =
    '<catalog xmlns="urn:catalog" xmlns:m="urn:meta"><item m:id="1">左<![CDATA[中]]>右</item><item m:id="2"/></catalog>';
  const namespaces = "c=urn:catalog\nmeta=urn:meta";
  expect(
    await evaluateXml({
      text,
      namespaces,
      expression: "//c:item[@meta:id='1']/@* | //c:item[1]/text()",
    }),
  ).toEqual({
    matches: [
      {
        type: "node",
        path: "/Q{urn:catalog}catalog[1]/Q{urn:catalog}item[1]/@Q{urn:meta}id",
        value: "1",
      },
      {
        type: "node",
        path: "/Q{urn:catalog}catalog[1]/Q{urn:catalog}item[1]/text()[1]",
        value: "左中右",
      },
    ],
    limited: false,
  });
  for (const expression of ["//item", "//c:ITEM"]) {
    expect(await evaluateXml({ text, namespaces, expression })).toEqual({
      matches: [],
      limited: false,
    });
  }
});

test("XML が宣言した接頭辞も式の名前空間設定から解決する", async () => {
  const text = '<root xmlns:p="urn:parts"><p:item>部品</p:item></root>';
  const expression = "//p:item";
  expect(await evaluateXml({ text, expression, namespaces: "" })).toEqual({
    error: "query",
  });
  expect(
    await evaluateXml({ text, expression, namespaces: "p=urn:parts" }),
  ).toEqual({
    matches: [
      { type: "node", path: "/Q{}root[1]/Q{urn:parts}item[1]", value: "部品" },
    ],
    limited: false,
  });
});

test("評価器の固定接頭辞と衝突したら別の接頭辞で選べる", async () => {
  const text = '<root xmlns:fn="urn:parts"><fn:item>部品</fn:item></root>';
  for (const prefix of [
    "xml",
    "xs",
    "fn",
    "map",
    "array",
    "math",
    "fontoxpath",
    "local",
    "constructor",
    "toString",
    "hasOwnProperty",
    "__proto__",
  ]) {
    expect(
      await evaluateXml({
        text,
        expression: `//${prefix}:item`,
        namespaces: `${prefix}=urn:parts`,
      }),
    ).toEqual({ error: "namespace-reserved" });
  }
  expect(
    await evaluateXml({
      text,
      expression: "//part:item",
      namespaces: "part=urn:parts",
    }),
  ).toEqual({
    matches: [
      { type: "node", path: "/Q{}root[1]/Q{urn:parts}item[1]", value: "部品" },
    ],
    limited: false,
  });
  expect(
    await evaluateXml({
      text,
      expression: "fn:count(//part:item)",
      namespaces: "part=urn:parts\nfn=http://www.w3.org/2005/xpath-functions",
    }),
  ).toEqual({
    matches: [{ type: "number", value: "1" }],
    limited: false,
  });
});

test("空文字列、0、偽、0件を区別する", async () => {
  const text = "<root/>";
  const namespaces = "";
  for (const [expression, type, value] of [
    ["string(//other)", "string", ""],
    [`'""'`, "string", '""'],
    ["count(//other)", "number", "0"],
    ["boolean(//other)", "boolean", "false"],
  ]) {
    expect(await evaluateXml({ text, namespaces, expression })).toEqual({
      matches: [{ type, value }],
      limited: false,
    });
  }
  expect(
    await evaluateXml({ text, namespaces, expression: "//other" }),
  ).toEqual({
    matches: [],
    limited: false,
  });
});

test("XML、名前空間設定、XPath 式の不備を区別する", async () => {
  expect(
    await evaluateXml({ text: "<root>", expression: "//*", namespaces: "" }),
  ).toEqual({ error: "xml" });
  expect(
    await evaluateXml({ text: "<root/>", expression: "//[", namespaces: "" }),
  ).toEqual({ error: "query" });
  expect(
    await evaluateXml({
      text: "<root/>",
      expression: "//unknown:root",
      namespaces: "",
    }),
  ).toEqual({ error: "query" });
  expect(
    await evaluateXml({
      text: "<root/>",
      expression: "//*",
      namespaces: "p=urn:x\np=urn:y",
    }),
  ).toEqual({ error: "namespaces" });
  expect(
    await evaluateXml({
      text: "<root/>",
      expression: "//*",
      namespaces: ":p=urn:x",
    }),
  ).toEqual({ error: "namespaces" });
});

test("DTD を拒否し、コメントや CDATA の DOCTYPE 文字列は評価する", async () => {
  const text =
    '<?xml version="1.0"?>\n<!-- heading -->\n<!DOCTYPE root [<!ENTITY linked SYSTEM "file:///fixture.xml">]><root>&linked;</root>';
  expect(await evaluateXml({ text, expression: "/*", namespaces: "" })).toEqual(
    { error: "doctype" },
  );
  expect(
    await evaluateXml({
      text: '<!-- <!DOCTYPE root SYSTEM "file:///fixture.xml"> --><root><![CDATA[<!DOCTYPE]]></root>',
      expression: "string(/*)",
      namespaces: "",
    }),
  ).toEqual({
    matches: [{ type: "string", value: "<!DOCTYPE" }],
    limited: false,
  });
});

test("ファイルやネットワークを参照する関数を実行できない", async () => {
  for (const expression of [
    "doc('file:///xpath-fixture.xml')",
    "document('file:///xpath-fixture.xml')",
    "unparsed-text('http://127.0.0.1:19401/fixture.txt')",
    "collection('http://127.0.0.1:19401/fixture')",
    "resolve-uri('relative.xml', 'https://example.invalid/')",
    "json-doc('http://127.0.0.1:19401/fixture.json')",
    "Q{urn:extension}load('file:///xpath-fixture.xml')",
  ]) {
    expect(
      await evaluateXml({ text: "<root/>", expression, namespaces: "" }),
    ).toEqual({ error: "function" });
  }
});

test("評価エンジンの拡張関数は別名や関数参照でも評価しない", async () => {
  const query = {
    text: "<root/>",
    namespaces: "extension=http://fontoxml.com/fontoxpath",
  };
  for (const expression of [
    "fontoxpath:version()",
    "extension:evaluate('1 + 1', map{})",
    "Q{http://fontoxml.com/fontoxpath}version()",
    "apply(fontoxpath:version#0, [])",
    "'1 + 1' => extension:evaluate(map{})",
    "'1 + 1' => fontoxpath:evaluate(map{})",
    "function-lookup(QName('http://fontoxml.com/fontoxpath', 'version'), 0)()",
  ]) {
    expect(await evaluateXml({ ...query, expression })).toEqual({
      error: "extension",
    });
  }
  expect(
    await evaluateXml({ ...query, expression: "'function-lookup'" }),
  ).toEqual({
    matches: [{ type: "string", value: "function-lookup" }],
    limited: false,
  });
});

test("結果が多数ある式は先頭の表示上限で打ち切る", async () => {
  const result = await evaluateXml({
    text: "<root/>",
    expression: "1 to 1000000000",
    namespaces: "",
  });
  expect(result).toMatchObject({ limited: true });
  if (!("matches" in result)) throw Error(result.error);
  expect(result.matches).toHaveLength(MAX_XPATH_RESULTS);
  expect(result.matches[0]).toEqual({ type: "number", value: "1" });
  expect(result.matches.at(-1)).toEqual({
    type: "number",
    value: String(MAX_XPATH_RESULTS),
  });
});

test("入力上限は XML や XPath の構文を読む前に判定する", async () => {
  expect(
    await evaluateXml({
      text: " ".repeat(MAX_XPATH_DOCUMENT_CHARS + 1),
      expression: "//*",
      namespaces: "",
    }),
  ).toEqual({ error: "document-limit" });
  expect(
    await evaluateXml({
      text: "<root/>",
      expression: "(".repeat(MAX_XPATH_EXPRESSION_CHARS + 1),
      namespaces: "",
    }),
  ).toEqual({ error: "expression-limit" });
  expect(
    await evaluateXml({
      text: "<root/>",
      expression: "//*",
      namespaces: " ".repeat(MAX_XPATH_NAMESPACES_CHARS + 1),
    }),
  ).toEqual({ error: "namespace-limit" });
});

test.each([
  { namespaces: "=urn:catalog", name: "空の接頭辞" },
  { namespaces: "c=   ", name: "空の URI" },
  { namespaces: "c=urn:my catalog", name: "空白を含む URI" },
  { namespaces: "1catalog=urn:catalog", name: "XML の名前に使えない接頭辞" },
])("名前空間の設定が $name の場合は式を評価しない", async ({ namespaces }) => {
  expect(
    await evaluateXml({ text: "<root/>", expression: "/*", namespaces }),
  ).toEqual({
    error: "namespaces",
  });
});

test("XML で名前空間宣言に使う xmlns を式の接頭辞として割り当てない", async () => {
  expect(
    await evaluateXml({
      text: "<root/>",
      expression: "/*",
      namespaces: "xmlns=urn:catalog",
    }),
  ).toEqual({ error: "namespace-reserved" });
});

test("BOM を読み飛ばし、壊れたプロローグと DTD を区別する", async () => {
  const query = { expression: "string(/*)", namespaces: "" };
  expect(
    await evaluateXml({ ...query, text: "\uFEFF<root>値</root>" }),
  ).toEqual({
    matches: [{ type: "string", value: "値" }],
    limited: false,
  });
  expect(
    await evaluateXml({ ...query, text: "\uFEFF\n<!DOCTYPE root><root/>" }),
  ).toEqual({ error: "doctype" });
  expect(
    await evaluateXml({ ...query, text: "<!-- 閉じていない<root/>" }),
  ).toEqual({ error: "xml" });
});

test("長い値の末尾を省略するときにサロゲートペアを分断しない", async () => {
  const beforeEmoji = "表".repeat(1022);
  const withSplitSurrogate = beforeEmoji + "😀末";
  const beforeFullEmoji = "表".repeat(1021);
  const withFullSurrogate = beforeFullEmoji + "😀末尾";
  expect(
    await evaluateXml({
      text: `<root><item>${withSplitSurrogate}</item><item>${withFullSurrogate}</item></root>`,
      expression: "//item/string()",
      namespaces: "",
    }),
  ).toEqual({
    matches: [
      { type: "string", value: beforeEmoji + "…" },
      { type: "string", value: beforeFullEmoji + "😀…" },
    ],
    limited: false,
  });
});

test("trace() は値を返し、本文やトレース名をコンソールに出さない", async () => {
  const log = vi.spyOn(console, "log").mockImplementation(() => {});
  try {
    expect(
      await evaluateXml({
        text: "<root>表示する値</root>",
        expression: "trace(string(/*), 'fixture-trace')",
        namespaces: "",
      }),
    ).toEqual({
      matches: [{ type: "string", value: "表示する値" }],
      limited: false,
    });
    expect(log).not.toHaveBeenCalled();
  } finally {
    log.mockRestore();
  }
});
