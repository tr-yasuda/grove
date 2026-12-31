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
import type { ShellCheckResult } from "../../../src/modules/editor/shellCheck.ts";
import { deferred } from "../../../test/deferred.ts";
import { stubMonacoEnvironment } from "../../../test/monacoEnvironment.ts";
import { ActivePlugins, markdown } from "../plugins/bundled.ts";
import { install } from "../plugins/installation.ts";
import { execute } from "../plugins/runtime.ts";
import { getDraft, putDraft } from "./drafts.ts";
import { FileEditor } from "./FileEditor.tsx";
import type { OpenMarkdownLink } from "./LiveMarkdown.tsx";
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
  localStorage.clear();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  localStorage.removeItem("grove.markdownPreview.textSize");
});

async function openFile(
  path: string,
  text: string,
  openMarkdownLink?: OpenMarkdownLink,
) {
  const save = vi.fn().mockResolvedValue(undefined);
  const defaultPlugins = [install(markdown)];
  const file = (plugins = defaultPlugins, savedText = text) => (
    <ActivePlugins.Provider value={plugins}>
      <SnippetLibrary>
        <FileEditor
          session={sessionId}
          path={path}
          after={savedText}
          onSave={save}
          openLocation={async () => false}
          openMarkdownLink={openMarkdownLink}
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
    receiveSavedText: (savedText: string) =>
      view.rerender(file(defaultPlugins, savedText)),
    setPlugins: (plugins: typeof defaultPlugins) =>
      view.rerender(file(plugins)),
  };
}

function button(name: string | RegExp) {
  return screen.getByRole<HTMLButtonElement>("button", { name });
}

