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
import { editor } from "monaco-editor/editor/editor.api.js";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { deferred } from "../../../test/deferred.ts";
import { stubMonacoEnvironment } from "../../../test/monacoEnvironment.ts";
import { getDraft, putDraft } from "./drafts.ts";
import { FileEditor } from "./FileEditor.tsx";
import type { PnpmPathsReply, PnpmPathsRequest } from "./pnpmPathsProtocol.ts";
import { SnippetLibrary } from "./SnippetLibrary.tsx";

vi.mock("./drafts.ts", () => ({ getDraft: vi.fn(), putDraft: vi.fn() }));

const { workers, PnpmAnalysis } = vi.hoisted(() => {
  const workers: PnpmAnalysis[] = [];
  class PnpmAnalysis {
    onmessage?: (event: MessageEvent<PnpmPathsReply>) => void;
    onerror?: () => void;
    postMessage = vi.fn<(request: PnpmPathsRequest) => void>();
    terminate = vi.fn();
    constructor() {
      workers.push(this);
    }
    reply(reply: PnpmPathsReply) {
      this.onmessage?.(new MessageEvent("message", { data: reply }));
    }
  }
  return { workers, PnpmAnalysis };
});
vi.mock("./pnpmPaths.worker.ts?worker", () => ({ default: PnpmAnalysis }));

const session = "billing";
const path = "src/invoice.ts";
const cwd = "/worktrees/billing";
const source = "const total=2\r\n";
const formatted = "const total = 2;\r\n";
const invoke = vi.fn<Window["grove"]["invoke"]>();
const eslint = {
  tool: "ESLint",
  prepare: "prepareEslint",
  run: "runEslint",
  cancel: "cancelEslint",
  start: "ESLint の修正を確認",
  approve: "ESLint の自動修正を実行",
  stop: "ESLint を中止",
  preview: "ESLint の修正差分",
  applied: "修正を適用しました。エディターで元に戻せます。",
  target: {
    cwd,
    token: "eslint-confirmation",
    executable: `${cwd}/node_modules/.bin/eslint`,
    executionDirectory: `${cwd}/src`,
    config: `${cwd}/src/eslint.config.mjs`,
    inputLimitBytes: 1024 * 1024,
  },
  result: { kind: "fixed", text: formatted, total: 0, issues: [] },
  mode: ["fix"],
};
const prettier = {
  tool: "Prettier",
  prepare: "preparePrettier",
  run: "runPrettier",
  cancel: "cancelPrettier",
  start: "Prettier で整形",
  approve: "Prettier を実行",
  stop: "Prettier を中止",
  preview: "整形の差分",
  applied: "整形を適用しました。エディターで元に戻せます。",
  target: {
    cwd,
    token: "prettier-confirmation",
    entry: `${cwd}/node_modules/prettier/index.mjs`,
    version: "3.8.1",
    configPaths: [`${cwd}/.prettierrc`],
    inputLimitBytes: 1024 * 1024,
  },
  result: {
    kind: "formatted",
    text: formatted.replaceAll("\r\n", "\n"),
    config: `${cwd}/.prettierrc`,
  },
  mode: [],
};

