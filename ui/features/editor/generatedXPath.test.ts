import fontoxpath from "fontoxpath";
import { type Node, parseXmlDocument } from "slimdom";
import { expect, test } from "vitest";
import { generateXPath } from "./generatedXPath.ts";
import { evaluateXml } from "./xpath.ts";
import {
  MAX_XPATH_DOCUMENT_CHARS,
  MAX_XPATH_EXPRESSION_CHARS,
} from "./xpathQuery.ts";

function generatedMatch(
  text: string,
  caret: string,
  document = parseXmlDocument(text, { treatCDataAsText: true }),
) {
  const cursor = text.indexOf(caret);
  expect(cursor).toBeGreaterThanOrEqual(0);
  const result = generateXPath({ text, cursor });
  expect(result).toHaveProperty("expression");
  if (!("expression" in result)) throw new Error(result.error);
  const matches = fontoxpath.evaluateXPathToNodes<Node>(
    result.expression,
    document,
  );
  expect(matches).toHaveLength(1);
  return { expression: result.expression, node: matches[0] };
}

test("同名の兄弟からカーソルを置いた要素だけを指定する", () => {
  const text = "<root><item>初</item><item >後</item></root>";
  const document = parseXmlDocument(text);
  expect(generatedMatch(text, "<item >", document).node).toBe(
    document.documentElement?.children[1],
  );
});

test("選んだ属性、コメント、処理命令、CDATA と連続したテキストを指定する", () => {
  const text =
    '<?xml version="1.0"?>\r\n<!--prolog--><?go before?>' +
    '<r a="first" b="value > ok">🦊 &amp;<![CDATA[ piece <r>]]> tail' +
    "<!--one--><?pause middle?><?go first?><!--two--><?go last?>" +
    "<item>inner</item>outside</r><?go after?><!--epilog-->";
  const document = parseXmlDocument(text, { treatCDataAsText: true });
  const root = document.documentElement!;
  for (const [caret, expected] of [
    ["a=", root.getAttributeNode("a")],
    ["> ok", root.getAttributeNode("b")],
    ["prolog", document.childNodes[0]],
    ["epilog", document.childNodes.at(-1)],
    ["before", document.childNodes[1]],
    ["after", document.childNodes.at(-2)],
    ["two", root.childNodes[4]],
    ["last", root.childNodes[5]],
    ["🦊", root.childNodes[0]],
    ["piece", root.childNodes[0]],
    [" tail", root.childNodes[0]],
    ["outside", root.childNodes.at(-1)],
    ["</item>", root.children[0]],
  ] as const) {
    expect(generatedMatch(text, caret, document).node === expected, caret).toBe(
      true,
    );
  }
});

test("同じ展開名の兄弟では一意な属性値を使い、重複する値には位置を使う", () => {
  const first = '<item id="same" name="A&quot; &apos; B">選択</item>';
  const second = '<item id="same" name="other">別</item>';
  const original = `<r>${first}${second}</r>`;
  const stable = generatedMatch(original, '<item id="same" name="A').expression;
  const reordered = parseXmlDocument(`<r>${second}${first}</r>`);
  const matches = fontoxpath.evaluateXPathToNodes<Node>(stable, reordered);
  expect(matches).toHaveLength(1);
  expect(matches[0] === reordered.documentElement?.lastChild).toBe(true);

  const duplicate = '<r><item id="same">先</item><item id="same">後</item></r>';
  expect(generatedMatch(duplicate, "後").expression).toMatch(/item\[2\]/u);
});

test("接頭辞の別名と再束縛、既定名前空間の解除を展開名で区別する", () => {
  const text =
    '<r xmlns="urn:root" xmlns:a="urn:one" xmlns:b="urn:one">' +
    '<a:item id="same"/><b:item id="same" b:p="target"/>' +
    '<a:item xmlns:a="urn:two" id="same"/><item xmlns="">blank</item></r>';
  const document = parseXmlDocument(text);
  const root = document.documentElement!;
  expect(
    generatedMatch(text, "<b:item", document).node === root.children[1],
  ).toBe(true);
  expect(
    generatedMatch(text, "b:p", document).node ===
      root.children[1].getAttributeNodeNS("urn:one", "p"),
  ).toBe(true);
  expect(
    generatedMatch(text, "<a:item xmlns", document).node === root.children[2],
  ).toBe(true);
  expect(
    generatedMatch(text, "<item xmlns", document).node === root.children[3],
  ).toBe(true);
});

