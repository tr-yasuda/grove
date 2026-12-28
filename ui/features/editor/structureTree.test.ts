import { errorWithMessage } from "../../../test/errorWithMessage.ts";
import { expect, it } from "vitest";
import { jsxStructure } from "./jsxStructure.ts";
import {
  currentStructurePath,
  filterStructureTree,
  parseStructureTree,
  structureFromDocumentSymbols,
} from "./structureTree.ts";

it("map のコールバック宣言を残し、同名 JSX の位置までたどる", () => {
  const text =
    "export const View = () => <List>{items.map((item) => <><Row/><Row/></>)}</List>;";
  const callback = "(item) => <><Row/><Row/></>";
  const offset = text.indexOf(callback);
  const symbols = parseStructureTree(
    {
      text: "View.tsx",
      kind: "module",
      spans: [{ start: 0, length: text.length }],
      childItems: [
        {
          text: "View",
          kind: "const",
          spans: [{ start: text.indexOf("View"), length: text.length - 13 }],
          childItems: [
            {
              text: "items.map() callback",
              kind: "function",
              spans: [{ start: offset, length: callback.length }],
            },
          ],
        },
      ],
    },
    text.length,
    jsxStructure("View.tsx", text),
  );
  const paths = [text.indexOf("Row"), text.lastIndexOf("Row")].map((cursor) =>
    currentStructurePath(symbols, cursor),
  );
  for (const path of paths) {
    expect(path.map(({ name }) => name)).toEqual([
      "View",
      "<List>",
      "items.map() callback",
      "<>",
      "<Row>",
    ]);
  }
  expect(paths[0].at(-1)?.id).not.toBe(paths[1].at(-1)?.id);
});

it("オーバーロードの各範囲を調べ、重なる宣言では内側の名前を現在地にする", () => {
  const top = parseStructureTree(
    {
      text: "example",
      kind: "script",
      spans: [{ start: 0, length: 200 }],
      childItems: [
        {
          text: "Zebra",
          kind: "class",
          spans: [{ start: 0, length: 100 }],
          childItems: [
            {
              text: "make",
              kind: "method",
              nameSpan: { start: 15, length: 4 },
              spans: [
                { start: 8, length: 12 },
                { start: 24, length: 13 },
              ],
            },
            {
              text: "constructor",
              kind: "constructor",
              spans: [{ start: 45, length: 30 }],
            },
            {
              text: "value",
              kind: "property",
              spans: [{ start: 55, length: 12 }],
            },
          ],
        },
      ],
    },
    200,
  );
  const namesAt = (cursor: number) =>
    currentStructurePath(top, cursor).map((entry) => entry.name);
  expect(namesAt(11)).toEqual(["Zebra", "make"]);
  expect(namesAt(20)).toEqual(["Zebra"]);
  expect(namesAt(27)).toEqual(["Zebra", "make"]);
  expect(namesAt(55)).toEqual(["Zebra", "value"]);
  expect(namesAt(67)).toEqual(["Zebra", "constructor"]);
  expect(namesAt(100)).toEqual([]);
});

it("Workerの名前順を宣言順に直し、同名のメソッドを親ごとに見分ける", () => {
  const alpha = {
    text: "Alpha",
    kind: "class",
    spans: [{ start: 90, length: 40 }],
    childItems: [
      {
        text: "make",
        kind: "method",
        spans: [{ start: 110, length: 14 }],
        nameSpan: { start: 114, length: 4 },
      },
    ],
  };
  const zebra = {
    text: "Zebra",
    kind: "class",
    spans: [{ start: 10, length: 40 }],
    childItems: [
      {
        text: "make",
        kind: "method",
        spans: [{ start: 30, length: 8 }],
      },
    ],
  };
  const root = {
    text: "test",
    kind: "module",
    spans: [{ start: 0, length: 140 }],
  };
  const entries = parseStructureTree(
    { ...root, childItems: [alpha, zebra] },
    140,
  );
  expect(entries.map(({ name }) => name)).toEqual(["Zebra", "Alpha"]);
  expect(entries.map(({ children }) => children[0].offset)).toEqual([30, 114]);
  expect(new Set(entries.map(({ children }) => children[0].id)).size).toBe(2);
  expect(() =>
    parseStructureTree({ ...root, childItems: [alpha] }, 112),
  ).toThrow(errorWithMessage("Navigation span exceeds the current buffer"));
});

