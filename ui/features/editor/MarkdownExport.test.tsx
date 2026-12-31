// @vitest-environment jsdom
import { deferred } from "../../../test/deferred.ts";
import { WordLimitError } from "../preview/wordLimits.ts";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { editor } from "monaco-editor/editor/editor.api.js";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { stubMonacoEnvironment } from "../../../test/monacoEnvironment.ts";
import { MarkdownExport } from "./MarkdownExport.tsx";
import * as wordExport from "../preview/prepareWord.ts";
beforeEach(() => {
  stubMonacoEnvironment();
  HTMLDialogElement.prototype.showModal = function () {
    this.open = true;
  };
  HTMLDialogElement.prototype.close = function () {
    this.open = false;
  };
});
afterEach(() => {
  cleanup();
  for (const pane of editor.getEditors()) pane.dispose();
  for (const model of editor.getModels()) model.dispose();
  Reflect.deleteProperty(HTMLDialogElement.prototype, "showModal");
  Reflect.deleteProperty(HTMLDialogElement.prototype, "close");
  document.body.replaceChildren();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});
function open(
  path = "folder/作業メモ.md",
  format: "html" | "docx" | "pdf" = "html",
) {
  const model = editor.createModel("# 保存済み", "markdown");
  const host = document.createElement("div");
  document.body.append(host);
  const pane = editor.create(host, { model, minimap: { enabled: false } });
  render(
    <MarkdownExport
      format={format}
      path={path}
      editing={{ current: pane }}
      waiting={false}
    />,
  );
  const start = () =>
    fireEvent.click(
      screen.getByRole("button", {
        name:
          format === "docx"
            ? "Word に書き出す"
            : format === "pdf"
              ? "PDF に書き出す"
              : "HTML に書き出す",
      }),
    );
  return { model, pane, start };
}
it("HTML には未保存の本文を使い、元のファイルは保存しない", async () => {
  const { model, start } = open();
  model.setValue("# 最新");
  const version = model.getVersionId();
  const release = vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {});
  const blob = vi
    .spyOn(URL, "createObjectURL")
    .mockReturnValue("blob:document");
  let fileName = "";
  const click = vi
    .spyOn(HTMLAnchorElement.prototype, "click")
    .mockImplementation(function (this: HTMLAnchorElement) {
      fileName = this.download;
    });
  start();
  fireEvent.click(await screen.findByRole("button", { name: "ダウンロード" }));
  await waitFor(() => expect(click).toHaveBeenCalledOnce());
  expect(fileName).toBe("作業メモ.html");
  const data = blob.mock.calls[0][0];
  if (!(data instanceof Blob)) throw Error("HTML がありません");
  const content = await new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = reject;
    reader.readAsText(data);
  });
  expect(content).toContain("最新");
  expect(model.getVersionId()).toBe(version);
  await waitFor(() => expect(release).toHaveBeenCalledWith("blob:document"), {
    timeout: 2000,
  });
  expect(screen.queryByRole("dialog")).toBeNull();
});
it("変換中は開かず、確定後にキャンセルしてもダウンロードしない", () => {
  const { pane, start } = open();
  const blob = vi.spyOn(URL, "createObjectURL");
  const node = pane.getDomNode()!;
  node.dataset.editorComposing = "true";
  start();
  expect(screen.queryByRole("dialog")).toBeNull();
  delete node.dataset.editorComposing;
  start();
  fireEvent.click(screen.getByRole("button", { name: "キャンセル" }));
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(blob).not.toHaveBeenCalled();
});
it("長すぎる本文を切り詰めて配布しない", () => {
  const { model, start } = open();
  const original = "z".repeat(524289);
  model.setValue(original);
  const blob = vi.spyOn(URL, "createObjectURL");
  start();
  fireEvent.click(screen.getByRole("button", { name: "ダウンロード" }));
  expect(
    within(screen.getByRole("dialog")).getByRole("alert").textContent,
  ).toContain("524,288");
  expect(model.getValue()).toBe(original);
  expect(blob).not.toHaveBeenCalled();
});
it("変換準備中に原稿が変わった場合は最新版も以前の版も出力しない", async () => {
  const { model, start } = open();
  const blob = vi.spyOn(URL, "createObjectURL");
  start();
  fireEvent.click(screen.getByRole("button", { name: "ダウンロード" }));
  model.setValue("# 別の内容");
  expect(
    (await within(screen.getByRole("dialog")).findByRole("alert")).textContent,
  ).toContain("本文が変わりました");
  expect(blob).not.toHaveBeenCalled();
});
it("ブラウザーに渡せなかったときは原稿を保持して再試行できる", async () => {
  const { model, start } = open("wiki/.md");
  vi.spyOn(URL, "createObjectURL")
    .mockImplementationOnce(() => {
      throw Error("容量不足");
    })
    .mockReturnValue("blob:retry");
  const click = vi
    .spyOn(HTMLAnchorElement.prototype, "click")
    .mockImplementation(() => {});
  start();
  expect(screen.getByText("document.html")).toBeTruthy();
  const button = screen.getByRole("button", { name: "ダウンロード" });
  fireEvent.click(button);
  expect(
    (await within(screen.getByRole("dialog")).findByRole("alert")).textContent,
  ).toContain("準備できません");
  expect(click).not.toHaveBeenCalled();
  fireEvent.click(button);
  await waitFor(() => expect(click).toHaveBeenCalledOnce());
  expect(model.getValue()).toBe("# 保存済み");
});
it("表の補完でセル数の上限を超えると理由を知らせダウンロードしない", async () => {
  const { model, start } = open();
  model.setValue(
    ["a|".repeat(100) + "a", "-|".repeat(100) + "-", "x\n".repeat(99)].join(
      "\n",
    ),
  );
  const blob = vi.spyOn(URL, "createObjectURL");
  start();
  fireEvent.click(screen.getByRole("button", { name: "ダウンロード" }));
  expect(
    (await within(screen.getByRole("dialog")).findByRole("alert")).textContent,
  ).toContain("10,000");
  expect(blob).not.toHaveBeenCalled();
});
it("確認中に対象を閉じた場合は書き出さず再度開く方法を示す", async () => {
  const { pane, start } = open();
  const blob = vi.spyOn(URL, "createObjectURL");
  start();
  pane.setModel(null);
  fireEvent.click(screen.getByRole("button", { name: "ダウンロード" }));
  expect(
    (await within(screen.getByRole("dialog")).findByRole("alert")).textContent,
  ).toContain("元の文書");
  expect(blob).not.toHaveBeenCalled();
});
it("引用の省略で表の解析を繰り返す場合はセル数と区別して再試行方法を示す", async () => {
  const { model, start } = open();
  const row = (value: string) => "|" + (value + "|").repeat(100);
  model.setValue(
    [
      "> > > - " + row("見出し"),
      "> > >   " + row("-"),
      ...Array(50).fill("> > >   " + row("値")),
      "> > >",
      "> > >   説明の段落",
      "> > 続き1",
      "> 続き2",
      "続き3",
    ].join("\n"),
  );
  start();
  fireEvent.click(screen.getByRole("button", { name: "ダウンロード" }));
  expect(
    (await within(screen.getByRole("dialog")).findByRole("alert")).textContent,
  ).toContain("引用記号");
});
it("Word の作成中に編集された原稿は配布せず、再試行で最新の内容だけを渡す", async () => {
  const { model, start } = open("下書き.md", "docx");
  const file = new Blob(["Word"]);
  const pending = deferred<Blob>();
  const convert = vi
    .spyOn(wordExport, "prepareWord")
    .mockReturnValueOnce(pending.promise)
    .mockResolvedValue(file);
  const blob = vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:docx");
  const click = vi
    .spyOn(HTMLAnchorElement.prototype, "click")
    .mockImplementation(() => {});
  start();
  const download = screen.getByRole("button", { name: "ダウンロード" });
  fireEvent.click(download);
  await waitFor(() => expect(convert).toHaveBeenCalledOnce());
  model.setValue("# 編集後");
  pending.resolve(file);
  expect((await screen.findByRole("alert")).textContent).toContain(
    "本文が変わりました",
  );
  expect(blob).not.toHaveBeenCalled();
  fireEvent.click(download);
  await waitFor(() => expect(click).toHaveBeenCalledOnce());
  expect(convert).toHaveBeenLastCalledWith(expect.stringContaining("編集後"));
  expect(blob).toHaveBeenCalledWith(file);
});
it.each([
  [new WordLimitError(), "63列"],
  [Error("変換エラー"), "Word 文書を準備できませんでした"],
] as const)(
  "Word の変換失敗時に原稿を保ち対処を示す (%#)",
  async (error, message) => {
    const { model, start } = open("原稿.md", "docx");
    vi.spyOn(wordExport, "prepareWord").mockRejectedValue(error);
    const blob = vi.spyOn(URL, "createObjectURL");
    start();
    fireEvent.click(screen.getByRole("button", { name: "ダウンロード" }));
    expect((await screen.findByRole("alert")).textContent).toContain(message);
    expect(blob).not.toHaveBeenCalled();
    expect(model.getValue()).toBe("# 保存済み");
  },
);
it("端末ログの ESC を除いた Word 文書を黙って配布しない", async () => {
  const { model, start } = open("端末.md", "docx");
  model.setValue("~~~\nnormal\u001b[31merror\u001b[0m\n~~~");
  const blob = vi.spyOn(URL, "createObjectURL");
  start();
  fireEvent.click(screen.getByRole("button", { name: "ダウンロード" }));
  expect((await screen.findByRole("alert")).textContent).toContain("制御文字");
  expect(blob).not.toHaveBeenCalled();
});
it("PDF の準備中に書き換えた原稿は出力せず、再試行では最新の本文を使う", async () => {
  const pending = deferred<Uint8Array>();
  const invoke = vi
    .fn()
    .mockReturnValueOnce(pending.promise)
    .mockResolvedValueOnce(new Uint8Array([37, 80, 68, 70]));
  vi.stubGlobal("grove", { invoke });
  const { start, model } = open("原稿.markdown", "pdf");
  const blob = vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:pdf");
  vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {});
  let name = "";
  vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (
    this: HTMLAnchorElement,
  ) {
    name = this.download;
  });
  start();
  const download = () =>
    fireEvent.click(screen.getByRole("button", { name: "ダウンロード" }));
  download();
  await waitFor(() =>
    expect(invoke).toHaveBeenCalledWith(
      "renderMarkdownPdf",
      expect.stringContaining("保存済み"),
    ),
  );
  model.setValue("# 編集中");
  pending.resolve(new Uint8Array([1]));
  expect(
    (await within(screen.getByRole("dialog")).findByRole("alert")).textContent,
  ).toContain("本文が変わりました");
  expect(blob).not.toHaveBeenCalled();
  download();
  await waitFor(() => expect(name).toBe("原稿.pdf"));
  expect(invoke).toHaveBeenLastCalledWith(
    "renderMarkdownPdf",
    expect.stringContaining("編集中"),
  );
  expect(blob.mock.calls[0][0]).toMatchObject({
    type: "application/pdf",
    size: 4,
  });
});
it("PDF の準備に失敗しても原稿を保ち、内部のエラーを表示しない", async () => {
  vi.stubGlobal("grove", {
    invoke: vi.fn().mockRejectedValue(Error("内部の詳細")),
  });
  const { start, model } = open("原稿.md", "pdf");
  start();
  fireEvent.click(screen.getByRole("button", { name: "ダウンロード" }));
  const message = (await within(screen.getByRole("dialog")).findByRole("alert"))
    .textContent;
  expect(message).toContain("PDF を準備できませんでした");
  expect(message).not.toContain("内部の詳細");
  expect(model.getValue()).toBe("# 保存済み");
});

it("印刷用の本文が通信上限を超えたときは分割を案内し、印刷要求を送らない", async () => {
  const html = await import("../preview/markdownHtml.ts");
  vi.spyOn(html, "markdownHtml").mockReturnValueOnce("x".repeat(4194305));
  const invoke = vi.fn();
  vi.stubGlobal("grove", { invoke });
  const { start } = open("原稿.md", "pdf");
  start();
  fireEvent.click(screen.getByRole("button", { name: "ダウンロード" }));
  expect(
    (await within(screen.getByRole("dialog")).findByRole("alert")).textContent,
  ).toContain("文書を分けて");
  expect(invoke).not.toHaveBeenCalled();
});
