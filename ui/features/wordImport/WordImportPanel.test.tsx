// @vitest-environment jsdom
import { act, cleanup, render, screen } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { afterEach, expect, test, vi } from "vitest";
import { deferred } from "../../../test/deferred.ts";
import { Palette } from "../search/Palette.tsx";
import { shortcuts } from "../settings/keyboard.ts";
import { WordImportPanel } from "./WordImportPanel.tsx";
import { WordImportError } from "./importWord.ts";

const { importWord } = vi.hoisted(() => ({ importWord: vi.fn() }));
vi.mock("./importWord.ts", async (original) => ({
  ...(await original<typeof import("./importWord.ts")>()),
  importWord,
}));

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  importWord.mockReset();
});

test("選んだ Word ファイルの変換結果を確認して同じ本文を Markdown として保存する", async () => {
  const markdown = "# 会議メモ\n\n次回の予定\n";
  importWord.mockResolvedValue({ markdown, warnings: false });
  const createObjectURL = vi
    .spyOn(URL, "createObjectURL")
    .mockReturnValue("blob:report");
  vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {});
  let download: string | undefined;
  const click = vi
    .spyOn(HTMLAnchorElement.prototype, "click")
    .mockImplementation(function (this: HTMLAnchorElement) {
      download = this.download;
    });

  render(<WordImportPanel close={vi.fn()} />);
  const user = userEvent.setup();
  const file = new File(["Word"], "会議メモ.DOCX", {
    type: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  });
  await user.upload(screen.getByLabelText("Word ファイル"), file);

  const preview = await screen.findByRole<HTMLTextAreaElement>("textbox", {
    name: "変換結果（Markdown）",
  });
  expect(preview.value).toBe(markdown);
  expect(preview.readOnly).toBe(true);
  expect(importWord).toHaveBeenCalledWith(file, expect.any(AbortSignal));
  expect(click).not.toHaveBeenCalled();
  await user.click(
    screen.getByRole("button", { name: "Markdown をダウンロード" }),
  );
  expect(download).toBe("会議メモ.md");

  const blob = createObjectURL.mock.calls[0][0];
  if (!(blob instanceof Blob)) throw new Error("Markdown の Blob がありません");
  expect(blob.type).toBe("text/markdown;charset=utf-8");
  const content = await new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = reject;
    reader.readAsText(blob);
  });
  expect(content).toBe(markdown);
});

test("セッションがない状態でコマンドを絞り込み、Enter で選べる", async () => {
  const select = vi.fn();
  render(
    <Palette
      mode="Commands"
      sessions={[]}
      bindings={shortcuts}
      select={select}
    />,
  );
  const user = userEvent.setup();
  const field = screen.getByRole("combobox", { name: "コマンドパレット" });
  await user.type(field, "Word を Markdown に変換");
  expect(
    screen.getByRole("option", { name: /Word を Markdown に変換/ }),
  ).toBeDefined();
  await user.keyboard("{Enter}");
  expect(select).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({
      type: "Command",
      label: "Import Word as Markdown",
    }),
  );
});

test("別のファイルを選ぶと変換を中止し、後から届いた以前の結果を表示しない", async () => {
  const previous = deferred<{ markdown: string; warnings: boolean }>();
  const newest = deferred<{ markdown: string; warnings: boolean }>();
  importWord
    .mockResolvedValueOnce({ markdown: "前回の本文", warnings: false })
    .mockReturnValueOnce(previous.promise)
    .mockReturnValueOnce(newest.promise);

  render(<WordImportPanel close={vi.fn()} />);
  const user = userEvent.setup();
  const field = screen.getByLabelText("Word ファイル");
  await user.upload(field, new File([], "前回の文書.docx"));
  expect(
    await screen.findByRole("button", { name: "Markdown をダウンロード" }),
  ).toBeDefined();
  await user.upload(field, new File([], "古い文書.docx"));
  expect(screen.queryByRole("textbox")).toBeNull();
  expect(
    screen.queryByRole("button", { name: "Markdown をダウンロード" }),
  ).toBeNull();
  const previousSignal: AbortSignal = importWord.mock.calls[1][1];
  await user.upload(field, new File([], "新しい文書.docx"));
  expect(previousSignal.aborted).toBe(true);
  expect(
    screen.queryByRole("button", { name: "Markdown をダウンロード" }),
  ).toBeNull();
  expect(screen.getByRole("status").textContent).toContain("新しい文書.docx");

  await act(() => newest.resolve({ markdown: "新しい本文", warnings: false }));
  await act(() => previous.resolve({ markdown: "古い本文", warnings: false }));
  expect(
    screen.getByRole<HTMLTextAreaElement>("textbox", {
      name: "変換結果（Markdown）",
    }).value,
  ).toBe("新しい本文");
});

