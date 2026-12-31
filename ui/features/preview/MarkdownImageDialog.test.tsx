// @vitest-environment jsdom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import { StrictMode, useState } from "react";
import { deferred } from "../../../test/deferred.ts";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { MarkdownImageDialog } from "./MarkdownImageDialog.tsx";

const imageUrl =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";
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
  Reflect.deleteProperty(HTMLDialogElement.prototype, "showModal");
  Reflect.deleteProperty(HTMLDialogElement.prototype, "close");
  vi.unstubAllGlobals();
});
const selected = {
  session: "担当セッション",
  path: "docs/images/構成 図.png",
  alt: "エディターの構成図",
  title: "変更後",
  close: vi.fn(),
};

it("選んだ作業ツリーの画像を読み込み、パスと代替テキスト、タイトルを表示する", async () => {
  invoke.mockResolvedValue(imageUrl);
  render(<MarkdownImageDialog {...selected} />);

  const dialog = within(
    screen.getByRole("dialog", { name: "Markdown の画像" }),
  );
  expect(invoke.mock.calls).toEqual([
    ["image", selected.session, selected.path],
  ]);
  expect(dialog.getByText(selected.path)).toBeTruthy();
  expect(dialog.getByText(selected.alt)).toBeTruthy();
  expect(dialog.getByText(selected.title)).toBeTruthy();
  const image = await dialog.findByRole("img", { name: selected.alt });
  expect(image.getAttribute("src")).toBe(imageUrl);
});

it("外部 URL が返っても表示せず、再試行した画像だけを表示する", async () => {
  invoke
    .mockResolvedValueOnce("https://example.invalid/chart.png")
    .mockResolvedValueOnce(imageUrl);
  render(<MarkdownImageDialog {...selected} />);

  expect(await screen.findByRole("alert")).toBeTruthy();
  expect(screen.queryByRole("img")).toBeNull();
  const retry = screen.getByRole("button", { name: "再試行" });
  retry.focus();
  fireEvent.click(retry);
  expect(document.activeElement).toBe(
    screen.getByRole("button", { name: "画像を閉じる" }),
  );
  const image = await screen.findByRole("img", { name: selected.alt });
  expect(image.getAttribute("src")).toBe(imageUrl);
  expect(invoke.mock.calls).toEqual([
    ["image", selected.session, selected.path],
    ["image", selected.session, selected.path],
  ]);
});

it("ファイルの読み込みと画像のデコードに失敗したら、同じ画像を再試行できる", async () => {
  invoke
    .mockRejectedValueOnce(new Error("読み込み失敗"))
    .mockResolvedValueOnce("data:image/png;base64,broken")
    .mockResolvedValueOnce(imageUrl);
  render(<MarkdownImageDialog {...selected} />);

  expect(await screen.findByRole("alert")).toBeTruthy();
  expect(screen.queryByRole("img")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "再試行" }));
  const broken = await screen.findByRole("img", { name: selected.alt });
  fireEvent.error(broken);
  expect(screen.getByRole("alert")).toBeTruthy();
  expect(screen.queryByRole("img")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "再試行" }));

  const image = await screen.findByRole("img", { name: selected.alt });
  expect(image.getAttribute("src")).toBe(imageUrl);
  expect(invoke).toHaveBeenCalledTimes(3);
});

it("読み込み途中で閉じるとフォーカスが戻り、開き直した画像に最初の応答を使わない", async () => {
  const previous = deferred<string>();
  const latest = deferred<string>();
  invoke
    .mockReturnValueOnce(previous.promise)
    .mockReturnValueOnce(latest.promise);
  function Preview() {
    const [open, setOpen] = useState(false);
    return (
      <>
        <button type="button" onClick={() => setOpen(true)}>
          画像を表示
        </button>
        {open && (
          <MarkdownImageDialog {...selected} close={() => setOpen(false)} />
        )}
      </>
    );
  }
  render(<Preview />);
  const trigger = screen.getByRole("button", { name: "画像を表示" });
  trigger.focus();
  fireEvent.click(trigger);
  const close = screen.getByRole("button", { name: "画像を閉じる" });
  expect(document.activeElement).toBe(close);
  expect(screen.getByRole("status").textContent).toBe("画像を読み込み中…");
  fireEvent.click(close);
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(document.activeElement).toBe(trigger);
  fireEvent.click(trigger);
  await act(() => previous.resolve(imageUrl));
  expect(screen.queryByRole("img")).toBeNull();
  expect(screen.getByRole("status").textContent).toBe("画像を読み込み中…");
  await act(() => latest.resolve(imageUrl));
  expect(screen.getByRole("img", { name: selected.alt })).toBeTruthy();
  expect(invoke).toHaveBeenCalledTimes(2);
});

it("同じパスの画像でもセッション切替後には以前の画像を表示しない", async () => {
  const latest = deferred<string>();
  invoke.mockResolvedValueOnce(imageUrl).mockReturnValueOnce(latest.promise);
  const { rerender } = render(<MarkdownImageDialog {...selected} />);
  expect(await screen.findByRole("img", { name: selected.alt })).toBeTruthy();

  rerender(<MarkdownImageDialog {...selected} session="別セッション" />);
  expect(screen.queryByRole("img")).toBeNull();
  expect(invoke).toHaveBeenLastCalledWith(
    "image",
    "別セッション",
    selected.path,
  );
  await act(() => latest.resolve(imageUrl));
  expect(screen.getByRole("img", { name: selected.alt })).toBeTruthy();
});

it("読み込みをやり直した後に古い要求が失敗しても表示中の画像を保つ", async () => {
  const old = deferred<string>();
  invoke.mockReturnValueOnce(old.promise).mockResolvedValueOnce(imageUrl);
  render(
    <StrictMode>
      <MarkdownImageDialog {...selected} />
    </StrictMode>,
  );
  await screen.findByRole("img", { name: selected.alt });
  await act(async () => {
    old.resolve("invalid");
    await old.promise;
  });
  expect(screen.getByRole("img", { name: selected.alt })).toBeTruthy();
  expect(screen.queryByRole("alert")).toBeNull();
});
