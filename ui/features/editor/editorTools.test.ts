// @vitest-environment jsdom
import { editor, MarkerSeverity } from "monaco-editor/editor/editor.api.js";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { deferred } from "../../../test/deferred.ts";
import { monitor, showIssues } from "./editorTools.ts";
import type { ValidationRequest, ValidationResult } from "./validate.worker.ts";

const { workers, ValidationWorker } = vi.hoisted(() => {
  const workers: ValidationWorker[] = [];
  class ValidationWorker {
    static failStart = false;
    onmessage?: (event: MessageEvent<ValidationResult>) => void;
    onerror?: () => void;
    postMessage = vi.fn<(request: ValidationRequest) => void>();
    terminate = vi.fn();

    constructor() {
      if (ValidationWorker.failStart) throw Error("worker unavailable");
      workers.push(this);
    }

    reply(version: number, issues: ValidationResult["issues"]) {
      this.onmessage?.(
        new MessageEvent("message", { data: { version, issues } }),
      );
    }
  }
  return { workers, ValidationWorker };
});
vi.mock("./validate.worker.ts?worker", () => ({ default: ValidationWorker }));

const invoke = vi.fn<Window["grove"]["invoke"]>();
const stopMonitoring: (() => void)[] = [];

beforeEach(() => {
  workers.length = 0;
  invoke.mockReset().mockResolvedValue({});
  vi.stubGlobal("grove", { invoke, on: () => () => {} });
  vi.useFakeTimers();
});

