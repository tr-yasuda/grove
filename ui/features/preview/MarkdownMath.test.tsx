// @vitest-environment jsdom
import { deferred } from "../../../test/deferred.ts";
import { cleanup, render, waitFor, act } from "@testing-library/react";
import { afterEach, it, vi, expect } from "vitest";
import { MarkdownPreview } from "./MarkdownPreview.tsx";
import { renderMath } from "./renderMath.ts";

vi.mock("./renderMath.ts", () => ({ renderMath: vi.fn() }));
const root =
  '<math xmlns="http://www.w3.org/1998/Math/MathML"><msqrt><mn>2</mn></msqrt></math>';
afterEach(() => {
  cleanup();
  vi.resetAllMocks();
});

it.each([false, true])(
  "原稿と拡張の数式を表示し、未対応の式は原文で読める（同期 %s）",
  async (track) => {
    vi.mocked(renderMath).mockResolvedValue([root, null]);
    const { container } = render(
      <MarkdownPreview
        text={String.raw`長さ $\sqrt{2}$ と $\unknown$。`}
        onBlocks={track ? vi.fn() : undefined}
      />,
    );
    await waitFor(() =>
      expect(container.querySelector("msqrt")?.textContent).toBe("2"),
    );
    expect(container.textContent).toContain("$\\unknown$");
    expect(renderMath).toHaveBeenCalledTimes(1);
  },
);

it("数式の原文やコードにある HTML を画面要素に変えず、式に見せた属性を無視する", async () => {
  vi.mocked(renderMath).mockRejectedValue(new Error("timeout"));
  const { container } = render(
    <MarkdownPreview
      text={
        '$<b>x</b>$ と `$code$`\n\n<span data-markdown-formula="1">手書き</span>'
      }
    />,
  );
  await waitFor(() => expect(renderMath).toHaveBeenCalledTimes(1));
  expect(vi.mocked(renderMath).mock.calls[0][0]).toEqual([
    { tex: "<b>x</b>", display: false },
  ]);
  expect(container.querySelector("b")).toBeNull();
  expect(container.textContent).toContain("$<b>x</b>$");
  expect(container.textContent).toContain("手書き");
});

it("表示していた式の変換中に原稿が古くなったら停止し、遅れた結果を戻さない", async () => {
  const pending = deferred<(string | null)[]>();
  vi.mocked(renderMath).mockReturnValue(pending.promise);
  const { container, rerender } = render(<MarkdownPreview text="$x$" />);
  expect(renderMath).toHaveBeenCalledOnce();
  const signal = vi.mocked(renderMath).mock.calls[0][1];
  rerender(<MarkdownPreview text="$x$" stale />);
  expect(signal.aborted).toBe(true);
  await act(async () => {
    pending.resolve([root]);
    await pending.promise;
  });
  expect(container.querySelector("p")?.textContent).toBe("$x$");
  expect(container.querySelector("math")).toBeNull();
});

it("長すぎる式を原文で残し、金額を誤って変換せず次の式を読める", async () => {
  const long = "a".repeat(4097);
  vi.mocked(renderMath).mockResolvedValue([root]);
  const { container } = render(
    <MarkdownPreview text={`$${long}$、$5 と $10、$x$`} />,
  );
  await waitFor(() => expect(container.querySelector("math")).not.toBeNull());
  expect(vi.mocked(renderMath).mock.calls[0][0]).toEqual([
    { tex: "x", display: false },
  ]);
  expect(container.textContent).toContain(`$${long}$、$5 と $10`);
});

it("数式が128個を超えても、続きは原文で読み、途中で閉じたら次の描画を取り消す", async () => {
  const frame = vi.spyOn(window, "requestAnimationFrame");
  const cancel = vi.spyOn(window, "cancelAnimationFrame");
  try {
    vi.mocked(renderMath).mockResolvedValue(Array(128).fill(root));
    const { container, unmount } = render(
      <MarkdownPreview text={"$x$ ".repeat(128) + "$last$"} />,
    );
    await act(async () => {
      await Promise.resolve();
    });
    expect(vi.mocked(renderMath).mock.calls[0][0]).toHaveLength(128);
    expect(container.textContent).toContain("$last$");
    expect(container.querySelectorAll("math")).toHaveLength(16);
    expect(frame).toHaveBeenCalled();
    unmount();
    expect(cancel).toHaveBeenCalledWith(frame.mock.results.at(-1)?.value);
  } finally {
    frame.mockRestore();
    cancel.mockRestore();
  }
});

it("複数行の式が入力上限を超えても改行を残す", () => {
  const text = "$$\n" + "a".repeat(4097) + "\n$$";
  const { container } = render(<MarkdownPreview text={text} />);
  expect(renderMath).not.toHaveBeenCalled();
  expect(container.querySelector("pre")?.textContent).toBe(text);
});

it("独立行の式を変換できない場合も改行して原文を表示する", async () => {
  vi.mocked(renderMath).mockResolvedValue([null]);
  const { container } = render(<MarkdownPreview text={"$$\nx\n$$"} />);
  await act(async () => {
    await Promise.resolve();
  });
  expect(container.querySelector(".whitespace-pre-wrap")?.textContent).toBe(
    "$$\nx\n$$",
  );
});