it("名前が一致する枝を親ごと残し、無関係な兄弟は含めない", () => {
  const symbols = parseStructureTree(
    {
      text: "test",
      kind: "script",
      spans: [{ start: 0, length: 100 }],
      childItems: [
        {
          text: "Container",
          kind: "class",
          spans: [{ start: 0, length: 55 }],
          childItems: [
            {
              text: "matchOne",
              kind: "method",
              spans: [{ start: 15, length: 10 }],
            },
            {
              text: "other",
              kind: "method",
              spans: [{ start: 30, length: 10 }],
            },
          ],
        },
        {
          text: "matchTwo",
          kind: "function",
          spans: [{ start: 55, length: 20 }],
        },
      ],
    },
    100,
  );
  const result = filterStructureTree(symbols, " MATCH ");
  expect(result.map(({ name }) => name)).toEqual(["Container", "matchTwo"]);
  expect(result[0].children.map(({ name }) => name)).toEqual(["matchOne"]);
  expect(filterStructureTree(symbols, "other")[0].id).toBe(symbols[0].id);
  expect(filterStructureTree(symbols, "unknown")).toEqual([]);
});

it("別の範囲にある宣言名を現在地にし、親の名前の位置では親を選ぶ", () => {
  const talk = parseStructureTree(
    {
      text: "<global>",
      kind: "script",
      spans: [{ start: 0, length: 72 }],
      childItems: [
        {
          text: "Talk",
          kind: "class",
          spans: [{ start: 0, length: 72 }],
          nameSpan: { start: 9, length: 4 },
          childItems: [
            {
              text: "constructor",
              kind: "constructor",
              spans: [{ start: 0, length: 18 }],
            },
            {
              text: "say",
              kind: "function",
              spans: [{ start: 40, length: 32 }],
              nameSpan: { start: 34, length: 3 },
            },
          ],
        },
      ],
    },
    72,
  );
  const namesAt = (cursor: number) =>
    currentStructurePath(talk, cursor).map((entry) => entry.name);
  expect(namesAt(34)).toEqual(["Talk", "say"]);
  expect(namesAt(37)).toEqual(["Talk"]);
  expect(namesAt(9)).toEqual(["Talk"]);
});

it("LSP で選択範囲が複数行の宣言全体でも、現在地は子の宣言に合わせる", () => {
  const object = {
    start: { line: 0, character: 1 },
    end: { line: 2, character: 1 },
  };
  const property = {
    start: { line: 1, character: 3 },
    end: { line: 1, character: 9 },
  };
  const lineOffsets = [0, 3, 17];
  const symbols = structureFromDocumentSymbols(
    [
      {
        name: "0",
        kind: 19,
        range: object,
        selectionRange: object,
        children: [
          {
            name: "amount",
            kind: 7,
            range: property,
            selectionRange: property,
            children: [],
          },
        ],
      },
    ],
    ({ line, character }) => lineOffsets[line] + character,
  );
  expect(currentStructurePath(symbols, 8).map(({ name }) => name)).toEqual([
    "0",
    "amount",
  ]);
  expect(symbols[0]).toMatchObject({ offset: 1, previewLength: 0 });
  expect(symbols[0].children[0]).toMatchObject({ offset: 6, previewLength: 6 });
});

it("同じ宣言範囲を持つ LSP の兄弟を選択範囲で見分ける", () => {
  const declaration = {
    start: { line: 0, character: 0 },
    end: { line: 0, character: 19 },
  };
  const symbols = structureFromDocumentSymbols(
    [
      {
        name: "left",
        kind: 13,
        range: declaration,
        selectionRange: {
          start: { line: 0, character: 4 },
          end: { line: 0, character: 8 },
        },
        children: [],
      },
      {
        name: "right",
        kind: 13,
        range: declaration,
        selectionRange: {
          start: { line: 0, character: 10 },
          end: { line: 0, character: 15 },
        },
        children: [],
      },
    ],
    ({ character }) => character,
  );
  expect(currentStructurePath(symbols, 11).map(({ name }) => name)).toEqual([
    "right",
  ]);
});
