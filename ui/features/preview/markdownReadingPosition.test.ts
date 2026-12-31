// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import { captureMarkdownReadingPosition } from "./markdownReadingPosition.ts";

afterEach(() => {
  document.body.replaceChildren();
});

it("長い段落が文字サイズの変更で短くなっても、読んでいた段落の途中を表示する", () => {
  const panel = document.body.appendChild(document.createElement("section"));
  const content = panel.appendChild(document.createElement("div"));
  content.className = "markdown-preview-content";
  const paragraph = content.appendChild(document.createElement("p"));
  panel.scrollTop = 600;
  let height = 800;
  vi.spyOn(paragraph, "getBoundingClientRect").mockImplementation(
    () => new DOMRect(0, 200 - panel.scrollTop, 100, height),
  );

  const restore = captureMarkdownReadingPosition(panel);
  expect(restore).toBeDefined();
  height = 400;
  restore?.();
  expect(panel.scrollTop).toBe(400);
});

it("長い図の手前の本文が折り返されても、表示中の画像の位置を保つ", () => {
  const panel = document.body.appendChild(document.createElement("section"));
  const content = panel.appendChild(document.createElement("div"));
  content.className = "markdown-preview-content";
  const diagram = content.appendChild(document.createElement("div"));
  const image = diagram.appendChild(document.createElement("img"));
  panel.scrollTop = 600;
  let imageTop = 200;
  let diagramHeight = 840;
  vi.spyOn(diagram, "getBoundingClientRect").mockImplementation(
    () => new DOMRect(0, imageTop - 20 - panel.scrollTop, 100, diagramHeight),
  );
  vi.spyOn(image, "getBoundingClientRect").mockImplementation(
    () => new DOMRect(0, imageTop - panel.scrollTop, 100, 800),
  );

  const restore = captureMarkdownReadingPosition(panel);
  expect(restore).toBeDefined();
  imageTop = 460;
  diagramHeight = 980;
  restore?.();
  expect(panel.scrollTop).toBe(860);
});

it.each(["table", "ul", "blockquote"])(
  "先頭の項目だけが大きく折り返す %s で読んでいる項目を保つ",
  (tag) => {
    const panel = document.body.appendChild(document.createElement("section"));
    const content = panel.appendChild(document.createElement("div"));
    content.className = "markdown-preview-content";
    const group = content.appendChild(document.createElement(tag));
    const rows =
      group instanceof HTMLTableElement ? group.createTBody() : group;
    const element = tag === "table" ? "tr" : tag === "ul" ? "li" : "p";
    const first = rows.appendChild(document.createElement(element));
    const second = rows.appendChild(document.createElement(element));
    panel.scrollTop = 200;
    let firstHeight = 200;
    for (const container of new Set([group, rows]))
      vi.spyOn(container, "getBoundingClientRect").mockImplementation(
        () => new DOMRect(0, -panel.scrollTop, 100, firstHeight + 100),
      );
    vi.spyOn(first, "getBoundingClientRect").mockImplementation(
      () => new DOMRect(0, -panel.scrollTop, 100, firstHeight),
    );
    vi.spyOn(second, "getBoundingClientRect").mockImplementation(
      () => new DOMRect(0, firstHeight - panel.scrollTop, 100, 100),
    );
    const restore = captureMarkdownReadingPosition(panel);
    firstHeight = 600;
    restore?.();
    expect(panel.scrollTop).toBe(600);
  },
);

it("リスト項目の途中を読んでいるときは末尾の強調に移動しない", () => {
  const panel = document.body.appendChild(document.createElement("section"));
  const content = panel.appendChild(document.createElement("div"));
  content.className = "markdown-preview-content";
  const list = content.appendChild(document.createElement("ul"));
  const item = list.appendChild(document.createElement("li"));
  item.append("長い本文");
  const tail = item.appendChild(document.createElement("strong"));
  panel.scrollTop = 200;
  let height = 600;
  for (const element of [list, item])
    vi.spyOn(element, "getBoundingClientRect").mockImplementation(
      () => new DOMRect(0, -panel.scrollTop, 100, height),
    );
  vi.spyOn(tail, "getBoundingClientRect").mockImplementation(
    () => new DOMRect(0, height - panel.scrollTop - 20, 100, 20),
  );
  const restore = captureMarkdownReadingPosition(panel);
  height = 1200;
  restore?.();
  expect(panel.scrollTop).toBe(400);
});

it("図の下に開いた Mermaid ソースは図の高さに影響されず同じ位置を保つ", () => {
  const panel = document.body.appendChild(document.createElement("section"));
  const content = panel.appendChild(document.createElement("div"));
  content.className = "markdown-preview-content";
  const diagram = content.appendChild(document.createElement("div"));
  const code = diagram.appendChild(document.createElement("pre"));
  panel.scrollTop = 1200;
  let codeHeight = 800;
  vi.spyOn(diagram, "getBoundingClientRect").mockImplementation(
    () => new DOMRect(0, -panel.scrollTop, 100, 1000 + codeHeight),
  );
  vi.spyOn(code, "getBoundingClientRect").mockImplementation(
    () => new DOMRect(0, 1000 - panel.scrollTop, 100, codeHeight),
  );
  const restore = captureMarkdownReadingPosition(panel);
  codeHeight = 400;
  restore?.();
  expect(panel.scrollTop).toBe(1100);
});