test("波括弧や改行を含む URI も別の名前空間と取り違えない", () => {
  const text =
    '<r xmlns:a="urn:{case}&#xD;&quot;" xmlns:b="urn:other">' +
    '<b:item/><a:item a:attr="selected"/></r>';
  const document = parseXmlDocument(text);
  const target =
    document.documentElement?.children[1].getAttributeNode("a:attr");
  const result = generatedMatch(text, "selected", document);
  expect(result.node === target).toBe(true);
  expect(result.expression).not.toMatch(/[\r\n]/u);
});

test("FontoXPath が EQName 内で正規化する空白も URI として照合する", () => {
  const text = '<r xmlns="urn:&amp;\u00a0x"/>';
  const document = parseXmlDocument(text);
  expect(
    generatedMatch(text, "<r", document).node === document.documentElement,
  ).toBe(true);
});

test("XML 宣言と名前空間宣言、文書の前後の空白にはノードを返さない", () => {
  const text =
    '<?xml version="1.0"?>\r\n<?xml-stylesheet href="theme"?>' +
    '  <r xmlns="urn:r" xmlns:b="urn:b" ></r>  ';
  for (const cursor of [
    text.indexOf("version"),
    text.indexOf("xmlns="),
    text.indexOf("xmlns:b"),
    text.indexOf("  <r"),
    text.length - 1,
    text.length,
    -1,
    1.5,
  ]) {
    expect(generateXPath({ text, cursor }), String(cursor)).toEqual({
      error: "cursor",
    });
  }
  const document = parseXmlDocument(text);
  expect(
    generatedMatch(text, "xml-stylesheet", document).node ===
      document.firstChild,
  ).toBe(true);
  expect(
    generatedMatch(text, ' xmlns="urn:r"', document).node ===
      document.documentElement,
  ).toBe(true);
});

test("DOCTYPE を解析前に拒否し、開いたままの要素や未宣言の接頭辞は構文エラーにする", () => {
  expect(
    generateXPath({
      text: '<!DOCTYPE r [<!ENTITY unknown "value">]><r>&unknown;</r>',
      cursor: 40,
    }),
  ).toEqual({ error: "doctype" });
  expect(generateXPath({ text: "<r><child></r>", cursor: 4 })).toEqual({
    error: "xml",
  });
  expect(generateXPath({ text: "<missing:r/>", cursor: 2 })).toEqual({
    error: "xml",
  });
});

test("本文と生成式に既存の XPath 上限を適用する", () => {
  const atLimit = "<a>" + " ".repeat(MAX_XPATH_DOCUMENT_CHARS - 7) + "</a>";
  expect(generateXPath({ text: atLimit, cursor: 0 })).toHaveProperty(
    "expression",
  );
  expect(generateXPath({ text: atLimit + " ", cursor: 0 })).toEqual({
    error: "document-limit",
  });
  const longestName = "a".repeat(MAX_XPATH_EXPRESSION_CHARS - "/Q{}".length);
  expect(
    generateXPath({ text: `<${longestName}/>`, cursor: 1 }),
  ).toHaveProperty("expression");
  expect(generateXPath({ text: `<${longestName}a/>`, cursor: 1 })).toEqual({
    error: "expression-limit",
  });
});

test("空要素の直後が文書外の空白なら直前の要素は選ばず、本文内ならテキストを選ぶ", () => {
  expect(generateXPath({ text: "<r/> ", cursor: 4 })).toEqual({
    error: "cursor",
  });
  expect(generateXPath({ text: "<r", cursor: 2 })).toEqual({ error: "cursor" });
  const text = "<r><i/>text</r>";
  expect(generatedMatch(text, "text").node.textContent).toBe("text");
});
test("一意な属性で式の上限を超える場合も位置で同じ要素を選ぶ", () => {
  const text = '<r><i/><i id="' + "x".repeat(4095) + '">second</i></r>';
  const { expression, node } = generatedMatch(text, "<i id");
  expect(expression).toContain("[2]");
  expect(node.textContent).toBe("second");
});

