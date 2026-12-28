// @vitest-environment jsdom
import { editor, MarkerSeverity } from "monaco-editor/editor/editor.api.js";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { deferred } from "../../../test/deferred.ts";
import { monitor, showIssues } from "./editorTools.ts";
import type { ValidationRequest, ValidationResult } from "./validate.worker.ts";

const { workers, ValidationWorker } = vi.hoisted(() => {
  const workers: ValidationWorker[] = [];
  class ValidationWorker {
    onmessage?: (event: MessageEvent<ValidationResult>) => void;
    onerror?: () => void;
    postMessage = vi.fn<(request: ValidationRequest) => void>();
    terminate = vi.fn();

    constructor() {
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
