// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { MarkdownPreview, type MarkdownBlock } from "./MarkdownPreview.tsx";

afterEach(cleanup);

it("描画した見出しを原稿の行番号に対応付ける", () => {
  const onBlocks = vi.fn();
  render(<MarkdownPreview text={"\n## 見出し"} onBlocks={onBlocks} />);

  expect(onBlocks).toHaveBeenLastCalledWith([
    { line: 2, element: screen.getByRole("heading", { name: "見出し" }) },
  ]);
});

it("CRLF の原稿で、引用全体と続く見出しをそれぞれの開始行に対応付ける", () => {
  const onBlocks = vi.fn();
  render(
    <MarkdownPreview
      text={"> ## 引用内\r\n> 本文\r\n\r\n## 引用の後"}
      onBlocks={onBlocks}
    />,
  );

  expect(onBlocks).toHaveBeenLastCalledWith([
    { line: 1, element: screen.getByText("引用内").closest("blockquote") },
    { line: 4, element: screen.getByRole("heading", { name: "引用の後" }) },
  ]);
});

it("非表示の見出し、コメント、参照定義、HTML 内の独自行属性には対応付けない", () => {
  const onBlocks = vi.fn();
  render(
    <MarkdownPreview
      text={[
        "<!-- コメント -->",
        "",
        "[参照]: https://example.com",
        "",
        '<div hidden data-markdown-block="handwritten">',
        "",
        "## 非表示",
        "",
        "</div>",
        "",
        "## 表示",
      ].join("\n")}
      onBlocks={onBlocks}
    />,
  );

  expect(onBlocks).toHaveBeenLastCalledWith([
    { line: 11, element: screen.getByRole("heading", { name: "表示" }) },
  ]);
});

it("表と Mermaid の表示枠をそれぞれの原稿の開始行に対応付ける", () => {
  const onBlocks = vi.fn<(blocks: MarkdownBlock[]) => void>();
  render(
    <MarkdownPreview
      text={[
        "| 名前 |",
        "| --- |",
        "| 値 |",
        "",
        "```mermaid",
        "flowchart LR",
        "  A --> B",
        "```",
      ].join("\n")}
      onBlocks={onBlocks}
    />,
  );

  const blocks = onBlocks.mock.lastCall?.[0];
  expect(blocks?.map(({ line }) => line)).toEqual([1, 5]);
  expect(blocks?.[0].element).toBe(screen.getByRole("table"));
  const fenceButton = screen.getByRole("button", {
    name: "Mermaid の図を表示",
  });
  expect(blocks?.[1].element.contains(fenceButton)).toBe(true);
});

it("段落、リスト、水平線、コードを原稿の開始行に対応付ける", () => {
  const onBlocks = vi.fn<(blocks: MarkdownBlock[]) => void>();
  render(
    <MarkdownPreview
      text={"本文\n\n- 項目\n\n---\n\n```sh\nprintf\n```"}
      onBlocks={onBlocks}
    />,
  );

  expect(onBlocks.mock.lastCall?.[0]).toEqual([
    { line: 1, element: screen.getByText("本文") },
    { line: 3, element: screen.getByRole("list") },
    { line: 5, element: screen.getByRole("separator") },
    { line: 7, element: screen.getByText("printf").closest("pre") },
  ]);
});

it.each([
  [30, 0],
  [190, 190],
  [-100, -100],
])(
  "直前の図が閉じて次の図が上端から%dpxにあるとき、表示に必要な分だけ移動する",
  (offset, delta) => {
    const onBlocks = vi.fn<(blocks: MarkdownBlock[]) => void>();
    const source = "```mermaid\nflowchart TD\nA --> B\n```";
    render(
      <section aria-label="表示" className="document-preview">
        <MarkdownPreview text={source} onBlocks={onBlocks} />
      </section>,
    );
    const panel = screen.getByRole("region", { name: "表示" });
    Object.defineProperty(panel, "clientHeight", { value: 240 });
    panel.scrollTop = 500;
    const target = onBlocks.mock.calls[0][0][0].element;
    vi.spyOn(target, "getBoundingClientRect").mockReturnValue(
      new DOMRect(0, offset, 100, 80),
    );
    fireEvent.click(screen.getByRole("button", { name: "Mermaid の図を表示" }));
    expect(panel.scrollTop).toBe(500 + delta);
  },
);

it.each([false, true])(
  "引用や入れ子のタスクの完了状態を本文と一緒に読める（原稿位置の追跡 %s）",
  (track) => {
    const text = [
      "- [x] 確認済み",
      "  - [ ] 作業中",
      "",
      "> 1. [X] 送信済み",
      ">",
      ">    追記",
      "",
      "- 通常の項目",
      "- `[x]` 記法の例",
      "",
      '<input type="checkbox" checked>',
    ].join("\n");
    const { container } = render(
      <MarkdownPreview text={text} onBlocks={track ? vi.fn() : undefined} />,
    );
    const markers = screen.getAllByRole("img");
    expect(
      markers.map((marker) => [
        marker.getAttribute("aria-label"),
        marker.textContent,
        marker.nextSibling?.textContent,
      ]),
    ).toEqual([
      ["完了", "☑", " 確認済み"],
      ["未完了", "☐", " 作業中"],
      ["完了", "☑", " 送信済み"],
    ]);
    expect(container.querySelector("input")).toBeNull();
    expect(screen.getByText("[x]").tagName).toBe("CODE");
  },
);
