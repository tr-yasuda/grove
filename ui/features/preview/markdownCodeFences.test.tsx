// @vitest-environment jsdom
import { displayCodeColors } from "./markdownCodeFences.ts";
import { deferred } from "../../../test/deferred.ts";
import { cleanup, render, waitFor } from "@testing-library/react";
import { beforeEach, it, expect, vi, afterEach } from "vitest";
import { MarkdownPreview } from "./MarkdownPreview.tsx";
const color = vi.hoisted(() => ({
  parse: vi.fn(),
  apply: vi.fn(),
  clear: vi.fn(),
}));
vi.mock("./markdownCodeTokens.ts", () => ({
  codeLanguage: (info: string) => (info === "js" ? "grove-js" : undefined),
  codeSpans: color.parse,
}));
vi.mock("./markdownCodeHighlights.ts", () => ({
  highlightMarkdownCode: color.apply,
}));
const spans = [{ from: 0, to: 5, color: "keyword" }];
beforeEach(() => {
  vi.stubGlobal("Highlight", class {});
  vi.stubGlobal("StaticRange", class {});
  vi.stubGlobal("CSS", { highlights: new Map() });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.resetAllMocks();
});
it("言語付きのフェンスだけを着色し、原稿の差し替えで範囲を解放する", async () => {
  color.parse.mockResolvedValue(spans);
  color.apply.mockReturnValue(color.clear);
  const { container, rerender } = render(
    <MarkdownPreview
      text={
        '~~~js\nconst a = "<>&";\n~~~\n\n~~~other\nplain\n~~~\n\n<pre><code data-grove-code="0">raw</code></pre>'
      }
    />,
  );
  await waitFor(() => expect(color.apply).toHaveBeenCalledTimes(1));
  const code = container.querySelector("pre code")!;
  expect(container.querySelector("[data-grove-code]")).toBeNull();
  expect(code.textContent).toBe('const a = "<>&";\n');
  expect(color.apply).toHaveBeenCalledWith(code.firstChild, spans);
  expect(color.parse).toHaveBeenCalledTimes(1);
  rerender(<MarkdownPreview text="本文" />);
  expect(color.clear).toHaveBeenCalledTimes(1);
});
it("前の原稿の色が遅れて届いても適用しない", async () => {
  const pending = deferred<typeof spans>();
  color.parse.mockReturnValue(pending.promise);
  const { rerender } = render(
    <MarkdownPreview text={"~~~js\nconst x=1;\n~~~"} />,
  );
  await waitFor(() => expect(color.parse).toHaveBeenCalledTimes(1));
  rerender(<MarkdownPreview text="別の原稿" />);
  expect(color.parse.mock.calls[0][3].aborted).toBe(true);
  pending.resolve(spans);
  await pending.promise;
  expect(color.apply).not.toHaveBeenCalled();
});
it("解析できない例を単色のまま残し、続く例を着色する", async () => {
  color.parse
    .mockRejectedValueOnce(Error("grammar"))
    .mockResolvedValueOnce([])
    .mockResolvedValueOnce(spans);
  color.apply.mockReturnValue(color.clear);
  const { container } = render(
    <MarkdownPreview
      text={["first", "empty", "const c = 1;"]
        .map((line) => "~~~js\n" + line + "\n~~~")
        .join("\n\n")}
    />,
  );
  await waitFor(() => expect(color.apply).toHaveBeenCalledTimes(1));
  const blocks = container.querySelectorAll("code");
  expect([...blocks].map((c) => c.textContent)).toEqual([
    "first\n",
    "empty\n",
    "const c = 1;\n",
  ]);
  expect(color.apply).toHaveBeenCalledWith(blocks[2].firstChild, spans);
});
it("長すぎる行を飛ばして、次の例の色範囲だけを作る", async () => {
  color.parse.mockResolvedValue(spans);
  color.apply.mockReturnValue(color.clear);
  const { container } = render(
    <MarkdownPreview
      text={"~~~js\n" + "x".repeat(2049) + "\n~~~\n~~~js\nconst a = 1;\n~~~"}
    />,
  );
  await waitFor(() => expect(color.apply).toHaveBeenCalledTimes(1));
  expect(color.parse).toHaveBeenCalledTimes(1);
  expect(container.querySelector("code")?.textContent).toHaveLength(2050);
  expect(color.apply).toHaveBeenCalledWith(
    container.querySelectorAll("code")[1].firstChild,
    spans,
  );
});
it("複数の例で合計32,768 UTF-16コード単位まで解析し、超過した例の本文も残す", async () => {
  color.parse.mockResolvedValue(spans);
  color.apply.mockReturnValue(color.clear);
  const first = ("🟢".repeat(511) + "x\n").repeat(16);
  const second = ("y".repeat(1023) + "\n").repeat(16);
  const third = "const a = 1;\n";
  const { container } = render(
    <MarkdownPreview
      text={[first, second, third]
        .map((block) => "~~~js\n" + block + "~~~")
        .join("\n\n")}
    />,
  );
  const blocks = [...container.querySelectorAll("pre > code")];
  expect(blocks.map((block) => block.textContent)).toEqual([
    first,
    second,
    third,
  ]);
  await waitFor(() =>
    expect(color.apply).toHaveBeenCalledWith(blocks[1].firstChild, spans),
  );
  expect(color.apply).toHaveBeenCalledWith(blocks[0].firstChild, spans);
  expect(color.apply).toHaveBeenCalledTimes(2);
  expect(color.parse).toHaveBeenCalledTimes(2);
});
it("未対応環境では解析を始めない", () => {
  vi.stubGlobal("Highlight", undefined);
  const { container } = render(
    <MarkdownPreview text={"~~~js\nconst a = 1;\n~~~"} />,
  );
  expect(container.querySelector("code")?.textContent).toBe("const a = 1;\n");
  expect(color.parse).not.toHaveBeenCalled();
});
it("範囲を使い切ったら残りの例も読めるまま解析を終える", async () => {
  color.parse.mockResolvedValue(Array(4096).fill(spans[0]));
  color.apply.mockReturnValue(color.clear);
  const { container } = render(
    <MarkdownPreview text={"~~~js\nfirst\n~~~\n~~~js\nsecond\n~~~"} />,
  );
  await waitFor(() => expect(color.apply).toHaveBeenCalledTimes(1));
  expect(container.querySelectorAll("code")).toHaveLength(2);
  expect(color.parse).toHaveBeenCalledTimes(1);
});
it("対応する先頭48例まで解析し、49番目の本文も残す", async () => {
  color.parse.mockResolvedValue([]);
  const { container } = render(
    <MarkdownPreview
      text={Array.from(
        { length: 49 },
        (_, index) => "~~~js\n" + index + "\n~~~",
      ).join("\n")}
    />,
  );
  await waitFor(() => expect(color.parse).toHaveBeenCalledTimes(48));
  expect(container.querySelectorAll("code")[48].textContent).toBe("48\n");
});
it("未対応の言語が先にあっても対応言語の表示枠を使わない", async () => {
  color.parse.mockResolvedValue(spans);
  color.apply.mockReturnValue(color.clear);
  render(
    <MarkdownPreview
      text={"~~~unknown\nplain\n~~~\n".repeat(48) + "~~~js\nconst a=1;\n~~~"}
    />,
  );
  await waitFor(() => expect(color.apply).toHaveBeenCalledTimes(1));
});
it("原稿の要素を残したまま色分けを中止しても、後から着色しない", async () => {
  const node = document.createTextNode("const a=1;");
  document.body.append(node);
  const pending = deferred<typeof spans>();
  color.parse.mockReturnValue(pending.promise);
  try {
    const stop = displayCodeColors([{ node, language: "grove-js" }]);
    stop();
    pending.resolve(spans);
    await pending.promise;
    expect(color.apply).not.toHaveBeenCalled();
  } finally {
    node.remove();
  }
});