test("変換中に閉じると変換を中止し、開き直したときに以前の結果を表示しない", async () => {
  const pending = deferred<{ markdown: string; warnings: boolean }>();
  importWord.mockReturnValue(pending.promise);

  const user = userEvent.setup();
  const firstView = render(
    <WordImportPanel close={() => firstView.unmount()} />,
  );
  await user.upload(
    screen.getByLabelText("Word ファイル"),
    new File([], "中止する文書.docx"),
  );
  const signal: AbortSignal = importWord.mock.calls[0][1];
  await user.click(screen.getByRole("button", { name: "閉じる" }));
  expect(signal.aborted).toBe(true);

  render(<WordImportPanel close={vi.fn()} />);
  await act(() =>
    pending.resolve({ markdown: "中止した本文", warnings: false }),
  );
  expect(screen.queryByRole("textbox")).toBeNull();
  expect(
    screen.queryByRole("button", { name: "Markdown をダウンロード" }),
  ).toBeNull();
});

test("8 MiB を超えたときは対処を案内し、同じファイルを選び直すと再変換できる", async () => {
  importWord
    .mockRejectedValueOnce(new WordImportError("size"))
    .mockResolvedValueOnce({ markdown: "縮めた文書の本文", warnings: false });

  render(<WordImportPanel close={vi.fn()} />);
  const user = userEvent.setup();
  const field = screen.getByLabelText("Word ファイル");
  const file = new File([], "作業メモ.docx");
  await user.upload(field, file);
  expect((await screen.findByRole("alert")).textContent).toContain(
    "8 MiB 以下の .docx",
  );
  expect(
    screen.queryByRole("button", { name: "Markdown をダウンロード" }),
  ).toBeNull();

  await user.upload(field, file);
  expect(
    (
      await screen.findByRole<HTMLTextAreaElement>("textbox", {
        name: "変換結果（Markdown）",
      })
    ).value,
  ).toBe("縮めた文書の本文");
  expect(screen.queryByRole("alert")).toBeNull();
});

test("ファイル選択画面でフィルターを外しても .doc は変換せず選び直しを案内する", async () => {
  importWord.mockRejectedValue(new WordImportError("invalid"));
  render(<WordImportPanel close={vi.fn()} />);
  const user = userEvent.setup({ applyAccept: false });
  await user.upload(
    screen.getByLabelText("Word ファイル"),
    new File([], "旧形式.doc"),
  );
  expect((await screen.findByRole("alert")).textContent).toContain(
    "Word で .docx 形式で保存",
  );
  expect(importWord).not.toHaveBeenCalled();
});

test("内容が省略された場合も結果を見せて原文との照合を促す", async () => {
  importWord.mockResolvedValue({ markdown: "本文", warnings: true });
  render(<WordImportPanel close={vi.fn()} />);
  const user = userEvent.setup();
  await user.upload(
    screen.getByLabelText("Word ファイル"),
    new File([], "作業メモ.docx"),
  );

  expect(
    await screen.findByText(/一部の内容を省略または簡略化しました/),
  ).toBeDefined();
  expect(screen.getByText(/元の Word 文書と照合/)).toBeDefined();
  expect(
    screen.getByRole("textbox", { name: "変換結果（Markdown）" }),
  ).toBeDefined();
});

test("ダウンロードを開始できなくてもプレビューが残り、再試行できる", async () => {
  importWord.mockResolvedValue({ markdown: "確認した本文", warnings: false });
  vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {});
  vi.spyOn(URL, "createObjectURL")
    .mockReturnValue("blob:report")
    .mockImplementationOnce(() => {
      throw new Error("ダウンロードを開始できませんでした");
    });
  const click = vi
    .spyOn(HTMLAnchorElement.prototype, "click")
    .mockImplementation(() => {});

  render(<WordImportPanel close={vi.fn()} />);
  const user = userEvent.setup();
  await user.upload(
    screen.getByLabelText("Word ファイル"),
    new File([], "作業メモ.docx"),
  );
  const download = await screen.findByRole("button", {
    name: "Markdown をダウンロード",
  });
  await user.click(download);
  expect(screen.getByRole("alert").textContent).toContain(
    "ダウンロードを開始できませんでした",
  );
  expect(
    screen.getByRole<HTMLTextAreaElement>("textbox", {
      name: "変換結果（Markdown）",
    }).value,
  ).toBe("確認した本文");

  await user.click(download);
  expect(click).toHaveBeenCalledOnce();
  expect(screen.queryByRole("alert")).toBeNull();
});
