// @vitest-environment jsdom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import {
  editor,
  languages,
  MarkerSeverity,
} from "monaco-editor/editor/editor.api.js";
import { jsonDefaults } from "monaco-editor/languages/features/json/register.js";
import { afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";
import type { KotlinResult } from "../../../src/modules/kotlin/compiler.ts";
import { deferred } from "../../../test/deferred.ts";
import { stubMonacoEnvironment } from "../../../test/monacoEnvironment.ts";
import { ActivePlugins, markdown } from "../plugins/bundled.ts";
import { install } from "../plugins/installation.ts";
import { execute } from "../plugins/runtime.ts";
import { getDraft, putDraft } from "./drafts.ts";
import { FileEditor } from "./FileEditor.tsx";
import { SnippetLibrary } from "./SnippetLibrary.tsx";

vi.mock("./drafts.ts", () => ({ getDraft: vi.fn(), putDraft: vi.fn() }));
vi.mock("../plugins/runtime.ts", () => ({ execute: vi.fn() }));

const { sqlQueries, SqlWorker } = vi.hoisted(() => {
  const sqlQueries =
    vi.fn<(query: { source: string; english: boolean }) => void>();
  class SqlWorker {
    onmessage?: (event: MessageEvent) => void;
    terminate() {}
    postMessage(query: { source: string; english: boolean }) {
      sqlQueries(query);
      this.onmessage?.(
        new MessageEvent("message", {
          data: {
            tables: [{ columns: ["total"], rows: [["5"]] }],
          },
        }),
      );
    }
  }
  return { sqlQueries, SqlWorker };
});
vi.mock("../preview/query.worker.ts?worker", () => ({ default: SqlWorker }));

const sessionId = "workspace";
const invoke = vi.fn<Window["grove"]["invoke"]>();
const kotlinPath = "src/Report.kt";
const kotlinSource = "fun report() {\n    unknown()\n}\n";
const kotlinIssue = {
  line: 2,
  column: 5,
  severity: "error",
  message: "Unresolved reference: unknown",
} as const;
const kotlinResponse = {
  kind: "checked",
  issues: [kotlinIssue],
} satisfies KotlinResult;
const kotlinButton = "Kotlin で検査";
const javaPath = "src/Report.java";
const javaSource = "class Report {\n  Unknown value;\n}\n";

beforeAll(() => {
  // JSON 診断は他言語のモデルを破棄するときにも jsdom にない Worker を起動する。
  const mode = jsonDefaults.modeConfiguration;
  jsonDefaults.setModeConfiguration({ ...mode, diagnostics: false });
  return () => jsonDefaults.setModeConfiguration(mode);
});

beforeEach(() => {
  stubMonacoEnvironment();
  invoke.mockReset().mockResolvedValue({});
  sqlQueries.mockClear();
  vi.mocked(getDraft).mockReset().mockResolvedValue(undefined);
  vi.mocked(putDraft).mockReset().mockResolvedValue(false);
  vi.mocked(execute).mockReset();
  vi.stubGlobal("grove", { invoke, on: () => () => {} });
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

async function openFile(path: string, text: string) {
  const save = vi.fn().mockResolvedValue(undefined);
  const defaultPlugins = [install(markdown)];
  const file = (plugins = defaultPlugins) => (
    <ActivePlugins.Provider value={plugins}>
      <SnippetLibrary>
        <FileEditor
          session={sessionId}
          path={path}
          after={text}
          onSave={save}
          openLocation={async () => false}
          structureTreeOpen={false}
          setStructureTreeOpen={() => {}}
        />
      </SnippetLibrary>
    </ActivePlugins.Provider>
  );
  const view = render(file());
  await screen.findByText("保存済み");
  const [pane] = editor.getEditors();
  const model = pane?.getModel();
  if (!pane || !model) throw Error("エディターを開けませんでした。");
  return {
    pane,
    model,
    save,
    unmount: view.unmount,
    setPlugins: (plugins: typeof defaultPlugins) =>
      view.rerender(file(plugins)),
  };
}

function button(name: string | RegExp) {
  return screen.getByRole<HTMLButtonElement>("button", { name });
}

function problems() {
  return within(screen.getByRole("region", { name: "問題" }));
}

function kotlinRequest() {
  const [, id, path, request, text] =
    invoke.mock.calls.find(([method]) => method === "checkKotlin") ?? [];
  expect(id).toBe(sessionId);
  expect(path).toBe(kotlinPath);
  expect(typeof request).toBe("string");
  return { request, text };
}

it("Java の未保存の本文を構文と型で別々に検査し、指摘された行へ移動する", async () => {
  const { pane, model, save } = await openFile(javaPath, javaSource);
  act(() => {
    pane.setPosition({ lineNumber: 1, column: 1 });
    pane.trigger("keyboard", "type", { text: "// 下書き\n" });
  });
  const draft = model.getValue();
  const pending = deferred<unknown>();
  invoke.mockImplementation(async (method) =>
    method === "diagnose" ? pending.promise : undefined,
  );
  fireEvent.click(button("構文検査"));
  expect(invoke).toHaveBeenCalledWith("diagnose", draft, {
    fileName: "Report.java",
    locale: "ja",
    mode: "syntax",
  });
  expect(problems().getByText("検査中…")).toBeTruthy();
  expect(button("型検査").disabled).toBe(true);
  fireEvent.click(button("型検査"));
  expect(
    invoke.mock.calls.filter(([method]) => method === "diagnose"),
  ).toHaveLength(1);
  await act(async () => pending.resolve([]));
  expect(problems().getByText("構文検査のみ")).toBeTruthy();
  expect(problems().getByText("現在の診断結果はありません")).toBeTruthy();

  invoke.mockResolvedValue([
    {
      line: 3,
      column: 3,
      severity: "error",
      message: "型 Unknown が見つかりません",
    },
    {
      line: 2,
      column: 7,
      severity: "warning",
      message: "この型の宣言を確認してください",
    },
  ]);
  fireEvent.click(button("型検査"));
  expect(invoke).toHaveBeenCalledWith("diagnose", draft, {
    fileName: "Report.java",
    locale: "ja",
    mode: "types",
  });
  expect(await problems().findByText(/このファイルと JDK のみ/)).toBeTruthy();
  fireEvent.click(
    await problems().findByRole("button", { name: /3:3.*型 Unknown/ }),
  );
  expect(pane.getPosition()).toMatchObject({ lineNumber: 3, column: 3 });
  expect(pane.hasTextFocus()).toBe(true);
  expect(
    problems().getByRole("button", { name: /2:7.*警告.*この型の宣言/ }),
  ).toBeTruthy();
  expect(model.getValue()).toBe(draft);
  expect(save).not.toHaveBeenCalled();
  fireEvent.click(button(/問題 2/));
  expect(screen.queryByRole("region", { name: "問題" })).toBeNull();
});

it("Bean Validation の検査範囲を表示し、本文を直すと古い指摘から移動できない", async () => {
  const source =
    "import jakarta.validation.constraints.Size;\nclass Report { @Size(min = 5, max = 2) String name; }";
  const { pane, save } = await openFile(javaPath, source);
  invoke.mockResolvedValue([
    {
      line: 2,
      column: 16,
      message: "@Size の min は max 以下にしてください。",
    },
  ]);
  fireEvent.click(button("Bean Validation 検査"));
  expect(invoke).toHaveBeenCalledWith("diagnose", source, {
    fileName: "Report.java",
    locale: "ja",
    mode: "bean-validation",
  });
  expect(
    await problems().findByText(/組み込み制約のリテラル引数/),
  ).toBeTruthy();
  const finding = await problems().findByRole("button", {
    name: /2:16.*@Size/,
  });
  fireEvent.click(finding);
  expect(pane.getPosition()).toMatchObject({ lineNumber: 2, column: 16 });
  act(() => pane.trigger("keyboard", "type", { text: "/*確認済み*/" }));
  await waitFor(() => expect(finding.isConnected).toBe(false));
  expect(save).not.toHaveBeenCalled();
});

it("Java の長い行の診断は表示範囲を超えた位置の前後を表示し、別の診断で抜粋を閉じる", async () => {
  const long =
    "class Report {\n  // " +
    "a".repeat(140) +
    "診断位置" +
    "b".repeat(120) +
    "\n}\n";
  const { pane } = await openFile(javaPath, long);
  act(() => pane.updateOptions({ stopRenderingLineAfter: 100 }));
  invoke.mockResolvedValue([
    { line: 2, column: 146, message: "長い行の指摘" },
    { line: 1, column: 7, message: "クラスの指摘" },
  ]);
  fireEvent.click(button("構文検査"));
  fireEvent.click(
    await problems().findByRole("button", { name: /2:146.*長い行の指摘/ }),
  );
  expect(pane.getPosition()).toMatchObject({ lineNumber: 2, column: 146 });
  const mark = problems().getByLabelText("診断位置");
  expect(mark.previousSibling?.textContent).toBe("a".repeat(80));
  expect(mark.nextSibling?.textContent).toBe("診断位置" + "b".repeat(76));

  fireEvent.click(
    problems().getByRole("button", { name: /1:7.*クラスの指摘/ }),
  );
  expect(pane.getPosition()).toMatchObject({ lineNumber: 1, column: 7 });
  expect(problems().queryByLabelText("診断位置")).toBeNull();
});

it("Java の検査中に編集したら古い診断を捨て、検査失敗後も同じ本文で再試行できる", async () => {
  const { pane, model, save } = await openFile(javaPath, javaSource);
  const pending = deferred<unknown>();
  invoke.mockReturnValueOnce(pending.promise);
  fireEvent.click(button("型検査"));
  act(() => pane.trigger("keyboard", "type", { text: "// 更新\n" }));
  const draft = model.getValue();
  await act(async () =>
    pending.resolve([{ line: 2, column: 3, message: "古い指摘" }]),
  );
  expect(problems().getByText(/検査中に内容が変わりました/)).toBeTruthy();
  expect(problems().queryByRole("button", { name: /古い指摘/ })).toBeNull();

  invoke.mockRejectedValueOnce(new Error("JDK を起動できない"));
  fireEvent.click(button("構文検査"));
  expect((await problems().findByRole("alert")).textContent).toContain(
    "JDK 17 以降",
  );
  expect(model.getValue()).toBe(draft);
  invoke.mockResolvedValueOnce([]);
  fireEvent.click(button("構文検査"));
  expect(await problems().findByText("構文検査のみ")).toBeTruthy();
  expect(problems().queryByRole("alert")).toBeNull();
  expect(save).not.toHaveBeenCalled();
});

it.each([false, true])(
  "Java 検査の応答が別のファイルを開いた後に届いても表示しない（失敗: %s）",
  async (reject) => {
    const first = await openFile(javaPath, javaSource);
    const finish = deferred<void>();
    invoke.mockReturnValueOnce(
      finish.promise.then(() => {
        if (reject) throw Error("検査失敗");
        return [{ line: 2, column: 3, message: "別ファイルの指摘" }];
      }),
    );
    fireEvent.click(button("構文検査"));
    expect(invoke).toHaveBeenLastCalledWith("diagnose", javaSource, {
      fileName: "Report.java",
      locale: "ja",
      mode: "syntax",
    });
    first.unmount();
    const next = await openFile("src/Next.java", "class Next {}\n");
    await act(async () => finish.resolve());
    fireEvent.click(button(/問題 0/));
    expect(problems().getByText("現在の診断結果はありません")).toBeTruthy();
    expect(problems().queryByRole("alert")).toBeNull();
    expect(next.model.getValue()).toBe("class Next {}\n");
  },
);

it("Kotlin の未保存の本文を検査し、指摘へ移動でき、本文を直して検査し直すと指摘が消える", async () => {
  const { pane, model, save } = await openFile(kotlinPath, kotlinSource);
  const pending = deferred<KotlinResult>();
  act(() => {
    pane.setPosition({ lineNumber: 1, column: 1 });
    pane.trigger("keyboard", "type", { text: "// 下書き\n" });
  });
  invoke.mockReturnValueOnce(pending.promise);
  fireEvent.click(button(kotlinButton));
  expect(kotlinRequest().text).toBe("// 下書き\n" + kotlinSource);
  expect(problems().getByText("検査中…")).toBeTruthy();
  await act(async () =>
    pending.resolve({ kind: "checked", issues: [{ ...kotlinIssue, line: 3 }] }),
  );
  expect(
    problems().getByText("このファイル、Kotlin 標準ライブラリ、JDK のみ"),
  ).toBeTruthy();
  fireEvent.click(
    await problems().findByRole("button", {
      name: /3:5.*Unresolved reference/,
    }),
  );
  expect(pane.getPosition()).toMatchObject({ lineNumber: 3, column: 5 });
  expect(pane.hasTextFocus()).toBe(true);
  const corrected = "fun report() {}\n";
  act(() => model.setValue(corrected));
  await waitFor(() =>
    expect(
      problems().queryByRole("button", { name: /Unresolved reference/ }),
    ).toBeNull(),
  );
  invoke.mockResolvedValueOnce({
    kind: "checked",
    issues: [],
  } satisfies KotlinResult);
  fireEvent.click(button(kotlinButton));
  expect(
    await problems().findByText("Kotlin の指摘はありません。"),
  ).toBeTruthy();
  expect(invoke).toHaveBeenLastCalledWith(
    "checkKotlin",
    sessionId,
    kotlinPath,
    expect.any(String),
    corrected,
  );
  expect(save).not.toHaveBeenCalled();
});

it("Kotlin 検査を止め、停止通知に失敗した後も別の検査を開始できる", async () => {
  const { model } = await openFile(kotlinPath, kotlinSource);
  const stopped = deferred<KotlinResult>();
  const active = deferred<KotlinResult>();
  invoke.mockReturnValueOnce(stopped.promise);
  fireEvent.click(button(kotlinButton));
  const { request } = kotlinRequest();
  invoke.mockRejectedValueOnce(new Error("停止通知を届けられない"));
  fireEvent.click(button("Kotlin 検査を中止"));
  expect(invoke).toHaveBeenLastCalledWith(
    "cancelKotlinCheck",
    sessionId,
    request,
  );
  expect(problems().getByText("Kotlin の検査を中止しました。")).toBeTruthy();
  invoke.mockReturnValueOnce(active.promise);
  fireEvent.click(button(kotlinButton));
  expect(invoke).toHaveBeenLastCalledWith(
    "checkKotlin",
    sessionId,
    kotlinPath,
    expect.any(String),
    kotlinSource,
  );
  expect(invoke.mock.lastCall?.[3]).not.toBe(request);
  await act(async () => stopped.resolve(kotlinResponse));
  expect(problems().getByText("検査中…")).toBeTruthy();
  expect(
    problems().queryByRole("button", { name: /Unresolved reference/ }),
  ).toBeNull();
  await act(async () => active.resolve({ kind: "checked", issues: [] }));
  expect(problems().getByText("Kotlin の指摘はありません。")).toBeTruthy();
  expect(model.getValue()).toBe(kotlinSource);
});

it("Kotlin を検査中に編集すると古い検査を取り消し、次の編集でも再検査の案内を維持する", async () => {
  const { pane } = await openFile(kotlinPath, kotlinSource);
  const pending = deferred<KotlinResult>();
  invoke.mockReturnValueOnce(pending.promise);
  fireEvent.click(button(kotlinButton));
  const { request } = kotlinRequest();
  act(() => pane.trigger("keyboard", "type", { text: "// 更新\n" }));
  expect(invoke).toHaveBeenLastCalledWith(
    "cancelKotlinCheck",
    sessionId,
    request,
  );
  expect(problems().getByText(/検査中に内容が変わりました/)).toBeTruthy();
  act(() => pane.trigger("keyboard", "type", { text: "// 再更新\n" }));
  await act(async () => pending.resolve(kotlinResponse));
  expect(problems().getByText(/検査中に内容が変わりました/)).toBeTruthy();
  expect(
    problems().queryByRole("button", { name: /Unresolved reference/ }),
  ).toBeNull();
  expect(pane.getValue()).toContain("// 再更新");
});

it("別の Kotlin ファイルを開くと前のファイルの検査だけを取り消す", async () => {
  const current = await openFile(kotlinPath, kotlinSource);
  const pending = deferred<KotlinResult>();
  invoke.mockReturnValueOnce(pending.promise);
  fireEvent.click(button(kotlinButton));
  const { request } = kotlinRequest();
  current.unmount();
  expect(invoke).toHaveBeenLastCalledWith(
    "cancelKotlinCheck",
    sessionId,
    request,
  );
  const next = await openFile("src/Next.kt", "fun next() {}\n");
  await act(async () => pending.resolve(kotlinResponse));
  fireEvent.click(button(/問題 0/));
  expect(problems().getByText("現在の診断結果はありません")).toBeTruthy();
  expect(next.model.getValue()).toBe("fun next() {}\n");
});

const kotlinFailures = [
  ["changed", /検査するファイルを確認できませんでした/],
  ["unavailable", /kotlinc を起動できません/],
  ["inputLimit", /本文が 1 MiB を超えています/],
  ["outputLimit", /出力が上限を超えました/],
  [
    "temporaryDirectory",
    /TMPDIR に作業ツリーや元のリポジトリの外にある一時ディレクトリ/,
  ],
  ["timeout", /検査が時間切れになりました/],
  ["invalidOutput", /診断結果を読み取れませんでした/],
  ["failed", /kotlinc と JDK を確認して再試行/],
] as const;

it.each(kotlinFailures)(
  "Kotlin が %s を返した場合に問題の理由を示し、本文を維持する",
  async (kind, message) => {
    const { model, save } = await openFile(kotlinPath, kotlinSource);
    if (kind === "failed")
      invoke.mockRejectedValueOnce(new Error("IPC の切断"));
    else invoke.mockResolvedValueOnce({ kind } satisfies KotlinResult);
    fireEvent.click(button(kotlinButton));
    expect((await problems().findByRole("alert")).textContent).toMatch(message);
    expect(button(kotlinButton).disabled).toBe(false);
    expect(model.getValue()).toBe(kotlinSource);
    expect(save).not.toHaveBeenCalled();
  },
);

it("Kotlin 本文が UTF-8 で 1 MiB を1バイト超えた場合に検査を起動しない", async () => {
  const text = "/*" + "文".repeat(349_524) + "*/X";
  expect(new TextEncoder().encode(text)).toHaveLength(1_048_577);
  const { model } = await openFile(kotlinPath, text);
  fireEvent.click(button(kotlinButton));
  expect(problems().getByRole("alert").textContent).toContain(
    "本文が 1 MiB を超えています。",
  );
  expect(invoke.mock.calls.some(([method]) => method === "checkKotlin")).toBe(
    false,
  );
  expect(model.getValue()).toBe(text);
});

it("Kotlin の指摘の版を照合できない場合は、その指摘の位置へ移動しない", async () => {
  const { pane, model } = await openFile(kotlinPath, kotlinSource);
  act(() => pane.setPosition({ lineNumber: 1, column: 1 }));
  editor.setModelMarkers(model, "grove-kotlin", [
    {
      message: "状態を確認できない Kotlin 診断",
      severity: MarkerSeverity.Error,
      startLineNumber: 2,
      startColumn: 5,
      endLineNumber: 2,
      endColumn: 6,
    },
  ]);
  fireEvent.click(button(/問題/));
  fireEvent.click(
    await problems().findByRole("button", {
      name: /状態を確認できない Kotlin 診断/,
    }),
  );
  expect(pane.getPosition()).toMatchObject({ lineNumber: 1, column: 1 });
});

it("SQL の未保存の本文は一時 DB で実行し、表を表示して閉じられる", async () => {
  const { pane, model, save } = await openFile(
    "query.sql",
    "SELECT 1 AS total;",
  );
  const updated = "SELECT 2 + 3 AS total;";
  act(() => pane.getModel()?.setValue(updated));
  fireEvent.click(button("一時DBで実行"));
  expect(
    await screen.findByText("一時 SQLite ・ 実行ごとに初期化"),
  ).toBeTruthy();
  expect(sqlQueries).toHaveBeenCalledWith({ source: updated, english: false });
  expect(
    await screen.findByRole("columnheader", { name: "total" }),
  ).toBeTruthy();
  expect(screen.getByRole("cell", { name: "5" })).toBeTruthy();
  fireEvent.click(button("閉じる"));
  expect(screen.queryByRole("table")).toBeNull();
  expect(model.getValue()).toBe(updated);
  expect(save).not.toHaveBeenCalled();
});

it("Markdown と追加のプレビュー拡張を切り替え、無効にした拡張のプレビューを閉じる", async () => {
  const text = "# メモ";
  const { setPlugins, model, save } = await openFile("notes.md", text);
  const builtIn = install(markdown);
  const custom = install({
    ...markdown,
    id: "test.notes",
    name: "メモプレビュー",
  });
  setPlugins([builtIn, custom]);
  vi.mocked(execute)
    .mockResolvedValueOnce(text)
    .mockResolvedValueOnce("# 拡張の表示");
  fireEvent.click(button("プレビュー"));
  expect(await screen.findByRole("heading", { name: "メモ" })).toBeTruthy();
  expect(execute).toHaveBeenCalledWith(
    builtIn,
    "preview",
    { document: text },
    expect.any(AbortSignal),
  );
  fireEvent.click(button("メモプレビュー"));
  expect(
    await screen.findByRole("heading", { name: "拡張の表示" }),
  ).toBeTruthy();
  expect(execute).toHaveBeenLastCalledWith(
    custom,
    "preview",
    { document: text },
    expect.any(AbortSignal),
  );
  setPlugins([builtIn]);
  expect(screen.queryByRole("heading", { name: "拡張の表示" })).toBeNull();
  expect(button("プレビュー")).toBeTruthy();
  expect(model.getValue()).toBe(text);
  expect(save).not.toHaveBeenCalled();
});

it("ドキュメント整形はエディターの本文に反映し、保存しない", async () => {
  const { model, save } = await openFile("notes.json", "{}");
  const formatted = '{\n  "author": "Grove"\n}';
  const provider = languages.registerDocumentFormattingEditProvider("json", {
    provideDocumentFormattingEdits: (current) => [
      { range: current.getFullModelRange(), text: formatted },
    ],
  });
  try {
    fireEvent.click(button("整形"));
    await waitFor(() => expect(model.getValue()).toBe(formatted));
    expect(save).not.toHaveBeenCalled();
  } finally {
    provider.dispose();
  }
});

it.each([
  { path: javaPath, text: javaSource, action: "構文検査", method: "diagnose" },
  {
    path: kotlinPath,
    text: kotlinSource,
    action: kotlinButton,
    method: "checkKotlin",
  },
])(
  "$path のモデルが外れている間は検査を始めない",
  async ({ path, text, action, method }) => {
    const { model, pane } = await openFile(path, text);
    try {
      act(() => pane.setModel(null));
      fireEvent.click(button(action));
      expect(invoke.mock.calls.some(([name]) => name === method)).toBe(false);
      expect(screen.queryByRole("region", { name: "問題" })).toBeNull();
    } finally {
      act(() => pane.setModel(model));
    }
  },
);

it("Kotlin の応答がモデルの切り替えに間に合わなかった場合は新しいモデルに指摘を付けない", async () => {
  const { model, pane } = await openFile(kotlinPath, kotlinSource);
  const pending = deferred<KotlinResult>();
  invoke.mockReturnValueOnce(pending.promise);
  fireEvent.click(button(kotlinButton));
  const anotherModel = editor.createModel("fun next() {}\n", "kotlin");
  try {
    act(() => pane.setModel(anotherModel));
    await act(async () => pending.resolve(kotlinResponse));
    expect(editor.getModelMarkers({ resource: anotherModel.uri })).toEqual([]);
    expect(editor.getModelMarkers({ resource: model.uri })).toEqual([]);
    expect(
      problems().queryByRole("button", { name: /Unresolved reference/ }),
    ).toBeNull();
  } finally {
    act(() => pane.setModel(model));
    anotherModel.dispose();
  }
});

it("Kotlin の編集通知が届かなくても版を照合して古い指摘を表示しない", async () => {
  const { model, pane } = await openFile(kotlinPath, kotlinSource);
  const replacement = editor.createModel(kotlinSource, "kotlin");
  const pending = deferred<KotlinResult>();
  try {
    // Monaco can replace the attached model while the file's event subscription
    // still tracks the previous model. An edit of the replacement has no clear event.
    act(() => pane.setModel(replacement));
    invoke.mockReturnValueOnce(pending.promise);
    fireEvent.click(button(kotlinButton));
    const { text } = kotlinRequest();
    expect(text).toBe(kotlinSource);

    const corrected = "fun report() {}\n";
    act(() => replacement.setValue(corrected));
    expect(problems().getByText("検査中…")).toBeTruthy();
    expect(
      invoke.mock.calls.some(([method]) => method === "cancelKotlinCheck"),
    ).toBe(false);
    await act(async () => pending.resolve(kotlinResponse));
    expect(problems().getByText(/検査中に内容が変わりました/)).toBeTruthy();
    expect(editor.getModelMarkers({ resource: replacement.uri })).toEqual([]);
    expect(pane.getValue()).toBe(corrected);
  } finally {
    act(() => pane.setModel(model));
    replacement.dispose();
  }
});