afterEach(() => {
  for (const stop of stopMonitoring.splice(0)) stop();
  for (const model of editor.getModels()) model.dispose();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

function openFile(path: string, content: string) {
  const model = editor.createModel(content);
  const report = vi.fn<(markers: editor.IMarker[]) => void>();
  stopMonitoring.push(monitor(model, path, "billing", report));
  return { model, report };
}

function currentWorker() {
  const worker = workers.at(-1);
  if (!worker) throw Error("検査が始まりませんでした。");
  return worker;
}

it("YAML の追記で実行中の検査を中止し、現在の本文への指摘だけを報告する", async () => {
  const { model, report } = openFile("invoice.yaml", "value: [\n");
  await vi.advanceTimersByTimeAsync(250);
  const obsolete = currentWorker();
  const oldVersion = model.getVersionId();
  expect(obsolete.postMessage).toHaveBeenCalledExactlyOnceWith({
    path: "invoice.yaml",
    text: "value: [\n",
    version: oldVersion,
  });

  model.setValue("value: 120\nrate: [\n");
  await vi.advanceTimersByTimeAsync(250);
  const active = currentWorker();
  const version = model.getVersionId();
  expect(obsolete.terminate).toHaveBeenCalledOnce();
  expect(active.postMessage).toHaveBeenCalledExactlyOnceWith({
    path: "invoice.yaml",
    text: "value: 120\nrate: [\n",
    version,
  });
  obsolete.reply(oldVersion, [{ line: 1, column: 8, message: "古いエラー" }]);
  active.reply(oldVersion, [{ line: 1, column: 8, message: "別の版のエラー" }]);
  await vi.advanceTimersByTimeAsync(0);
  expect(report).not.toHaveBeenCalled();

  active.reply(version, [
    { line: 2, column: 7, message: "閉じ括弧がありません" },
  ]);
  await vi.advanceTimersByTimeAsync(5_000);
  expect(report.mock.lastCall?.[0]).toMatchObject([
    {
      message: "閉じ括弧がありません",
      severity: MarkerSeverity.Error,
      startLineNumber: 2,
      startColumn: 7,
      endLineNumber: 2,
      endColumn: 8,
    },
  ]);
  expect(active.terminate).not.toHaveBeenCalled();
});

it.each(["時間切れ", "Worker のエラー"])(
  "構文検査が %s で止まったことを表示し、次の編集を検査できる",
  async (failure) => {
    const { model, report } = openFile("invoice.xml", "<invoice>\n");
    await vi.advanceTimersByTimeAsync(250);
    const worker = currentWorker();

    if (failure === "時間切れ") await vi.advanceTimersByTimeAsync(5_000);
    else worker.onerror?.();
    await vi.advanceTimersByTimeAsync(0);
    expect(worker.terminate).toHaveBeenCalledOnce();
    expect(report.mock.lastCall?.[0]).toMatchObject([
      {
        message: "検査に失敗したか、時間切れになりました。",
        startLineNumber: 1,
        startColumn: 1,
      },
    ]);

    model.setValue("<invoice/>\n");
    await vi.advanceTimersByTimeAsync(250);
    expect(currentWorker()).not.toBe(worker);
    currentWorker().reply(model.getVersionId(), []);
    await vi.advanceTimersByTimeAsync(0);
    expect(report.mock.lastCall?.[0]).toEqual([]);
  },
);

it("JSON5 の診断は当時の本文だけに表示し、別の検査の診断を保持する", async () => {
  const path = "設定.JSON5";
  const text = "{count: 🦄}";
  const { model } = openFile(path, text);
  showIssues(model, [{ line: 1, column: 1, message: "外部の検査" }]);
  await vi.advanceTimersByTimeAsync(250);
  const obsolete = currentWorker();
  const initialVersion = model.getVersionId();
  expect(obsolete.postMessage).toHaveBeenCalledWith({
    path,
    text,
    version: initialVersion,
  });
  obsolete.reply(initialVersion, [
    { line: 1, column: 9, endColumn: 11, message: "JSON5 の構文エラー" },
  ]);
  const syntaxMarkers = () =>
    editor.getModelMarkers({ owner: "grove-json5", resource: model.uri });
  expect(syntaxMarkers()).toMatchObject([
    { startLineNumber: 1, startColumn: 9, endColumn: 11 },
  ]);

  model.setValue("{count: @}");
  expect(syntaxMarkers()).toEqual([]);
  await vi.advanceTimersByTimeAsync(250);
  const oldVersion = model.getVersionId();
  model.setValue("{count: 1}");
  expect(obsolete.terminate).toHaveBeenCalledOnce();
  obsolete.reply(oldVersion, [
    { line: 1, column: 9, message: "編集前の構文エラー" },
  ]);
  expect(syntaxMarkers()).toEqual([]);
  expect(editor.getModelMarkers({ resource: model.uri })).toMatchObject([
    { message: "外部の検査" },
  ]);
});

it("JSON5 の上限を超えた本文は検査へ送らず、短くすると検査を再開する", async () => {
  const atLimit = " ".repeat(524_286) + "{}";
  const { model } = openFile("settings.json5", atLimit);
  await vi.advanceTimersByTimeAsync(250);
  const previous = currentWorker();
  expect(previous.postMessage.mock.calls[0]?.[0].text).toHaveLength(524_288);

  model.setValue(atLimit + " ");
  const readSource = vi.spyOn(model, "getValue");
  await vi.advanceTimersByTimeAsync(250);
  expect(readSource).not.toHaveBeenCalled();
  expect(workers).toHaveLength(1);
  expect(editor.getModelMarkers({ owner: "grove-json5" })).toMatchObject([
    {
      severity: MarkerSeverity.Warning,
      message: expect.stringContaining("上限"),
    },
  ]);
  readSource.mockRestore();

  model.setValue("{}");
  await vi.advanceTimersByTimeAsync(250);
  expect(currentWorker()).not.toBe(previous);
  currentWorker().reply(model.getVersionId(), []);
  expect(editor.getModelMarkers({ owner: "grove-json5" })).toEqual([]);
});

it("JSON5 の検査が時間切れになったら知らせ、次の本文で検査をやり直す", async () => {
  const { model } = openFile("settings.json5", "{value: @}");
  await vi.advanceTimersByTimeAsync(250);
  const expired = currentWorker();
  await vi.advanceTimersByTimeAsync(5_000);
  expect(expired.terminate).toHaveBeenCalledOnce();
  expect(editor.getModelMarkers({ owner: "grove-json5" })).toMatchObject([
    { message: expect.stringContaining("時間切れ") },
  ]);

  model.setValue("{value: 1}");
  await vi.advanceTimersByTimeAsync(250);
  expect(currentWorker()).not.toBe(expired);
  currentWorker().reply(model.getVersionId(), []);
  expect(editor.getModelMarkers({ owner: "grove-json5" })).toEqual([]);
});

it("Java の本文を変更すると実行結果由来の指摘だけを消す", async () => {
  const { model, report } = openFile("Invoice.java", "// old\n");
  const other = editor.createModel("// other\n");
  showIssues(other, [{ line: 1, column: 1, message: "別ファイル" }]);
  await vi.advanceTimersByTimeAsync(0);
  expect(report).not.toHaveBeenCalled();

  showIssues(model, [{ line: 1, column: 1, message: "古い実行結果" }]);
  showIssues(
    model,
    [{ line: 1, column: 4, message: "言語サービス", severity: "warning" }],
    "language-server",
  );
  await vi.advanceTimersByTimeAsync(0);
  expect(report.mock.lastCall?.[0]).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        message: "古い実行結果",
        severity: MarkerSeverity.Error,
      }),
      expect.objectContaining({
        message: "言語サービス",
        severity: MarkerSeverity.Warning,
      }),
    ]),
  );

  model.setValue("// edited\n");
  await vi.advanceTimersByTimeAsync(250);
  expect(report.mock.lastCall?.[0]).toMatchObject([
    { message: "言語サービス" },
  ]);
  expect(workers).toHaveLength(0);
});

