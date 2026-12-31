// @vitest-environment jsdom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { deferred } from "../../../test/deferred.ts";
import { MarkdownPreview } from "./MarkdownPreview.tsx";
const source = { session: "a", path: "docs/start.md" };
const text = '[![詳細図](../chart.png "説明")](steps.md)';
const invoke = vi.fn();
beforeEach(() => {
  invoke.mockReset();
  vi.stubGlobal("grove", { invoke });
  HTMLDialogElement.prototype.showModal = function () {
    this.open = true;
  };
  HTMLDialogElement.prototype.close = function () {
    this.open = false;
  };
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  Reflect.deleteProperty(HTMLDialogElement.prototype, "showModal");
  Reflect.deleteProperty(HTMLDialogElement.prototype, "close");
});
it("リンクの移動先と画像の読込先を区別し、移動時には画像を取得しない", () => {
  const open = vi.fn();
  render(
    <div className="document-preview">
      <MarkdownPreview
        text={text}
        imageSource={source}
        fileLinks={{ path: source.path, open, cancel: vi.fn() }}
      />
    </div>,
  );
  const link = screen.getByRole("link", { name: "詳細図" });
  const show = screen.getByRole("button", { name: /画像を表示/ });
  expect(link.contains(show)).toBe(false);
  fireEvent.click(link);
  expect(open).toHaveBeenCalledWith("docs/steps.md", undefined);
  expect(invoke).not.toHaveBeenCalled();
});
it.each(["セッション", "原稿", "更新待ち"])(
  "%s の変更で前の画像を閉じ遅れた応答を捨てる",
  async (change) => {
    const pending = deferred<string>();
    invoke.mockReturnValue(pending.promise);
    const { rerender } = render(
      <MarkdownPreview text={text} imageSource={source} />,
    );
    fireEvent.click(screen.getByRole("button", { name: /画像を表示/ }));
    expect(invoke).toHaveBeenCalledExactlyOnceWith("image", "a", "chart.png");
    rerender(
      <MarkdownPreview
        text={change === "原稿" ? "次" : text}
        imageSource={
          change === "セッション" ? { ...source, session: "b" } : source
        }
        stale={change === "更新待ち"}
      />,
    );
    await act(async () => {
      pending.resolve("data:image/png;base64,AAAA");
      await pending.promise;
    });
    expect(invoke).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.queryByRole("img")).toBeNull();
  },
);
it("画像を読む作業先がない場合は画像ボタンを付けない", () => {
  render(<MarkdownPreview text={text} />);
  expect(screen.queryByRole("button")).toBeNull();
  expect(invoke).not.toHaveBeenCalled();
});
it("閉じてから再び開くと同じパスの画像を読み直す", () => {
  invoke.mockReturnValue(deferred<string>().promise);
  render(<MarkdownPreview text="![地図](map.png)" imageSource={source} />);
  const button = screen.getByRole("button", { name: /画像を表示/ });
  button.focus();
  fireEvent.click(button);
  fireEvent.click(screen.getByRole("button", { name: "画像を閉じる" }));
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(document.activeElement).toBe(button);
  fireEvent.click(button);
  expect(invoke.mock.calls).toEqual([
    ["image", "a", "docs/map.png"],
    ["image", "a", "docs/map.png"],
  ]);
});
it("表示枠が無効な間は画像を読み出さない", () => {
  const { container } = render(
    <MarkdownPreview text="![](image.png)" imageSource={source} />,
  );
  const button = screen.getByRole("button", { name: /image\.png/ });
  container.setAttribute("inert", "");
  fireEvent.click(button);
  expect(invoke).not.toHaveBeenCalled();
});
it("表示中の本文が更新を待っている間に画像を開けない", () => {
  render(<MarkdownPreview stale text={text} imageSource={source} />);
  const button = screen.getByRole("button", { name: /画像を表示/ });
  expect(button.matches(":disabled")).toBe(true);
  fireEvent.click(button);
  expect(invoke).not.toHaveBeenCalled();
});
it("HTML のラベルをクリックしても画像を開かず、ボタン名は画像から決まる", () => {
  render(
    <MarkdownPreview
      imageSource={source}
      text={"<label><span>挿絵の説明</span> ![図](image.png)</label>"}
    />,
  );
  fireEvent.click(screen.getByText("挿絵の説明"));
  expect(invoke).not.toHaveBeenCalled();
  expect(screen.getByRole("button", { name: /画像を表示.*図/ })).toBeTruthy();
});
it("サムネイルとリンク先の画像を区別し、テキストエディターに画像を渡さない", () => {
  const open = vi.fn();
  invoke.mockReturnValue(deferred<string>().promise);
  render(
    <div className="document-preview">
      <MarkdownPreview
        text='[![図](thumb.png)](../full.png "詳細")'
        imageSource={source}
        fileLinks={{ path: source.path, open, cancel: vi.fn() }}
      />
    </div>,
  );
  expect(screen.queryByRole("link")).toBeNull();
  expect(screen.getByRole("button", { name: /thumb\.png/ })).toBeTruthy();
  fireEvent.click(
    screen.getByRole("button", { name: /リンク先の画像を表示.*full\.png/ }),
  );
  expect(invoke).toHaveBeenCalledExactlyOnceWith("image", "a", "full.png");
  expect(open).not.toHaveBeenCalled();
});
it("読み上げない指定の配下にはフォーカスできる画像操作を置かない", () => {
  const { container } = render(
    <MarkdownPreview
      text='<span aria-hidden="TRUE">![装飾](hidden.png)</span>'
      imageSource={source}
    />,
  );
  expect(container.querySelector("button")).toBeNull();
});