function mockMarkdownWidth(pane: editor.ICodeEditor, width: number) {
  const layout = pane.getContainerDomNode().parentElement;
  if (!layout) throw Error("原稿を表示できませんでした。");
  const measureWidth = vi
    .spyOn(layout, "clientWidth", "get")
    .mockReturnValue(width);
  return { layout, measureWidth };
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

const shellCheckLabel = "ShellCheck で検査";
const shellPath = "bin/deploy.sh";
const shellDraft = '#!/bin/bash\n\tprintf "😺%s" $1\n';
const shellFinding = {
  line: 2,
  endLine: 2,
  column: 16,
  endColumn: 18,
  level: "info",
  code: 2086,
  message: "Double quote to prevent globbing and word splitting.",
} as const;
const shellResult = {
  kind: "checked",
  diagnostics: [shellFinding],
  total: 1,
} satisfies ShellCheckResult;

it("拡張子のないシェルには検査を出し、本文から shebang を外すと隠す", async () => {
  const { model } = await openFile("bin/deploy", "hello\n");
  expect(screen.queryByRole("button", { name: shellCheckLabel })).toBeNull();
  act(() => model.setValue("#!/usr/bin/env --split-string=ksh93 -e\nhello\n"));
  expect(button(shellCheckLabel)).toBeTruthy();
  act(() => model.setValue("#!/bin/bats\nhello\n"));
  expect(button(shellCheckLabel)).toBeTruthy();
  act(() => model.setValue("#!/usr/bin/env python bash\nhello\n"));
  expect(screen.queryByRole("button", { name: shellCheckLabel })).toBeNull();
});

it("拡張子のないファイルでは保存中に追加した shebang で検査できる", async () => {
  const { model, save, receiveSavedText } = await openFile(
    "bin/deploy",
    "printf ready\n",
  );
  const saved = "printf next\n";
  const pending = deferred<void>();
  save.mockReturnValueOnce(pending.promise);
  act(() => model.setValue(saved));
  fireEvent.click(button(/^保存$/u));
  expect(save).toHaveBeenCalledWith(saved, expect.anything(), undefined);
  const text = "#!/bin/bash\n" + saved;
  act(() => model.setValue(text));
  expect(button(shellCheckLabel)).toBeTruthy();
  await act(async () => {
    receiveSavedText(saved);
    pending.resolve();
  });
  invoke.mockResolvedValueOnce({
    kind: "checked",
    total: 0,
    diagnostics: [],
  } satisfies ShellCheckResult);
  fireEvent.click(button(shellCheckLabel));
  expect(invoke).toHaveBeenLastCalledWith(
    "checkShell",
    sessionId,
    "bin/deploy",
    expect.any(String),
    text,
  );
  expect(model.getValue()).toBe(text);
});

it("未保存本文と BOM を検査し、該当行に移動しても保存しない", async () => {
  const { pane, model, save } = await openFile(
    shellPath,
    "\uFEFF#!/bin/bash\n",
  );
  act(() => model.setValue("\uFEFF" + shellDraft));
  invoke.mockResolvedValueOnce(shellResult);
  fireEvent.click(button(shellCheckLabel));
  expect(invoke).toHaveBeenLastCalledWith(
    "checkShell",
    sessionId,
    shellPath,
    expect.stringMatching(/^[0-9a-f-]{36}$/u),
    "\uFEFF" + shellDraft,
  );
  fireEvent.click(
    await problems().findByRole("button", { name: /2:16.*情報.*SC2086/ }),
  );
  expect(pane.getPosition()).toMatchObject({ lineNumber: 2, column: 16 });
  expect(model.getValue(undefined, true)).toBe("\uFEFF" + shellDraft);
  expect(save).not.toHaveBeenCalled();
});

it("検査中に編集すると前の応答を捨て、新しい本文の検査を受け付ける", async () => {
  const { pane, model } = await openFile(shellPath, shellDraft);
  const delayed = deferred<ShellCheckResult>();
  invoke.mockReturnValueOnce(delayed.promise);
  fireEvent.click(button(shellCheckLabel));
  const request = invoke.mock.lastCall?.[3];
  expect(typeof request).toBe("string");
  expect(problems().getByText("ShellCheck で検査中…")).toBeTruthy();
  act(() => model.setValue("#!/bin/bash\nprintf ok\n"));
  expect(invoke).toHaveBeenLastCalledWith(
    "cancelShellCheck",
    sessionId,
    request,
  );
  expect(problems().getByText(/検査中に本文が変わりました/)).toBeTruthy();
  await act(async () => delayed.resolve(shellResult));
  expect(problems().queryByRole("button", { name: /SC2086/ })).toBeNull();
  expect(pane.getValue()).toContain("printf ok");
  invoke.mockResolvedValueOnce({
    kind: "checked",
    total: 0,
    diagnostics: [],
  } satisfies ShellCheckResult);
  fireEvent.click(button(shellCheckLabel));
  expect(
    await problems().findByText("ShellCheck の指摘はありません。"),
  ).toBeTruthy();
});

it("本文の版を照合できない ShellCheck の指摘ではカーソルを動かさない", async () => {
  const { pane, model } = await openFile(shellPath, shellDraft);
  act(() => pane.setPosition({ lineNumber: 1, column: 1 }));
  editor.setModelMarkers(model, "grove-shellcheck", [
    {
      message: "版の記録がない ShellCheck 診断",
      source: "ShellCheck",
      severity: MarkerSeverity.Hint,
      startLineNumber: 2,
      startColumn: 16,
      endLineNumber: 2,
      endColumn: 18,
    },
  ]);
  fireEvent.click(button(/問題/));
  fireEvent.click(
    await problems().findByRole("button", {
      name: /スタイル.*版の記録がない ShellCheck 診断/,
    }),
  );
  expect(pane.getPosition()).toMatchObject({ lineNumber: 1, column: 1 });
});

it.each([
  ["changed", /ファイルを確認できませんでした/],
  ["unavailable", /PATH を確認してください/],
  ["inputLimit", /本文が 1 MiB を超えています/],
  ["outputLimit", /出力が上限を超えました/],
  ["timeout", /時間切れになりました/],
  ["cancelled", /検査を中止しました/],
  ["invalidOutput", /診断結果を読み取れませんでした/],
  ["failed", /検査に失敗しました/],
] as const)(
  "ShellCheck が %s を返すと操作を再試行できる",
  async (kind, message) => {
    const { model, save } = await openFile(shellPath, shellDraft);
    if (kind === "failed") invoke.mockRejectedValueOnce(new Error("IPC cut"));
    else invoke.mockResolvedValueOnce({ kind } satisfies ShellCheckResult);
    fireEvent.click(button(shellCheckLabel));
    expect((await problems().findByRole("alert")).textContent).toMatch(message);
    expect(problems().queryByRole("button", { name: /SC2086/ })).toBeNull();
    expect(button(shellCheckLabel).getAttribute("aria-disabled")).toBe("false");
    expect(model.getValue()).toBe(shellDraft);
    expect(save).not.toHaveBeenCalled();
  },
);

it("1 MiB を1バイト超えるシェル本文を IPC に渡さず、編集を保持する", async () => {
  const text = "文".repeat(349_525) + "ab";
  expect(new TextEncoder().encode(text)).toHaveLength(1_048_577);
  const { model, save } = await openFile(shellPath, text);
  fireEvent.click(button(shellCheckLabel));
  expect(problems().getByRole("alert").textContent).toContain(
    "本文が 1 MiB を超えています。",
  );
  expect(invoke.mock.calls.some(([method]) => method === "checkShell")).toBe(
    false,
  );
  expect(model.getValue()).toBe(text);
  expect(save).not.toHaveBeenCalled();
});

it("ShellCheck の指摘を絞った場合は表示した件数と合計を知らせる", async () => {
  await openFile(shellPath, shellDraft);
  const diagnostics = Array.from({ length: 100 }, (_, index) => ({
    ...shellFinding,
    code: 2000 + index,
  }));
  invoke.mockResolvedValueOnce({
    kind: "checked",
    diagnostics,
    total: 101,
  } satisfies ShellCheckResult);
  fireEvent.click(button(shellCheckLabel));
  expect(await problems().findByText(/101 件のうち、先頭 100 件/)).toBeTruthy();
  expect(problems().getAllByRole("button")).toHaveLength(100);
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

it("同梱と追加の Markdown プレビューで文字サイズを共有し、無効にした拡張の表示を閉じる", async () => {
  const text = "# メモ";
  const { setPlugins, model, save } = await openFile("notes.md", text);
  const builtIn = install(markdown);
  const custom = install({
    ...markdown,
    id: "test.notes",
    name: "メモプレビュー",
  });
  setPlugins([builtIn, custom]);
  vi.mocked(execute).mockResolvedValueOnce("# 拡張の表示");
  fireEvent.click(button("プレビュー"));
  expect(await screen.findByRole("heading", { name: "メモ" })).toBeTruthy();
  const size = () =>
    screen.getByRole<HTMLSelectElement>("combobox", { name: "文字サイズ" });
  fireEvent.change(size(), { target: { value: "24" } });
  act(() => model.setValue("# 最新"));
  expect(await screen.findByRole("heading", { name: "最新" })).toBeTruthy();
  expect(
    screen.getByRole("heading", { name: "最新" }).closest("[inert]"),
  ).toBeNull();
  expect(execute).not.toHaveBeenCalled();
  act(() => model.setValue(text));
  fireEvent.click(button("メモプレビュー"));
  const output = await screen.findByRole("heading", { name: "拡張の表示" });
  expect(size().value).toBe("24");
  expect(output.parentElement?.style.fontSize).toBe("24px");
  fireEvent.change(size(), { target: { value: "18" } });
  expect(output.parentElement?.style.fontSize).toBe("18px");
  expect(screen.getByRole("heading", { name: "拡張の表示" })).toBe(output);
  expect(execute).toHaveBeenCalledExactlyOnceWith(
    custom,
    "preview",
    { document: text },
    expect.any(AbortSignal),
  );
  setPlugins([builtIn]);
  expect(screen.queryByRole("heading", { name: "拡張の表示" })).toBeNull();
  fireEvent.click(button("プレビュー"));
  expect(size().value).toBe("18");
  expect(model.getValue()).toBe(text);
  expect(save).not.toHaveBeenCalled();
});

it("Markdown の文字サイズを変えると表示中の本文に反映し、次に開いたときも使う", async () => {
  const source = "# プレビュー本文";
  const { model, save } = await openFile("notes.md", source);
  const size = () =>
    screen.getByRole<HTMLSelectElement>("combobox", { name: "文字サイズ" });
  fireEvent.click(button("プレビュー"));
  const heading = await screen.findByRole("heading", {
    name: "プレビュー本文",
  });
  expect(size().value).toBe("14");
  expect(heading.parentElement?.style.fontSize).toBe("14px");

  fireEvent.change(size(), { target: { value: "20" } });
  expect(heading.parentElement?.style.fontSize).toBe("20px");
  expect(screen.getByRole("heading", { name: "プレビュー本文" })).toBe(heading);
  expect(model.getValue()).toBe(source);
  expect(save).not.toHaveBeenCalled();

  fireEvent.click(button("閉じる"));
  fireEvent.click(button("プレビュー"));
  expect(size().value).toBe("20");
  const reopened = await screen.findByRole("heading", {
    name: "プレビュー本文",
  });
  expect(reopened.parentElement?.style.fontSize).toBe("20px");
});

it("Markdown の原稿とプレビューを並べ替えても編集中の本文と選択が残る", async () => {
  const { pane, model, save } = await openFile("notes.md", "# 連絡\n\n下書き");
  const host = pane.getContainerDomNode();
  const { layout } = mockMarkdownWidth(pane, 900);
  act(() => {
    model.setValue("# 明日の連絡\n\n下書き");
    pane.setSelection({
      startLineNumber: 3,
      startColumn: 1,
      endLineNumber: 3,
      endColumn: 4,
    });
  });
  const selection = pane.getSelection();
  fireEvent.click(button("プレビュー"));
  const heading = await screen.findByRole("heading", { name: "明日の連絡" });
  const sync = screen.getByRole("checkbox", { name: "スクロールを同期" });
  fireEvent.click(sync);
  expect(layout.getAttribute("data-markdown-layout")).toBe("stacked");
  fireEvent.click(button("左右に並べる"));
  expect(layout.getAttribute("data-markdown-layout")).toBe("side-by-side");
  expect(host.parentElement).toBe(layout);
  expect(layout.contains(heading)).toBe(true);
  expect(screen.getByRole("checkbox", { name: "スクロールを同期" })).toBe(sync);
  expect(sync).toHaveProperty("checked", false);
  expect(editor.getEditors()).toContain(pane);
  expect(pane.getModel()).toBe(model);
  expect(model.getValue()).toBe("# 明日の連絡\n\n下書き");
  expect(pane.getSelection()).toEqual(selection);
  expect(save).not.toHaveBeenCalled();
  fireEvent.click(button("上下に並べる"));
  expect(layout.getAttribute("data-markdown-layout")).toBe("stacked");
});

it("原稿とプレビューを置く場所が狭くなると上下に戻り、広げると左右に戻る", async () => {
  let resizeLayout: (() => void) | undefined;
  vi.stubGlobal(
    "ResizeObserver",
    class {
      readonly notify: () => void;
      constructor(notify: () => void) {
        this.notify = notify;
      }
      observe(element: Element) {
        if (element.classList.contains("gc-markdown-editor-layout"))
          resizeLayout = this.notify;
      }
      disconnect() {}
    },
  );
  const { pane } = await openFile("notes.md", "# 連絡");
  const { layout, measureWidth } = mockMarkdownWidth(pane, 639);
  expect(resizeLayout).toBeUndefined();
  fireEvent.click(button("プレビュー"));
  await screen.findByRole("heading", { name: "連絡" });
  const toggle = button("左右に並べる");
  expect(toggle.getAttribute("aria-disabled")).toBe("true");
  const hint = screen.getByText("エディターを広げてください。");
  expect(toggle.getAttribute("aria-describedby")).toBe(hint.id);
  fireEvent.click(toggle);
  act(() => {
    measureWidth.mockReturnValue(640);
    resizeLayout?.();
  });
  expect(toggle.hasAttribute("aria-disabled")).toBe(false);
  expect(layout.getAttribute("data-markdown-layout")).toBe("stacked");
  fireEvent.click(toggle);
  expect(layout.getAttribute("data-markdown-layout")).toBe("side-by-side");
  act(() => {
    measureWidth.mockReturnValue(639);
    resizeLayout?.();
  });
  expect(layout.getAttribute("data-markdown-layout")).toBe("stacked");
  expect(button("左右に並べる")).toBe(toggle);
  expect(toggle.getAttribute("aria-disabled")).toBe("true");
  act(() => {
    measureWidth.mockReturnValue(640);
    resizeLayout?.();
  });
  expect(layout.getAttribute("data-markdown-layout")).toBe("side-by-side");
  expect(button("上下に並べる")).toBe(toggle);
  expect(screen.queryByText("エディターを広げてください。")).toBeNull();
});

it("狭いエディターで別の Markdown を開いても記録した左右表示を引き継ぐ", async () => {
  const first = await openFile("notes.md", "# 連絡");
  const { layout: firstLayout } = mockMarkdownWidth(first.pane, 900);
  fireEvent.click(button("プレビュー"));
  fireEvent.click(button("左右に並べる"));
  expect(firstLayout.getAttribute("data-markdown-layout")).toBe("side-by-side");
  first.unmount();

  const narrow = await openFile("other.markdown", "# 確認");
  const { layout: narrowLayout } = mockMarkdownWidth(narrow.pane, 420);
  fireEvent.click(button("プレビュー"));
  expect(narrowLayout.getAttribute("data-markdown-layout")).toBe("stacked");
  narrow.unmount();

  const wide = await openFile("other.markdown", "# 確認");
  const { layout: wideLayout } = mockMarkdownWidth(wide.pane, 900);
  fireEvent.click(button("プレビュー"));
  await screen.findByRole("heading", { name: "確認" });
  expect(wideLayout.getAttribute("data-markdown-layout")).toBe("side-by-side");
});

it("Markdown の更新を待つ間に閉じるか拡張を無効にすると古い本文は戻らない", async () => {
  const { model, setPlugins, save } = await openFile("notes.md", "# 古い本文");
  fireEvent.click(button("プレビュー"));
  await screen.findByRole("heading", { name: "古い本文" });
  act(() => model.setValue("# 変更中"));
  fireEvent.click(button("閉じる"));
  fireEvent.click(button("プレビュー"));
  await screen.findByRole("heading", { name: "変更中" });
  act(() => model.setValue("# 変更後"));
  setPlugins([]);
  expect(
    screen.queryByRole("region", { name: "Markdown プレビュー" }),
  ).toBeNull();
  expect(save).not.toHaveBeenCalled();
});
it.each(["x".repeat(32769), "a\n".repeat(1024)])(
  "大きな文書は手動で更新し、短い本文に戻すと再び追従する %#",
  async (body) => {
    const { model, save } = await openFile("notes.md", "# 初期");
    fireEvent.click(button("プレビュー"));
    await screen.findByRole("heading", { name: "初期" });
    act(() => model.setValue("# 大きい\n\n" + body));
    fireEvent.click(await screen.findByRole("button", { name: "表示を更新" }));
    await screen.findByRole("heading", { name: "大きい" });
    act(() => model.setValue("# 短い"));
    await screen.findByRole("heading", { name: "短い" });
    expect(screen.queryByRole("button", { name: "表示を更新" })).toBeNull();
    expect(save).not.toHaveBeenCalled();
  },
);
it("更新待ちのモデルが別の本文に切り替わると Markdown の表示を閉じる", async () => {
  const { pane, model } = await openFile("notes.md", "# 現在");
  fireEvent.click(button("プレビュー"));
  await screen.findByRole("heading", { name: "現在" });
  const next = editor.createModel("# 別のモデル", "markdown");
  try {
    act(() => {
      model.setValue("# 変更");
      pane.setModel(next);
    });
    expect(
      screen.queryByRole("region", { name: "Markdown プレビュー" }),
    ).toBeNull();
    expect(button("プレビュー")).toBeTruthy();
  } finally {
    act(() => pane.setModel(model));
    next.dispose();
  }
});
it.each([true, false])(
  "変換中は Markdown の更新を保留し確定後に最新の見出しを表示する（直前の入力 %s）",
  async (before) => {
    const { pane, model } = await openFile("notes.md", "# 開始");
    fireEvent.click(button("プレビュー"));
    await screen.findByRole("heading", { name: "開始" });
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      act(() => {
        pane.trigger("keyboard", "compositionStart", undefined);
        pane.trigger("keyboard", "compositionEnd", undefined);
        if (before) model.setValue("# 変更前");
        pane.trigger("keyboard", "compositionStart", undefined);
        model.setValue("# にほん");
        vi.advanceTimersByTime(500);
      });
      expect(screen.getByRole("heading", { name: "開始" })).toBeTruthy();
      expect(screen.queryByRole("heading", { name: "にほん" })).toBeNull();
      act(() => {
        model.setValue("# 日本");
        pane.trigger("keyboard", "compositionEnd", undefined);
        vi.advanceTimersByTime(500);
      });
      expect(screen.getByRole("heading", { name: "日本" })).toBeTruthy();
    } finally {
      vi.useRealTimers();
    }
  },
);
it("第三者の Markdown 拡張は本文を編集すると閉じ、自動実行しない", async () => {
  const { model, setPlugins } = await openFile("notes.md", "# 初期");
  setPlugins([
    install({ ...markdown, id: "test.notes", name: "拡張プレビュー" }),
  ]);
  vi.mocked(execute).mockResolvedValue("# 外部");
  fireEvent.click(button("拡張プレビュー"));
  await screen.findByRole("heading", { name: "外部" });
  act(() => model.setValue("# 変化"));
  expect(screen.queryByRole("heading", { name: "外部" })).toBeNull();
  expect(execute).toHaveBeenCalledTimes(1);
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
it("手動更新する長さの Markdown でも Undo で表示中の版に戻ると再度操作できる", async () => {
  const { model } = await openFile(
    "notes.md",
    "# 見出し\n\n" + "x".repeat(33000),
  );
  fireEvent.click(button("プレビュー"));
  await screen.findByRole("heading", { name: "見出し" });
  act(() => {
    model.pushStackElement();
    model.pushEditOperations(
      [],
      [
        {
          range: model.getFullModelRange(),
          text: "# 変更中\n\n" + "y".repeat(33000),
        },
      ],
      () => null,
    );
    model.pushStackElement();
  });
  expect(
    await screen.findByRole("button", { name: "表示を更新" }),
  ).toBeTruthy();
  await act(async () => {
    await model.undo();
  });
  expect(screen.queryByRole("button", { name: "表示を更新" })).toBeNull();
  expect(
    screen.getByRole("heading", { name: "見出し" }).closest("[inert]"),
  ).toBeNull();
});
it("プレビューの同期を切ったまま表示を更新し、閉じて開き直すと同期を再開する", async () => {
  const { model, save } = await openFile("notes.md", "# 連絡");
  const sync = () => screen.getByRole("checkbox", { name: "スクロールを同期" });
  fireEvent.click(button("プレビュー"));
  await screen.findByRole("heading", { name: "連絡" });
  expect(sync()).toHaveProperty("checked", true);
  fireEvent.click(sync());
  act(() => model.setValue("# 修正後"));
  await screen.findByRole("heading", { name: "修正後" });
  expect(sync()).toHaveProperty("checked", false);
  fireEvent.click(button("閉じる"));
  expect(
    screen.queryByRole("checkbox", { name: "スクロールを同期" }),
  ).toBeNull();
  fireEvent.click(button("プレビュー"));
  expect(sync()).toHaveProperty("checked", true);
  expect(save).not.toHaveBeenCalled();
});

it("前の表示を更新する瞬間に次の編集が届いても、入力を止めると最後の版を表示する", async () => {
  const { model } = await openFile("notes.md", "# 初版");
  fireEvent.click(button("プレビュー"));
  await screen.findByRole("heading", { name: "初版" });
  vi.useFakeTimers();
  try {
    act(() => model.setValue("# 二版"));
    act(() => {
      vi.advanceTimersByTime(200);
      model.setValue("# 最新版");
    });
    act(() => vi.advanceTimersByTime(200));
    expect(screen.getByRole("heading", { name: "最新版" })).toBeTruthy();
  } finally {
    vi.useRealTimers();
  }
});

it("同じ文書は保存せずプレビュー内へ移り、別の文書を開く前に新しい操作で読み込みを中止する", async () => {
  const open = vi.fn<OpenMarkdownLink>().mockResolvedValue(false);
  const { model, unmount } = await openFile(
    "guide/index.md",
    '[手順](../手順.md#導入-1 "著者の説明") [設定](setup.txt) [戻る](./index.md#目次) [先頭](index.md) [外部](https://example.invalid)\n\n# 目次',
    open,
  );
  fireEvent.click(button("プレビュー"));
  const link = await screen.findByRole("link", { name: "手順" });
  expect(screen.getAllByRole("link")).toHaveLength(4);
  expect(link.hasAttribute("href")).toBe(false);
  expect(link.title).toBe("著者の説明");
  expect(link.getAttribute("aria-description")).toBe(
    "原稿を開く · 手順.md#導入-1",
  );
  expect(screen.getByRole("link", { name: "設定" }).title).toBe(
    "原稿を開く · guide/setup.txt",
  );
  fireEvent.keyDown(link, { key: "Enter", isComposing: true });
  expect(open).not.toHaveBeenCalled();
  fireEvent.keyDown(link, { key: "Enter" });
  const [path, resolve, signal, report] = open.mock.calls[0];
  expect(path).toBe("手順.md");
  expect(resolve?.("> # 導入\n\n# 導入")).toBe(3);
  expect(resolve?.("\uFEFF# 導入\n\n## 導入")).toBe(3);
  expect(resolve?.("# 導入")).toBeUndefined();
  expect(() => resolve?.("# 導入\n" + "a".repeat(524289))).toThrow(RangeError);
  expect(() =>
    resolve?.(
      "a|".repeat(101) + "\n" + "-|".repeat(101) + "\n" + "a\n".repeat(100),
    ),
  ).toThrow(RangeError);
  act(() => report("見出しがありません"));
  const preview = within(link.closest<HTMLElement>(".gc-live-markdown")!);
  expect(preview.getByRole("alert").textContent).toContain(
    "見出しがありません",
  );
  fireEvent.click(screen.getByRole("link", { name: "戻る" }));
  expect(document.activeElement).toBe(
    screen.getByRole("heading", { name: "目次" }),
  );
  expect(open).toHaveBeenCalledTimes(1);
  expect(signal.aborted).toBe(true);
  act(() => report("古いエラー"));
  const panel = link.closest<HTMLElement>(".document-preview")!;
  panel.scrollTop = 100;
  fireEvent.click(screen.getByRole("link", { name: "先頭" }));
  expect(panel.scrollTop).toBe(0);
  expect(document.activeElement).toBe(panel);
  expect(preview.queryByRole("alert")).toBeNull();
  fireEvent.click(screen.getByRole("link", { name: "設定" }));
  expect(open.mock.calls[1].slice(0, 2)).toEqual([
    "guide/setup.txt",
    undefined,
  ]);
  act(() => model.setValue("[次](other.md)"));
  expect(open.mock.calls[1][2].aborted).toBe(true);
  fireEvent.click(await screen.findByRole("link", { name: "次" }));
  unmount();
  expect(open.mock.calls[2][2].aborted).toBe(true);
});