test("長い id で式全体が上限を超えても一意な name を使い、並べ替え後も同じ項目を参照する", () => {
  const target =
    '<item id="' + "x".repeat(4075) + '" name="target">target value</item>';
  const other = '<item name="other">other value</item>';
  const { expression } = generatedMatch(
    "<r>" + target + other + "</r>",
    "target value",
  );
  const reordered = parseXmlDocument("<r>" + other + target + "</r>");
  expect(fontoxpath.evaluateXPathToString(expression, reordered)).toBe(
    "target value",
  );
});

test("親の長い id を位置に替えても子の短い識別属性を残す", () => {
  const parent = '<g id="' + "x".repeat(4075) + '">';
  const target = '<item name="target">target value</item>';
  const other = '<item name="other">other value</item>';
  const source = "<r>" + parent + target + other + "</g><g/></r>";
  const { expression } = generatedMatch(source, "target value");
  const reordered = parseXmlDocument(
    source.replace(target + other, other + target),
  );
  expect(fontoxpath.evaluateXPathToString(expression, reordered)).toBe(
    "target value",
  );
});

test("改行を含む長い名前空間 URI でも、生成した式で対象だけを評価できる", async () => {
  const uri = "urn:" + "a".repeat(1370) + "&#xD;&#xA;b";
  const text =
    `<r xmlns:a="${uri}" xmlns:b="urn:other">` +
    "<b:item>別の名前空間</b:item><a:item>対象</a:item></r>";
  const { expression } = generatedMatch(text, "<a:item");
  expect(expression).not.toMatch(/[\r\n]/u);
  await expect(
    evaluateXml({ text, expression, namespaces: "" }),
  ).resolves.toEqual({
    matches: [{ type: "node", path: expect.any(String), value: "対象" }],
    limited: false,
  });
});

test("改行を含む長い name を持つ兄弟を並べ替えても、生成した式で同じ要素を評価できる", async () => {
  const name = "a".repeat(1370) + "&#xA;&#xD;b";
  const target = `<i name="${name}">対象</i>`;
  const other = '<i name="other">別の要素</i>';
  const { expression } = generatedMatch(`<r>${target}${other}</r>`, "<i");
  expect(expression).not.toMatch(/[\r\n]/u);
  await expect(
    evaluateXml({
      text: `<r>${other}${target}</r>`,
      expression,
      namespaces: "",
    }),
  ).resolves.toEqual({
    matches: [{ type: "node", path: "/Q{}r[1]/Q{}i[2]", value: "対象" }],
    limited: false,
  });
});

test("連続する改行と引用符を含む長い name でも並べ替え後に同じ要素を評価できる", async () => {
  const name = "&#xD;&#xA;".repeat(800) + "&quot;&apos;\\";
  const target = `<i name="${name}">改行のある要素</i>`;
  const other = '<i name="other">別の要素</i>';
  const { expression } = generatedMatch(`<r>${target}${other}</r>`, "<i");
  expect(expression).not.toMatch(/[\r\n]/u);
  await expect(
    evaluateXml({
      text: `<r>${other}${target}</r>`,
      expression,
      namespaces: "",
    }),
  ).resolves.toEqual({
    matches: [
      { type: "node", path: "/Q{}r[1]/Q{}i[2]", value: "改行のある要素" },
    ],
    limited: false,
  });
});

test.each([
  '<?xml version="1.1"?>',
  "\uFEFF<?xml\nversion = '1.1'?>",
  '<?xml version="1.01"?>',
])(
  "XML 1.0 以外では異なる改行正規化を使った XPath を示さない（%s）",
  (declaration) => {
    const text = declaration + '<r><x name="a\u0085b"/><x name="a b"/></r>';
    expect(generateXPath({ text, cursor: text.indexOf("<x") })).toEqual({
      error: "version",
    });
  },
);
