// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import { highlightMarkdownCode } from "./markdownCodeHighlights.ts";

function previewCode(source: string) {
  const block = document.createElement("pre");
  const code = document.createElement("code");
  const text = document.createTextNode(source);
  code.append(text);
  block.append(code);
  document.body.append(block);
  return text;
}

function enableHighlights() {
  const registry = new Map<string, Set<AbstractRange>>();
  vi.stubGlobal("CSS", { highlights: registry });
  vi.stubGlobal("Highlight", Set);
  return registry;
}

afterEach(() => {
  window.getSelection()?.removeAllRanges();
  document.body.replaceChildren();
  vi.unstubAllGlobals();
});

it("文字列全体のUTF-16位置から色を登録し、逆向きの選択と本文を維持する", () => {
  const registry = enableHighlights();
  const source = 'const x = "😺";  \n';
  const text = previewCode(source);
  const selection = window.getSelection()!;
  selection.setBaseAndExtent(text, 17, text, 8);

  highlightMarkdownCode(text, [
    { from: 0, to: 5, color: "keyword" },
    { from: 10, to: 14, color: "string" },
  ]);

  expect([...registry]).toEqual([
    [
      "grove-code-keyword",
      new Set([
        expect.objectContaining({
          startContainer: text,
          startOffset: 0,
          endContainer: text,
          endOffset: 5,
        }),
      ]),
    ],
    [
      "grove-code-string",
      new Set([
        expect.objectContaining({
          startContainer: text,
          startOffset: 10,
          endContainer: text,
          endOffset: 14,
        }),
      ]),
    ],
  ]);
  expect(text.parentElement?.childNodes).toHaveLength(1);
  expect(text.data).toBe(source);
  expect(selection.toString()).toBe('= "😺";  ');
  expect(selection.anchorNode).toBe(text);
  expect(selection.anchorOffset).toBe(17);
  expect(selection.focusNode).toBe(text);
  expect(selection.focusOffset).toBe(8);
});

it("同じ色のコードが複数あっても、解除したブロックの範囲だけを外す", () => {
  const registry = enableHighlights();
  const first = previewCode("const a = 1;");
  const second = previewCode("const b = 2;");
  const removeFirst = highlightMarkdownCode(first, [
    { from: 0, to: 5, color: "keyword" },
    { from: 10, to: 11, color: "number" },
  ]);
  const removeSecond = highlightMarkdownCode(second, [
    { from: 0, to: 5, color: "keyword" },
  ]);
  const keywordNodes = () =>
    Array.from(
      registry.get("grove-code-keyword") ?? [],
      (range) => range.startContainer,
    );

  expect(keywordNodes()).toEqual([first, second]);
  removeFirst();
  expect(keywordNodes()).toEqual([second]);
  expect(registry.has("grove-code-number")).toBe(false);
  removeSecond();
  expect(registry.size).toBe(0);

  const removeReopened = highlightMarkdownCode(first, [
    { from: 0, to: 5, color: "keyword" },
  ]);
  removeFirst();
  expect(keywordNodes()).toEqual([first]);
  removeReopened();
  expect(registry.size).toBe(0);
});

it.each(["CSS", "Highlight", "StaticRange"])(
  "%sが使えない環境では本文と選択を保つ",
  (missingApi) => {
    const registry = enableHighlights();
    vi.stubGlobal(missingApi, undefined);
    const text = previewCode("const x = 1;");
    const selection = window.getSelection()!;
    selection.setBaseAndExtent(text, 0, text, 5);

    const remove = highlightMarkdownCode(text, [
      { from: 0, to: 5, color: "keyword" },
    ]);

    expect(registry.size).toBe(0);
    expect(text.data).toBe("const x = 1;");
    expect(selection.toString()).toBe("const");
    remove();
  },
);
