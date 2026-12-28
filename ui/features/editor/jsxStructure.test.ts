import { expect, it } from "vitest";
import { jsxStructure } from "./jsxStructure.ts";
import type { Navigation } from "./structureTree.ts";

function labels(nodes: readonly Navigation[]): unknown[] {
  return nodes.map(({ text, childItems }) =>
    childItems?.length ? [text, ...labels(childItems)] : text,
  );
}

it("フラグメントと JSX を含む props の下に、条件式や map のタグを表示する", () => {
  const text = `// <Comment />
const plain = '<Quoted />';
export const View = () => <>
  <UI.List header={<UI.Title />} summary="simple text">
    {show && entries.map((entry) => <UI.Row key={entry.id} />)}
  </UI.List>
</>;`;
  const tree = jsxStructure("View.tsx", text);
  expect(tree).not.toBeNull();
  if (!tree) throw Error("JSX の構造がありません。");
  expect(labels(tree)).toEqual([
    ["<>", ["<UI.List>", ["header", "<UI.Title>"], "<UI.Row>"]],
  ]);
  const list = tree[0].childItems?.[0];
  expect(list?.nameSpan).toEqual({
    start: text.indexOf("UI.List"),
    length: "UI.List".length,
  });
});

it("極端に深い JSX と祖先名の多い JSX は表示用の結果を返さない", () => {
  const deep = "<Tag>".repeat(1_250) + "</Tag>".repeat(1_250);
  expect(jsxStructure("deep.tsx", `const View = () => ${deep};`)).toBeNull();
  const name = "Long".repeat(2_500);
  const many = `<${name}>${"<Leaf />".repeat(1_000)}</${name}>`;
  expect(jsxStructure("large.jsx", `const View = () => ${many};`)).toBeNull();
});

it("修飾名の空白とコメントを省いた名前で検索でき、選択範囲は原文を指す", () => {
  const text = "export const View = () => <UI /* part */ . Card />;";
  const tree = jsxStructure("View.js", text);
  expect(tree).toMatchObject([
    {
      text: "<UI.Card>",
      nameSpan: {
        start: text.indexOf("UI"),
        length: "UI /* part */ . Card".length,
      },
    },
  ]);
});

it("表示しない props を付けても JSX の深さ上限に達しない", () => {
  const text =
    "<Tag>".repeat(63) + '<Leaf label="leaf" />' + "</Tag>".repeat(63);
  expect(
    jsxStructure("depth.tsx", `const View = () => ${text};`),
  ).not.toBeNull();
});

it.each([
  "View.jsx",
  "View.js",
  "View.mjs",
  "View.cjs",
  "View.es6",
  "Jakefile",
])("%s の JSX を JavaScript の構文として読む", (path) => {
  expect(jsxStructure(path, "const View = () => <Card />;")).toMatchObject([
    { text: "<Card>" },
  ]);
});
