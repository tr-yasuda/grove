// @vitest-environment jsdom
import { editor } from "monaco-editor/editor/editor.api.js";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { textMateBundle } from "../../../../test/fixtures/textMate.ts";
import { stubMonacoEnvironment } from "../../../../test/monacoEnvironment.ts";
import { language } from "../monaco.ts";
import { attachTextMateHighlighting } from "./highlighting.ts";
import { saveTextMateSettings } from "./settingsStorage.ts";
import { requestTextMate } from "./workerClient.ts";
import { supportsTextMate, type TextMateResult } from "./protocol.ts";

vi.mock("./workerClient.ts", () => ({ requestTextMate: vi.fn() }));
const binding = { suffix: ".ml", scope: "source.grove-ml" };
const settings = { enabled: true, bundle: textMateBundle, bindings: [binding] };
const firstWord: TextMateResult = {
  kind: "spans",
  spans: [{ color: "keyword", line: 1, start: 0, end: 3 }],
};

beforeEach(() => {
  stubMonacoEnvironment();
  vi.useFakeTimers();
  vi.mocked(requestTextMate).mockReset();
  saveTextMateSettings(settings);
});

afterEach(() => {
  localStorage.clear();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

test("古い版の Worker 応答と無効化した後の応答を Monaco に戻さない", async () => {
  const model = editor.createModel("let initially", "plaintext");
  const pane = editor.create(document.createElement("div"), { model });
  const jobs: {
    complete: (result: TextMateResult) => void;
    signal: AbortSignal;
  }[] = [];
  vi.mocked(requestTextMate).mockImplementation(
    (_request, signal) =>
      new Promise((complete) => jobs.push({ complete, signal })),
  );
  const dispose = attachTextMateHighlighting(pane, "sample.ml");
  assertAttached(dispose);
  const colors = () =>
    model
      .getAllDecorations()
      .filter(({ options }) =>
        options.inlineClassName?.startsWith("gc-textmate-"),
      );
  try {
    await vi.advanceTimersByTimeAsync(150);
    model.setValue("new value");
    expect(jobs[0].signal.aborted).toBe(true);
    jobs[0].complete(firstWord);
    await vi.advanceTimersByTimeAsync(150);
    expect(colors()).toHaveLength(0);
    expect(requestTextMate).toHaveBeenLastCalledWith(
      {
        kind: "color",
        bundle: textMateBundle,
        scope: binding.scope,
        source: "new value",
      },
      jobs[1].signal,
    );
    jobs[1].complete(firstWord);
    await Promise.resolve();
    expect(colors()).toHaveLength(1);
    model.setValue("yet another value");
    await vi.advanceTimersByTimeAsync(150);
    saveTextMateSettings({ ...settings, enabled: false });
    expect(jobs[2].signal.aborted).toBe(true);
    jobs[2].complete(firstWord);
    await Promise.resolve();
    expect(colors()).toHaveLength(0);
    expect(model.getValue()).toBe("yet another value");
    expect(model.getLanguageId()).toBe("plaintext");
  } finally {
    dispose();
    pane.dispose();
    model.dispose();
  }
});

function assertAttached(
  dispose: (() => void) | undefined,
): asserts dispose is () => void {
  expect(dispose).toBeTypeOf("function");
}

test("Monaco の F# に割り当てられた OCaml 拡張子を許し、F# や TypeScript は組み込みの文法を保つ", () => {
  expect(supportsTextMate("example.ml", "fsharp")).toBe(true);
  expect(supportsTextMate("example.MLI", "fsharp")).toBe(true);
  expect(supportsTextMate("example.fs", "fsharp")).toBe(false);
  expect(supportsTextMate("example.ts", "typescript")).toBe(false);
  expect(supportsTextMate("example.mll", "plaintext")).toBe(true);
});

test("連続入力で解析を待つ間は未変更行の色を保ち、時間切れを表示する", async () => {
  const model = editor.createModel("let first\nsecond", "plaintext");
  const host = document.createElement("div");
  const pane = editor.create(host, { model });
  vi.mocked(requestTextMate)
    .mockResolvedValueOnce(firstWord)
    .mockResolvedValueOnce({ kind: "unavailable", reason: "timeout" });
  const dispose = attachTextMateHighlighting(pane, "example.ml");
  assertAttached(dispose);
  const colors = () =>
    model
      .getAllDecorations()
      .filter(({ options }) =>
        options.inlineClassName?.startsWith("gc-textmate-"),
      );
  try {
    await vi.advanceTimersByTimeAsync(150);
    expect(colors()).toHaveLength(1);
    model.applyEdits([
      {
        range: {
          startLineNumber: 2,
          startColumn: 1,
          endLineNumber: 2,
          endColumn: 1,
        },
        text: "changed ",
      },
    ]);
    expect(colors()).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(150);
    expect(colors()).toHaveLength(0);
    expect(host.querySelector(".gc-textmate-status")?.textContent).toMatch(
      /時間内.*開き直す/,
    );
    saveTextMateSettings({ ...settings, enabled: false });
    expect(host.querySelector(".gc-textmate-status")).toBeNull();
  } finally {
    dispose();
    pane.dispose();
    model.dispose();
  }
});

test("本文が上限を超えると Worker を起動せず、保存済み設定を保つ", async () => {
  const model = editor.createModel(" ".repeat(256 * 1024 + 1), "plaintext");
  const host = document.createElement("div");
  const pane = editor.create(host, { model });
  const dispose = attachTextMateHighlighting(pane, "example.ml");
  assertAttached(dispose);
  try {
    expect(host.querySelector(".gc-textmate-status")?.textContent).toMatch(
      /上限.*短く/,
    );
    await vi.advanceTimersByTimeAsync(150);
    expect(requestTextMate).not.toHaveBeenCalled();
    expect(model.getValueLength()).toBe(256 * 1024 + 1);
  } finally {
    dispose();
    pane.dispose();
    model.dispose();
  }
});

test("複合拡張子では最長の定義を選び、対象外の本文を Worker に送らない", async () => {
  saveTextMateSettings({
    ...settings,
    bindings: [
      { suffix: ".sample", scope: "source.sample" },
      { suffix: ".ml.sample", scope: "source.specific" },
    ],
  });
  const model = editor.createModel("let", "plaintext");
  const host = document.createElement("div");
  const pane = editor.create(host, { model });
  vi.mocked(requestTextMate).mockRejectedValueOnce(Error("Worker unavailable"));
  const ignored = attachTextMateHighlighting(pane, "untitled.txt");
  const attached = attachTextMateHighlighting(pane, "file.ML.Sample");
  assertAttached(ignored);
  assertAttached(attached);
  try {
    await vi.advanceTimersByTimeAsync(150);
    expect(requestTextMate).toHaveBeenCalledOnce();
    expect(requestTextMate).toHaveBeenCalledWith(
      expect.objectContaining({ scope: "source.specific" }),
      expect.any(AbortSignal),
    );
    expect(host.querySelector(".gc-textmate-status")?.textContent).toMatch(
      /設定からバンドルを選び直して/,
    );
  } finally {
    ignored();
    attached();
    pane.dispose();
    model.dispose();
  }
});

test("専用言語で開く JSON5 に登録済みの TextMate の色を重ねる", async () => {
  const path = "config/example.JSON5";
  const source = "{key: 1}";
  saveTextMateSettings({
    ...settings,
    bindings: [{ suffix: ".json5", scope: binding.scope }],
  });
  vi.mocked(requestTextMate).mockResolvedValue(firstWord);
  const model = editor.createModel(source, language(path));
  const pane = editor.create(document.createElement("div"), { model });
  const dispose = attachTextMateHighlighting(pane, path);
  try {
    expect(model.getLanguageId()).toBe("json5");
    assertAttached(dispose);
    await vi.advanceTimersByTimeAsync(150);
    expect(requestTextMate).toHaveBeenCalledWith(
      { kind: "color", bundle: textMateBundle, scope: binding.scope, source },
      expect.any(AbortSignal),
    );
    expect(
      model
        .getAllDecorations()
        .some(
          ({ options }) => options.inlineClassName === "gc-textmate-keyword",
        ),
    ).toBe(true);
  } finally {
    dispose?.();
    pane.dispose();
    model.dispose();
  }
});