beforeEach(() => {
  vi.mocked(getDraft).mockResolvedValue(undefined);
  vi.mocked(putDraft).mockResolvedValue(false);
  workers.length = 0;
  invoke.mockReset().mockResolvedValue({});
  vi.stubGlobal("grove", { invoke, on: () => () => {} });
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
  Reflect.deleteProperty(HTMLDialogElement.prototype, "showModal");
  Reflect.deleteProperty(HTMLDialogElement.prototype, "close");
  localStorage.clear();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

async function openFile(initial = source, filename = path) {
  const save = vi.fn().mockResolvedValue(undefined);
  const view = render(
    <SnippetLibrary>
      <FileEditor
        session={session}
        path={filename}
        after={initial}
        onSave={save}
        openLocation={async () => false}
        structureTreeOpen={false}
        setStructureTreeOpen={() => {}}
      />
    </SnippetLibrary>,
  );
  await screen.findByText("保存済み");
  const pane = editor
    .getEditors()
    .find((candidate) => view.container.contains(candidate.getDomNode()));
  const model = pane?.getModel();
  if (!pane || !model) throw Error("エディターを開けませんでした。");
  return { view, pane, model, save };
}
function click(name: string) {
  fireEvent.click(screen.getByRole("button", { name }));
}
async function negotiate(
  tool: typeof eslint | typeof prettier,
  inputLimitBytes = tool.target.inputLimitBytes,
) {
  invoke.mockImplementation(async (method) => {
    if (method === tool.prepare) return { ...tool.target, inputLimitBytes };
    if (method === tool.run) return tool.result;
    return undefined;
  });
  click(tool.start);
  const dialog = await screen.findByRole("dialog", { name: tool.approve });
  expect(within(dialog).getByText(path)).toBeTruthy();
  expect(within(dialog).getByText(cwd)).toBeTruthy();
  expect(invoke).toHaveBeenCalledWith(
    tool.prepare,
    session,
    path,
    ...tool.mode,
  );
  expect(invoke.mock.calls.some(([method]) => method === tool.run)).toBe(false);
  return within(dialog).getByRole("button", { name: tool.approve });
}

it("セルの入力中に本文の先頭へ行が追加されたら入力を保ち、取消後の保存も止める", async () => {
  const { model, pane, save } = await openFile(
    "id,name\n001,receipt",
    "orders.csv",
  );
  fireEvent.click(screen.getByRole("button", { name: "このファイルの操作" }));
  click("表で編集");
  const dialog = within(screen.getByRole("dialog", { name: "表で編集" }));
  fireEvent.click(dialog.getByRole("button", { name: "2 行 1 列" }));
  const input = dialog.getByRole<HTMLTextAreaElement>("textbox", {
    name: "2 行 1 列",
  });
  fireEvent.change(input, { target: { value: "009" } });
  act(() => {
    pane.setPosition({ lineNumber: 1, column: 1 });
    pane.trigger("keyboard", "type", { text: "batch,shipping\n" });
  });

  fireEvent.click(dialog.getByRole("button", { name: "確定" }));
  const warning = "本文の版が変わりました";
  const latest = "batch,shipping\nid,name\n001,receipt";
  expect(dialog.getByRole("alert").textContent).toContain(warning);
  expect(model.getValue()).toBe(latest);
  expect(input.value).toBe("009");

  fireEvent.click(dialog.getByRole("button", { name: "取消" }));
  expect(dialog.queryByRole("textbox")).toBeNull();
  expect(dialog.queryByRole("alert")).toBeNull();
  fireEvent.click(dialog.getByRole("button", { name: "保存" }));
  expect(dialog.getByRole("alert").textContent).toContain(warning);
  expect(model.getValue()).toBe(latest);
  expect(save).not.toHaveBeenCalled();
});

it.each([eslint, prettier])(
  "$tool の差分を適用して未保存の本文にし、一度のUndoで元のCRLF本文に戻る",
  async (tool) => {
    const { pane, model, save } = await openFile();
    const execute = vi.spyOn(pane, "executeEdits");
    fireEvent.click(await negotiate(tool));
    const preview = await screen.findByRole("dialog", { name: tool.preview });
    expect(invoke).toHaveBeenCalledWith(
      tool.run,
      session,
      path,
      tool.target.token,
      source,
      ...tool.mode,
    );
    expect(model.getValue()).toBe(source);
    const apply = within(preview).getByRole<HTMLButtonElement>("button", {
      name: "適用",
    });
    await waitFor(() => expect(apply.disabled).toBe(false));
    fireEvent.click(apply);
    expect(await screen.findByText(tool.applied)).toBeTruthy();
    expect(model.getValue()).toBe(formatted);
    expect(execute).toHaveBeenCalledTimes(1);
    expect(save).not.toHaveBeenCalled();
    await act(async () => {
      await model.undo();
    });
    expect(model.getValue()).toBe(source);
  },
);

it.each([eslint, prettier])(
  "$tool の結果が遅れて届いても、計算中に追記した内容へ古い結果を適用しない",
  async (tool) => {
    const pending = deferred<(typeof tool)["result"]>();
    const { pane, model, save } = await openFile();
    const approve = await negotiate(tool);
    invoke.mockImplementation(async (method) =>
      method === tool.run ? pending.promise : undefined,
    );
    fireEvent.click(approve);
    expect(await screen.findByRole("button", { name: tool.stop })).toBeTruthy();
    act(() => pane.trigger("keyboard", "type", { text: "// 追記\r\n" }));
    const draft = model.getValue();
    expect(draft).toContain("追記");
    await act(async () => pending.resolve(tool.result));
    expect(invoke).toHaveBeenCalledWith(
      tool.cancel,
      session,
      tool.target.token,
    );
    expect(screen.queryByRole("dialog", { name: tool.preview })).toBeNull();
    expect(model.getValue()).toBe(draft);
    expect(save).not.toHaveBeenCalled();
  },
);

it.each([eslint, prettier])(
  "$tool の実行をキャンセルすると承認を破棄し、本文を変えない",
  async (tool) => {
    const { model, save } = await openFile();
    await negotiate(tool);
    click("キャンセル");
    expect(
      await screen.findByRole("button", { name: tool.start }),
    ).toBeTruthy();
    expect(screen.queryByRole("dialog", { name: tool.approve })).toBeNull();
    expect(invoke).toHaveBeenCalledWith(
      tool.cancel,
      session,
      tool.target.token,
    );
    expect(invoke.mock.calls.some(([method]) => method === tool.run)).toBe(
      false,
    );
    expect(model.getValue()).toBe(source);
    expect(save).not.toHaveBeenCalled();
  },
);

it.each([eslint, prettier])(
  "$tool に渡す本文がバイト数上限を超えたら、承認後でもIPCを実行しない",
  async (tool) => {
    const { model } = await openFile("const 名称 = '売上';\n");
    // Real requests use 1 MiB. A small advertised bound isolates the UTF-8/UTF-16 distinction.
    fireEvent.click(await negotiate(tool, model.getValue().length));
    expect(await screen.findByText(/上限（1 MiB）を超えています/)).toBeTruthy();
    expect(invoke.mock.calls.some(([method]) => method === tool.run)).toBe(
      false,
    );
  },
);

const lockfile = `lockfileVersion: '9.0'
importers:
  .:
    dependencies:
      ledger:
        specifier: workspace:*
        version: link:apps/ledger
  apps/ledger:
    dependencies:
      rates:
        specifier: npm:@billing/rates@1.0.0
        version: '@billing/rates@1.0.0'
snapshots:
  '@billing/rates@1.0.0': {}
`;

function dependencyPanel() {
  return within(screen.getByRole("region", { name: "依存経路" }));
}
function dependencyQuery(value: string) {
  fireEvent.change(
    dependencyPanel().getByRole("textbox", { name: "パッケージ名" }),
    { target: { value } },
  );
}
function searchDependencies() {
  fireEvent.click(dependencyPanel().getByRole("button", { name: "検索" }));
}

it("pnpmの依存経路を作業中の本文から調べ、本文を変えたら古い応答を捨てて読み直す", async () => {
  const { pane, model, save } = await openFile(lockfile, "pnpm-lock.yaml");
  click("依存経路");
  const first = workers[0]!;
  expect(first.postMessage).toHaveBeenCalledWith({
    type: "load",
    text: lockfile,
  });
  expect(document.activeElement).toBe(
    dependencyPanel().getByRole("textbox", { name: "パッケージ名" }),
  );
  act(() => first.reply({ type: "projects", projects: [".", "apps/ledger"] }));
  fireEvent.change(
    dependencyPanel().getByRole("combobox", { name: "ワークスペース" }),
    { target: { value: "apps/ledger" } },
  );
  dependencyQuery("@billing/rates");
  searchDependencies();
  expect(first.postMessage).toHaveBeenLastCalledWith({
    type: "search",
    project: "apps/ledger",
    packageName: "@billing/rates",
  });
  expect(dependencyPanel().getByText("依存経路を検索しています…")).toBeTruthy();
  expect(
    dependencyPanel().getByRole<HTMLButtonElement>("button", { name: "検索" })
      .disabled,
  ).toBe(true);
  act(() => pane.trigger("keyboard", "type", { text: "# 作業中\n" }));
  expect(dependencyPanel().getByRole("alert").textContent).toContain(
    "ロックファイルが変更されました",
  );
  expect(first.terminate).toHaveBeenCalledTimes(1);
  const response = {
    paths: [
      [
        {
          resolved: "@billing/rates@1.0.0",
          kind: "runtime" as const,
          alias: "rates",
        },
      ],
    ],
    unresolved: 0,
    limited: false,
    excludedLinks: false,
    legacyPlatformVariants: false,
  };
  act(() => first.reply({ type: "paths", result: response }));
  expect(dependencyPanel().queryByRole("list")).toBeNull();
  click("読み直す");
  const reloaded = workers[1]!;
  expect(model.getValue()).toContain("# 作業中");
  expect(reloaded.postMessage).toHaveBeenCalledWith({
    type: "load",
    text: model.getValue(),
  });
  act(() =>
    reloaded.reply({ type: "projects", projects: [".", "apps/ledger"] }),
  );
  searchDependencies();
  expect(reloaded.postMessage).toHaveBeenLastCalledWith({
    type: "search",
    project: "apps/ledger",
    packageName: "@billing/rates",
  });
  act(() => reloaded.reply({ type: "paths", result: response }));
  expect(dependencyPanel().getByRole("listitem").textContent).toMatch(
    /apps\/ledger.*@billing\/rates@1\.0\.0.*宣言名.*rates.*通常依存/,
  );
  dependencyQuery("@billing/rates@2.0.0");
  expect(dependencyPanel().queryByRole("list")).toBeNull();
  const field = dependencyPanel().getByRole("textbox", {
    name: "パッケージ名",
  });
  fireEvent.keyDown(field, { key: "Escape", keyCode: 229 });
  expect(dependencyPanel().getByRole("textbox", { name: "パッケージ名" })).toBe(
    field,
  );
  fireEvent.keyDown(field, { key: "Escape" });
  expect(screen.queryByRole("region", { name: "依存経路" })).toBeNull();
  expect(reloaded.terminate).toHaveBeenCalledTimes(1);
  expect(save).not.toHaveBeenCalled();
});

it("pnpm解析が5秒以内に返らないときは止め、一覧を読み直して再試行できる", async () => {
  await openFile(lockfile, "pnpm-lock.yaml");
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
  try {
    click("依存経路");
    const stalled = workers[0]!;
    act(() => vi.advanceTimersByTime(4999));
    expect(
      dependencyPanel().getByText("ロックファイルを読み込んでいます…"),
    ).toBeTruthy();
    act(() => vi.advanceTimersByTime(1));
    expect(dependencyPanel().getByRole("alert").textContent).toContain(
      "時間切れ",
    );
    expect(stalled.terminate).toHaveBeenCalledTimes(1);
    click("読み直す");
    const fresh = workers[1]!;
    act(() => fresh.reply({ type: "projects", projects: ["."] }));
    dependencyQuery("nonexistent");
    searchDependencies();
    act(() =>
      fresh.reply({
        type: "paths",
        result: {
          paths: [],
          unresolved: 0,
          excludedLinks: false,
          limited: false,
          legacyPlatformVariants: false,
        },
      }),
    );
    expect(
      dependencyPanel().getByText(
        "ロックファイル内に一致する経路はありません。",
      ),
    ).toBeTruthy();
  } finally {
    vi.useRealTimers();
  }
});

it("pnpmの不明な経路と探索上限を示し、一致がないと断定しない", async () => {
  await openFile(lockfile, "pnpm-lock.yaml");
  click("依存経路");
  const analysis = workers[0]!;
  act(() => analysis.reply({ type: "projects", projects: ["."] }));
  dependencyQuery("@billing/rates");
  searchDependencies();
  act(() =>
    analysis.reply({
      type: "paths",
      result: {
        paths: [],
        unresolved: 2,
        limited: true,
        excludedLinks: true,
        legacyPlatformVariants: true,
      },
    }),
  );
  expect(
    dependencyPanel().getByText("確認できた経路はありません。"),
  ).toBeTruthy();
  expect(dependencyPanel().getByRole("alert").textContent).toContain("2 件");
  expect(dependencyPanel().getByText(/探索または表示の上限/)).toBeTruthy();
  expect(
    dependencyPanel().getByText(/ローカルリンクを記録しない設定/),
  ).toBeTruthy();
  expect(
    dependencyPanel().getByText(/旧形式のプラットフォーム別依存/),
  ).toBeTruthy();
});

it("pnpmの解析に失敗しても本文を残し、構文を直して再読み込みできる", async () => {
  const malformed = "lockfileVersion: [\n";
  const { pane, model, save } = await openFile(malformed, "pnpm-lock.yaml");
  click("依存経路");
  act(() => workers[0]!.reply({ type: "error", error: "yaml" }));
  expect(dependencyPanel().getByRole("alert").textContent).toContain(
    "YAML を読み込めません",
  );
  expect(model.getValue()).toBe(malformed);
  act(() => {
    pane.setSelection(model.getFullModelRange());
    pane.trigger("keyboard", "paste", { text: lockfile });
  });
  click("読み直す");
  expect(workers[1]!.postMessage).toHaveBeenCalledWith({
    type: "load",
    text: lockfile,
  });
  act(() =>
    workers[1]!.reply({ type: "projects", projects: [".", "apps/ledger"] }),
  );
  expect(
    dependencyPanel().getByRole("option", { name: "apps/ledger" }),
  ).toBeTruthy();
  expect(save).not.toHaveBeenCalled();
});

it("ESLint は未保存の本文を検査し、指摘の位置へ移動しても本文を変えない", async () => {
  const { pane, model, save } = await openFile("const total = 2;\n");
  act(() => pane.trigger("keyboard", "type", { text: "// 下書き\n" }));
  const draft = model.getValue();
  invoke.mockImplementation(async (method) => {
    if (method === eslint.prepare) return eslint.target;
    if (method === eslint.run)
      return {
        kind: "checked",
        total: 1,
        issues: [
          {
            severity: 1,
            message: "使用していない変数です",
            ruleId: "no-unused-vars",
            line: 2,
            column: 7,
          },
        ],
      };
    return {};
  });
  click("ESLint で検査");
  fireEvent.click(await screen.findByRole("button", { name: "ESLint を実行" }));
  expect(invoke).toHaveBeenCalledWith(
    eslint.run,
    session,
    path,
    eslint.target.token,
    draft,
    "check",
  );
  const issue = await screen.findByRole("button", {
    name: /2:7.*使用していない変数です/,
  });
  fireEvent.click(issue);
  expect(pane.getPosition()).toMatchObject({ lineNumber: 2, column: 7 });
  expect(model.getValue()).toBe(draft);
  expect(save).not.toHaveBeenCalled();
});

it.each([eslint, prettier])(
  "$tool を中止すると、計算結果が後から届いても差分を開かない",
  async (tool) => {
    const pending = deferred<(typeof tool)["result"]>();
    const { model } = await openFile();
    const approve = await negotiate(tool);
    invoke.mockImplementation(async (method) =>
      method === tool.run ? pending.promise : undefined,
    );
    fireEvent.click(approve);
    click(tool.stop);
    expect(invoke).toHaveBeenCalledWith(
      tool.cancel,
      session,
      tool.target.token,
    );
    await act(async () => pending.resolve(tool.result));
    expect(
      screen.getByText(new RegExp(`${tool.tool} の実行を中止しました`)),
    ).toBeTruthy();
    expect(screen.queryByRole("dialog", { name: tool.preview })).toBeNull();
    expect(model.getValue()).toBe(source);
  },
);

it.each([
  {
    tool: eslint,
    response: { kind: "ignored" },
    message: /無視設定または対象ファイル/,
  },
  {
    tool: eslint,
    response: { kind: "checked", issues: [], total: 0 },
    message: /自動修正はありません/,
  },
  { tool: eslint, response: { kind: "fatal" }, message: /致命的なエラー/ },
  {
    tool: eslint,
    response: {
      kind: "fixed",
      text: "\uFEFF" + formatted,
      issues: [],
      total: 0,
    },
    message: /改行コードまたは BOM の変更/,
  },
  { tool: prettier, response: { kind: "ignored" }, message: /無視設定の対象/ },
  {
    tool: prettier,
    response: { kind: "formatted", text: source },
    message: /変更はありません/,
  },
  {
    tool: prettier,
    response: { kind: "changed" },
    message: /設定が変わりました/,
  },
])(
  "$tool.tool の応答 $response.kind では適用せず理由を伝える",
  async ({ tool, response, message }) => {
    const { model, save } = await openFile();
    const approve = await negotiate(tool);
    invoke.mockImplementation(async (method) =>
      method === tool.run ? response : undefined,
    );
    fireEvent.click(approve);
    expect(await screen.findByText(message)).toBeTruthy();
    expect(screen.queryByRole("dialog", { name: tool.preview })).toBeNull();
    expect(model.getValue()).toBe(source);
    expect(save).not.toHaveBeenCalled();
  },
);

it.each([eslint, prettier])(
  "$tool の確認がファイルを閉じた後に届いたら、そのファイルの承認だけを取り消す",
  async (tool) => {
    const pending = deferred<(typeof tool)["target"]>();
    const { view } = await openFile();
    invoke.mockImplementation(async (method) =>
      method === tool.prepare ? pending.promise : undefined,
    );
    click(tool.start);
    view.unmount();
    const other = await openFile(
      "export const nextInvoice = 3;\n",
      "src/next-invoice.ts",
    );
    await act(async () => pending.resolve(tool.target));
    expect(invoke).toHaveBeenCalledWith(
      tool.cancel,
      session,
      tool.target.token,
    );
    expect(screen.queryByRole("dialog", { name: tool.approve })).toBeNull();
    expect(other.model.getValue()).toBe("export const nextInvoice = 3;\n");
    expect(invoke.mock.calls.some(([method]) => method === tool.run)).toBe(
      false,
    );
  },
);

it("編集中に先頭へ挿入した BOM のぶんだけ ESLint の先頭行の列を補正する", async () => {
  const { pane, model } = await openFile("const total = 2;\nconst rate = 3;\n");
  act(() => {
    pane.setPosition({ lineNumber: 1, column: 1 });
    pane.trigger("keyboard", "type", { text: "\uFEFF" });
  });
  const draft = model.getValue();
  expect(draft.startsWith("\uFEFF")).toBe(true);

  invoke.mockImplementation(async (method) => {
    if (method === eslint.prepare)
      return { ...eslint.target, executionDirectory: cwd };
    if (method === eslint.run)
      return {
        kind: "checked",
        total: 120,
        issues: [
          { severity: 2, message: "先頭の変数", line: 1, column: 7 },
          { severity: 1, message: "次の行の変数", line: 2, column: 7 },
          { severity: 2, message: "位置のない設定エラー", line: 1 },
          { severity: 1, message: "本文の外の列", line: 1, column: 500 },
        ],
      };
    return {};
  });
  click("ESLint で検査");
  fireEvent.click(await screen.findByRole("button", { name: "ESLint を実行" }));
  const first = await screen.findByRole("button", {
    name: /エラー.*1:8.*先頭の変数/,
  });
  fireEvent.click(first);
  expect(pane.getPosition()).toMatchObject({ lineNumber: 1, column: 8 });
  fireEvent.click(
    screen.getByRole("button", { name: /警告.*2:7.*次の行の変数/ }),
  );
  expect(pane.getPosition()).toMatchObject({ lineNumber: 2, column: 7 });
  expect(screen.getByText("120 件中 4 件を表示しています。")).toBeDefined();
  expect(screen.getByText("位置のない設定エラー")).toBeDefined();
  expect(screen.getByText("本文の外の列")).toBeDefined();
  expect(
    screen.queryByRole("button", { name: /位置のない設定エラー|本文の外の列/ }),
  ).toBeNull();
  expect(model.getValue()).toBe(draft);
});

it("ESLint 修正後の指摘は差分の確認中は移動できず、適用後に新しい位置へ移動できる", async () => {
  const { pane, model, save } = await openFile();
  const approve = await negotiate(eslint);
  const fixed = "// invoice\r\n" + formatted;
  invoke.mockImplementation(async (method) =>
    method === eslint.run
      ? {
          kind: "fixed",
          text: fixed,
          total: 1,
          issues: [
            { severity: 2, message: "未使用の変数", line: 2, column: 7 },
          ],
        }
      : {},
  );
  fireEvent.click(approve);

  const preview = within(
    await screen.findByRole("dialog", { name: eslint.preview }),
  );
  expect(preview.getByText("修正後に残る指摘")).toBeDefined();
  expect(preview.getByText("未使用の変数")).toBeDefined();
  expect(preview.queryByRole("button", { name: /未使用の変数/ })).toBeNull();
  const apply = preview.getByRole<HTMLButtonElement>("button", {
    name: "適用",
  });
  await waitFor(() => expect(apply.disabled).toBe(false));
  fireEvent.click(apply);

  const issue = await screen.findByRole("button", {
    name: /2:7.*未使用の変数/,
  });
  fireEvent.click(issue);
  expect(model.getValue()).toBe(fixed);
  expect(pane.getPosition()).toMatchObject({ lineNumber: 2, column: 7 });
  expect(save).not.toHaveBeenCalled();
});

it("改行が混在するファイルでは本文を変える操作を拒否し、ESLint の検査を利用できる", async () => {
  const { model, save } = await openFile("let total = 2;\r\nlet rate = 3;\n");
  const visible = model.getValue();
  click("Prettier で整形");
  expect(await screen.findByText(/改行コードが混在/)).toBeDefined();
  expect(
    invoke.mock.calls.some(([method]) => method === prettier.prepare),
  ).toBe(false);

  click("ESLint の修正を確認");
  expect(
    await within(screen.getByRole("region", { name: "ESLint" })).findByText(
      /改行コードが混在/,
    ),
  ).toBeDefined();
  expect(invoke.mock.calls.some(([method]) => method === eslint.prepare)).toBe(
    false,
  );

  invoke.mockImplementation(async (method) => {
    if (method === eslint.prepare) return eslint.target;
    if (method === eslint.run) return { kind: "checked", issues: [], total: 0 };
    return {};
  });
  click("ESLint で検査");
  fireEvent.click(await screen.findByRole("button", { name: "ESLint を実行" }));
  expect(await screen.findByText("指摘はありません。")).toBeDefined();
  expect(invoke).toHaveBeenCalledWith(
    eslint.run,
    session,
    path,
    eslint.target.token,
    visible,
    "check",
  );
  expect(model.getValue()).toBe(visible);
  expect(save).not.toHaveBeenCalled();
});

it.each([eslint, prettier])(
  "$tool の差分を適用できなかったときは、編集中の本文を残して再試行できる",
  async (tool) => {
    const { pane, model, save } = await openFile();
    fireEvent.click(await negotiate(tool));
    const preview = within(
      await screen.findByRole("dialog", { name: tool.preview }),
    );
    const apply = preview.getByRole<HTMLButtonElement>("button", {
      name: "適用",
    });
    await waitFor(() => expect(apply.disabled).toBe(false));
    vi.spyOn(pane, "executeEdits").mockReturnValueOnce(false);
    fireEvent.click(apply);
    expect(
      await screen.findByText(
        /適用できませんでした|Prettier の実行に失敗しました/,
      ),
    ).toBeDefined();
    expect(model.getValue()).toBe(source);
    expect(save).not.toHaveBeenCalled();

    invoke.mockClear();
    fireEvent.click(await negotiate(tool));
    const retry = within(
      await screen.findByRole("dialog", { name: tool.preview }),
    ).getByRole<HTMLButtonElement>("button", { name: "適用" });
    await waitFor(() => expect(retry.disabled).toBe(false));
    fireEvent.click(retry);
    expect(await screen.findByText(tool.applied)).toBeDefined();
    expect(model.getValue()).toBe(formatted);
  },
);

it("Prettier の設定ファイル候補がなくても、既定設定で確認した差分を適用できる", async () => {
  const { model } = await openFile();
  invoke.mockImplementation(async (method) => {
    if (method === prettier.prepare)
      return { ...prettier.target, configPaths: [] };
    if (method === prettier.run)
      return { ...prettier.result, config: undefined };
    return {};
  });
  click(prettier.start);
  const confirmation = within(
    await screen.findByRole("dialog", { name: prettier.approve }),
  );
  expect(confirmation.getByText("Prettier の設定ファイルなし")).toBeDefined();
  fireEvent.click(confirmation.getByRole("button", { name: prettier.approve }));
  const preview = within(
    await screen.findByRole("dialog", { name: prettier.preview }),
  );
  expect(preview.queryByText(/使用した設定/)).toBeNull();
  const apply = preview.getByRole<HTMLButtonElement>("button", {
    name: "適用",
  });
  await waitFor(() => expect(apply.disabled).toBe(false));
  fireEvent.click(apply);
  expect(model.getValue()).toBe(formatted);
});

it.each([
  {
    tool: eslint,
    kind: "unavailable",
    message: /node_modules\/.bin\/eslint を実行できません/,
  },
  {
    tool: eslint,
    kind: "noConfig",
    message: /読み込める eslint\.config\.\* が見つかりません/,
  },
  {
    tool: eslint,
    kind: "busy",
    message: /この作業ツリーの実行が終わってから再試行/,
  },
  {
    tool: prettier,
    kind: "unavailable",
    message: /node_modules\/prettier を読み込めません/,
  },
  {
    tool: prettier,
    kind: "unsupportedVersion",
    message: /3\.2\.0 以上の 3 系が必要/,
  },
  {
    tool: prettier,
    kind: "metadataLimit",
    message: /EditorConfig の確認に必要な設定が 1 MiB を超えています/,
  },
  {
    tool: prettier,
    kind: "busy",
    message: /この作業ツリーの実行が終わってから再試行/,
  },
])(
  "$tool.tool が確認時に $kind を返すと、利用者に理由を示して実行を止める",
  async ({ tool, kind, message }) => {
    const { model, save } = await openFile();
    invoke.mockImplementation(async (method) =>
      method === tool.prepare ? { kind } : {},
    );
    click(tool.start);
    expect(await screen.findByText(message)).toBeDefined();
    expect(screen.queryByRole("dialog", { name: tool.approve })).toBeNull();
    expect(invoke.mock.calls.some(([method]) => method === tool.run)).toBe(
      false,
    );
    expect(model.getValue()).toBe(source);
    expect(save).not.toHaveBeenCalled();
  },
);

it.each([
  { tool: eslint, kind: "changed", message: /もう一度実行を承認してください/ },
  { tool: eslint, kind: "timeout", message: /ESLint の実行が時間切れ/ },
  { tool: eslint, kind: "outputLimit", message: /ESLint の出力が上限/ },
  {
    tool: eslint,
    kind: "configuration",
    message: /確認画面で表示した実行ディレクトリ/,
  },
  {
    tool: eslint,
    kind: "invalidOutput",
    message: /JSON 診断結果を返しませんでした/,
  },
  {
    tool: prettier,
    kind: "configuration",
    message: /ファイルの構文、設定、プラグイン/,
  },
  {
    tool: prettier,
    kind: "unsupported",
    message: /ファイルの形式を判別できません/,
  },
  { tool: prettier, kind: "outputLimit", message: /Prettier の出力が上限/ },
  { tool: prettier, kind: "timeout", message: /Prettier の実行が時間切れ/ },
])(
  "$tool.tool を承認しても $kind で失敗した場合は、差分を適用せず理由を伝える",
  async ({ tool, kind, message }) => {
    const { model, save } = await openFile();
    const approve = await negotiate(tool);
    invoke.mockImplementation(async (method) =>
      method === tool.run ? { kind } : {},
    );
    fireEvent.click(approve);
    expect(await screen.findByText(message)).toBeDefined();
    expect(screen.queryByRole("dialog", { name: tool.preview })).toBeNull();
    expect(model.getValue()).toBe(source);
    expect(save).not.toHaveBeenCalled();
  },
);

it.each([
  { tool: eslint, stage: "確認", failed: eslint.prepare },
  { tool: eslint, stage: "実行", failed: eslint.run },
  { tool: prettier, stage: "確認", failed: prettier.prepare },
  { tool: prettier, stage: "実行", failed: prettier.run },
])(
  "$tool.tool の $stage 中に IPC が切断されても本文は残り、操作をやり直す入口がある",
  async ({ tool, stage, failed }) => {
    const { model } = await openFile();
    invoke.mockImplementation(async (method) => {
      if (method === failed) throw Error("Renderer connection lost");
      if (method === tool.prepare) return tool.target;
      return {};
    });
    click(tool.start);
    if (stage === "実行") {
      const dialog = within(
        await screen.findByRole("dialog", { name: tool.approve }),
      );
      fireEvent.click(dialog.getByRole("button", { name: tool.approve }));
    }
    expect(
      await screen.findByText(`${tool.tool} の実行に失敗しました。`),
    ).toBeDefined();
    expect(
      screen.getByRole<HTMLButtonElement>("button", { name: tool.start })
        .disabled,
    ).toBe(false);
    expect(model.getValue()).toBe(source);
  },
);

it("pnpm の結果ではワークスペースリンクと開発・任意依存の種類を読み取れる", async () => {
  await openFile(lockfile, "pnpm-lock.yaml");
  click("依存経路");
  const worker = workers[0]!;
  act(() => worker.reply({ type: "projects", projects: ["apps/ledger"] }));
  expect(
    dependencyPanel().getByRole<HTMLSelectElement>("combobox", {
      name: "ワークスペース",
    }).value,
  ).toBe("apps/ledger");
  dependencyQuery("rates");
  searchDependencies();
  act(() =>
    worker.reply({
      type: "paths",
      result: {
        paths: [
          [
            {
              resolved: "helper",
              kind: "development",
              linkPath: "libs/helper",
              alias: "local-helper",
            },
            { resolved: "rates@2.0.0", kind: "optional" },
          ],
        ],
        unresolved: 1,
        excludedLinks: false,
        limited: false,
        legacyPlatformVariants: false,
      },
    }),
  );
  expect(dependencyPanel().getByRole("listitem").textContent).toMatch(
    /apps\/ledger.*helper.*libs\/helper.*宣言名.*local-helper.*開発依存.*rates@2\.0\.0.*任意依存/,
  );
  expect(dependencyPanel().getByRole("alert").textContent).toContain("1 件");
});

it.each([
  { error: "format" as const, message: /v9 のプロジェクト用ロックファイル/ },
  { error: "project-limit" as const, message: /ワークスペースが多すぎます/ },
])(
  "pnpm のロックファイルの読み込みが $error で失敗した理由を表示する",
  async ({ error, message }) => {
    const { model } = await openFile(lockfile, "pnpm-lock.yaml");
    click("依存経路");
    const worker = workers[0]!;
    act(() => worker.reply({ type: "error", error }));
    expect(dependencyPanel().getByRole("alert").textContent).toMatch(message);
    expect(
      dependencyPanel().getByRole<HTMLButtonElement>("button", { name: "検索" })
        .disabled,
    ).toBe(true);
    expect(worker.terminate).toHaveBeenCalledOnce();
    expect(model.getValue()).toBe(lockfile);
  },
);

it("pnpm の検索中に Worker が停止すると、古い結果を捨てて読み直せる", async () => {
  const { model } = await openFile(lockfile, "pnpm-lock.yaml");
  click("依存経路");
  const worker = workers[0]!;
  act(() => worker.reply({ type: "projects", projects: ["."] }));
  dependencyQuery("rates");
  searchDependencies();
  act(() => worker.onerror?.());
  expect(dependencyPanel().getByRole("alert").textContent).toContain(
    "解析を開始または完了できませんでした",
  );
  expect(worker.terminate).toHaveBeenCalledOnce();
  act(() =>
    worker.reply({
      type: "paths",
      result: {
        paths: [[{ resolved: "stale@1", kind: "runtime" }]],
        unresolved: 0,
        limited: false,
        excludedLinks: false,
        legacyPlatformVariants: false,
      },
    }),
  );
  expect(dependencyPanel().queryByRole("list")).toBeNull();
  click("読み直す");
  expect(workers[1]?.postMessage).toHaveBeenCalledExactlyOnceWith({
    type: "load",
    text: lockfile,
  });
  expect(model.getValue()).toBe(lockfile);
});

it.each([
  { stage: "確認", kind: "unavailable", message: /Grove の起動時の PATH/ },
  {
    stage: "確認",
    kind: "configuration",
    message: /\.editorconfig を確認できません/,
  },
  {
    stage: "確認",
    kind: "metadataLimit",
    message: /\.editorconfig の合計が確認の上限/,
  },
  { stage: "実行", kind: "unsupportedVersion", message: /shfmt 3\.14\.1 以上/ },
  { stage: "実行", kind: "syntax", message: /シェルの構文と \.editorconfig/ },
])(
  "shfmt の $stage で $kind の場合、本文を保持して失敗理由を表示する",
  async ({ stage, kind, message }) => {
    const script = "#!/usr/bin/env bash\nif true;then\n  echo test\nfi\n";
    const { model, save } = await openFile(script, "script");
    invoke.mockImplementation(async (method) => {
      if (method === "prepareShfmt") {
        if (stage === "確認") return { kind };
        return {
          cwd,
          token: "approved-shfmt",
          entry: "/bin/shfmt",
          configPaths: [],
          inputLimitBytes: 1024 ** 2,
        };
      }
      if (method === "runShfmt") return { kind };
      return undefined;
    });
    click("shfmt で整形");
    if (stage === "実行") {
      const dialog = within(
        await screen.findByRole("dialog", { name: "shfmt を実行" }),
      );
      await dialog.findByText("shfmt の設定ファイルなし");
      fireEvent.click(dialog.getByRole("button", { name: "shfmt を実行" }));
    }
    expect(await screen.findByText(message)).toBeTruthy();
    expect(screen.queryByRole("dialog", { name: "整形の差分" })).toBeNull();
    expect(model.getValue()).toBe(script);
    expect(save).not.toHaveBeenCalled();
  },
);

it("片方の整形を確認している間にもう片方の整形確認を開かない", async () => {
  const { model } = await openFile("#!/bin/sh\ntrue\n", "tool.sh");
  const pending = deferred<typeof prettier.target>();
  invoke.mockImplementation(async (method) =>
    method === prettier.prepare ? pending.promise : undefined,
  );
  click(prettier.start);
  click("shfmt で整形");
  expect(invoke.mock.calls.some(([method]) => method === "prepareShfmt")).toBe(
    false,
  );
  await act(async () => pending.resolve(prettier.target));
  expect(
    await screen.findByRole("dialog", { name: prettier.approve }),
  ).toBeTruthy();
  expect(model.getValue()).toBe("#!/bin/sh\ntrue\n");
});