it("編集開始後に遅れて届いたインデント設定でモデルの入力条件を変更しない", async () => {
  const settings = deferred<{ tabSize: number }>();
  invoke.mockReturnValueOnce(settings.promise);
  const { model } = openFile("invoice.txt", "old\n");
  const originalTabSize = model.getOptions().tabSize;
  model.setValue("current\n");
  settings.resolve({ tabSize: originalTabSize + 2 });
  await vi.advanceTimersByTimeAsync(0);
  expect(model.getOptions().tabSize).toBe(originalTabSize);
  expect(model.getValue()).toBe("current\n");
});

it.each([false, true])(
  "インデント設定を取得できなかったことを開いているファイルだけに伝える（閉じた場合 %s）",
  async (closed) => {
    invoke.mockRejectedValueOnce(Error("インデント設定を読み込めません"));
    const { model, report } = openFile("invoice.txt", "current\n");
    if (closed) model.dispose();
    await vi.advanceTimersByTimeAsync(0);

    expect(report).toHaveBeenCalledTimes(closed ? 0 : 1);
    expect(
      report.mock.lastCall?.[0].map(({ message }) => message) ?? [],
    ).toEqual(closed ? [] : ["Error: インデント設定を読み込めません"]);
  },
);
it.each([
  ["JSON5: invalid end of input", "末尾"],
  ["JSON5: invalid identifier character", "識別子"],
  ["JSON5: invalid character '@'", "「@」"],
])("JSON5 の %s を画面の言語で表示する", async (message, fragment) => {
  const { model } = openFile("config.json5", "{");
  await vi.advanceTimersByTimeAsync(250);
  currentWorker().reply(model.getVersionId(), [
    { line: 1, column: 1, message },
  ]);
  expect(editor.getModelMarkers({ owner: "grove-json5" })[0].message).toContain(
    fragment,
  );
});

it("JSON5 の検査を起動できなかったら知らせ、次の編集で再試行する", async () => {
  const { model } = openFile("config.json5", "{");
  ValidationWorker.failStart = true;
  try {
    await vi.advanceTimersByTimeAsync(250);
    expect(
      editor.getModelMarkers({ owner: "grove-json5" })[0].message,
    ).toContain("検査に失敗");
  } finally {
    ValidationWorker.failStart = false;
  }
  model.setValue("{}");
  await vi.advanceTimersByTimeAsync(250);
  currentWorker().reply(model.getVersionId(), []);
  expect(editor.getModelMarkers({ owner: "grove-json5" })).toEqual([]);
});

it("時間切れ後に届いた同じ版の結果や失敗で現在の診断を消さない", async () => {
  const { model } = openFile("config.json5", "{");
  await vi.advanceTimersByTimeAsync(250);
  const previous = currentWorker();
  await vi.advanceTimersByTimeAsync(5000);
  previous.reply(model.getVersionId(), []);
  expect(editor.getModelMarkers({ owner: "grove-json5" })[0].message).toContain(
    "時間切れ",
  );
  model.setValue("{}");
  await vi.advanceTimersByTimeAsync(250);
  const active = currentWorker();
  previous.onerror?.();
  active.reply(model.getVersionId(), []);
  expect(editor.getModelMarkers({ owner: "grove-json5" })).toEqual([]);
});

it("JSON5 の検査へ原稿を送れなければ、次の編集で検査を起動し直す", async () => {
  const { model } = openFile("settings.json5", "{}");
  await vi.advanceTimersByTimeAsync(250);
  const worker = currentWorker();
  worker.reply(model.getVersionId(), []);
  worker.postMessage.mockImplementationOnce(() => {
    throw new Error("send failed");
  });
  model.setValue("{name: 1}");
  await vi.advanceTimersByTimeAsync(250);
  expect(worker.terminate).toHaveBeenCalledOnce();
  expect(editor.getModelMarkers({ owner: "grove-json5" })[0].message).toContain(
    "検査に失敗",
  );
  model.setValue("{name: 2}");
  await vi.advanceTimersByTimeAsync(250);
  expect(currentWorker()).not.toBe(worker);
  currentWorker().reply(model.getVersionId(), []);
  expect(editor.getModelMarkers({ owner: "grove-json5" })).toEqual([]);
});
