// @vitest-environment jsdom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import { cssDefaults } from "monaco-editor/languages/features/css/register.js";
import { editor } from "monaco-editor/editor/editor.api.js";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { StylelintResult } from "../../../src/modules/editor/stylelintProcess.ts";
import { deferred } from "../../../test/deferred.ts";
import { stubMonacoEnvironment } from "../../../test/monacoEnvironment.ts";
import { getDraft, putDraft } from "./drafts.ts";
import { FileEditor } from "./FileEditor.tsx";
import { SnippetLibrary } from "./SnippetLibrary.tsx";

vi.mock("./drafts.ts", () => ({ getDraft: vi.fn(), putDraft: vi.fn() }));

const session = "invoices";
const path = "shop/theme.CSS";
const source = ".receipt {\r\n  color: white;\r\n}\r\n";
const startLabel = "Stylelint で検査";
const approveLabel = "Stylelint を実行";
const target = {
  token: "stylelint-approval",
  cwd: "/worktrees/invoices",
  executionDirectory: "/worktrees/invoices/shop",
  executable:
    "/worktrees/invoices/shop/node_modules/stylelint/bin/stylelint.mjs",
  config: "/worktrees/invoices/shop/.stylelintrc.json",
  ignore: "/worktrees/invoices/shop/.stylelintignore",
  inputLimitBytes: 1024 * 1024,
};
const checked = {
  kind: "checked",
  total: 1,
  issues: [
    {
      message: "Expected named color to be written as a hex value.",
      ruleId: "color-named",
      severity: 2,
      line: 2,
      column: 10,
    },
  ],
} satisfies StylelintResult;
const invoke = vi.fn<Window["grove"]["invoke"]>();

beforeEach(() => {
  vi.mocked(getDraft).mockResolvedValue(undefined);
  vi.mocked(putDraft).mockResolvedValue(false);
  const request: Window["grove"]["invoke"] = async (method, ...args) => {
    if (method === "indentation") return { tabSize: 2, insertSpaces: true };
    return invoke(method, ...args);
  };
  vi.stubGlobal("grove", { invoke: request, on: () => () => {} });
  stubMonacoEnvironment();
  cssDefaults.setModeConfiguration({});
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
  vi.resetAllMocks();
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
  const [pane] = editor.getEditors();
  const model = pane?.getModel();
  if (!pane || !model) throw Error("CSS エディターを開けませんでした。");
  return { unmount: view.unmount, pane, model, save };
}

const click = (name: string) =>
  fireEvent.click(screen.getByRole("button", { name }));
const stylelint = () =>
  within(screen.getByRole("region", { name: "Stylelint" }));
const requests = (method: string) =>
  invoke.mock.calls.filter(([command]) => command === method);

async function review() {
  click(startLabel);
  return within(await screen.findByRole("dialog", { name: approveLabel }));
}

it("未保存の CSS を確認した設定で検査し、指摘を選ぶと現在の本文の位置に移動する", async () => {
  const running = deferred<StylelintResult>();
  invoke.mockImplementation(async (method) => {
    if (method === "prepareStylelint") return target;
    if (method === "runStylelint") return running.promise;
  });
  const { pane, model, save } = await openFile();
  act(() => {
    pane.setPosition({ lineNumber: 2, column: 15 });
    pane.trigger("keyboard", "type", { text: " !important" });
  });
  const draft = ".receipt {\r\n  color: white !important;\r\n}\r\n";
  expect(model.getValue()).toBe(draft);

  const dialog = await review();
  for (const value of [
    path,
    target.cwd,
    target.executionDirectory,
    target.executable,
    target.config,
    target.ignore,
  ]) {
    expect(dialog.getByText(value).textContent).toBe(value);
  }
  expect(dialog.getByText(/信頼できる作業ツリーで実行/)).toBeTruthy();
  expect(requests("prepareStylelint")).toEqual([
    ["prepareStylelint", session, path],
  ]);
  expect(requests("runStylelint")).toEqual([]);

  fireEvent.click(dialog.getByRole("button", { name: approveLabel }));
  expect(stylelint().getByRole("status").textContent).toBe("検査中…");
  expect(requests("runStylelint")).toEqual([
    ["runStylelint", session, path, target.token, draft],
  ]);
  await act(() => running.resolve(checked));
  expect(screen.getByRole("button", { name: /問題 1/ })).toBeTruthy();
  fireEvent.click(
    stylelint().getByRole("button", { name: /2:10.*color-named/ }),
  );
  expect(pane.getPosition()).toMatchObject({ lineNumber: 2, column: 10 });
  expect(pane.hasTextFocus()).toBe(true);
  expect(model.getValue()).toBe(draft);
  expect(save).not.toHaveBeenCalled();
});

it("確認の取得中に編集すると遅れて届いた許可を破棄し、次の確認から実行できる", async () => {
  const pending = deferred<typeof target>();
  const prepare = vi
    .fn()
    .mockReturnValueOnce(pending.promise)
    .mockResolvedValueOnce({ ...target, token: "latest-approval" });
  invoke.mockImplementation(async (method) => {
    if (method === "prepareStylelint") return prepare();
    if (method === "runStylelint")
      return { kind: "checked", total: 0, issues: [] };
  });
  const { pane } = await openFile();
  click(startLabel);
  expect(
    screen
      .getByRole("button", { name: startLabel })
      .getAttribute("aria-disabled"),
  ).toBe("true");
  click(startLabel);
  expect(requests("prepareStylelint")).toHaveLength(1);
  act(() => pane.trigger("keyboard", "type", { text: "/* 受注 */\n" }));
  await act(() => pending.resolve(target));
  expect(requests("cancelStylelint")).toEqual([
    ["cancelStylelint", session, target.token],
  ]);
  expect(screen.queryByRole("dialog", { name: approveLabel })).toBeNull();
  expect(requests("runStylelint")).toEqual([]);

  fireEvent.click((await review()).getByRole("button", { name: approveLabel }));
  expect(await stylelint().findByText("指摘はありません。")).toBeTruthy();
  expect(requests("runStylelint")).toEqual([
    [
      "runStylelint",
      session,
      path,
      "latest-approval",
      "/* 受注 */\r\n" + source,
    ],
  ]);
});

it.each([
  {
    action: "中止する",
    expected: source,
    stopped: "Stylelint の検査を中止しました。",
  },
  { action: "編集中の本文を変更する", expected: "/* 受注 */\r\n" + source },
  { action: "ファイルを閉じる", expected: undefined },
])(
  "検査中に$actionと古い検査を止め、後から届いた指摘で本文を変更しない",
  async ({ action, expected, stopped }) => {
    const pending = deferred<StylelintResult>();
    invoke.mockImplementation(async (method) => {
      if (method === "prepareStylelint") return target;
      if (method === "runStylelint") return pending.promise;
      if (method === "cancelStylelint" && action === "中止する")
        throw Error("Cancel reply lost");
    });
    const { pane, model, save, unmount } = await openFile();
    fireEvent.click(
      (await review()).getByRole("button", { name: approveLabel }),
    );
    expect(stylelint().getByRole("status").textContent).toBe("検査中…");
    expect(requests("runStylelint")).toEqual([
      ["runStylelint", session, path, target.token, source],
    ]);

    if (action === "中止する") click("Stylelint を中止");
    if (action === "編集中の本文を変更する")
      act(() => pane.trigger("keyboard", "type", { text: "/* 受注 */\n" }));
    if (action === "ファイルを閉じる") unmount();
    expect(requests("cancelStylelint")).toEqual([
      ["cancelStylelint", session, target.token],
    ]);

    await act(() => pending.resolve(checked));
    expect(screen.queryByText(checked.issues[0].message)).toBeNull();
    expect(
      screen.queryByText("Stylelint の検査を中止しました。")?.textContent,
    ).toBe(stopped);
    expect(model.isDisposed() ? undefined : model.getValue()).toBe(expected);
    expect(save).not.toHaveBeenCalled();
  },
);

it("承認を取り消した場合と UTF-8 の上限を超えた場合は、許可を破棄して本文を送らない", async () => {
  const draft = "/* 受注 */\n" + source;
  invoke.mockImplementation(async (method) => {
    if (method === "prepareStylelint")
      return { ...target, inputLimitBytes: draft.length };
  });
  const { model, save } = await openFile(draft);
  fireEvent.click((await review()).getByRole("button", { name: "キャンセル" }));
  expect(screen.queryByRole("dialog", { name: approveLabel })).toBeNull();
  expect(requests("cancelStylelint")).toEqual([
    ["cancelStylelint", session, target.token],
  ]);

  fireEvent.click((await review()).getByRole("button", { name: approveLabel }));
  expect(stylelint().getByRole("alert").textContent).toContain("上限（1 MiB）");
  expect(requests("cancelStylelint")).toHaveLength(2);
  expect(requests("runStylelint")).toEqual([]);
  expect(model.getValue()).toContain("/* 受注 */");
  expect(save).not.toHaveBeenCalled();
});

it.each([
  ["unavailable", /依存関係を確認/],
  ["unsupportedVersion", /Stylelint 18\.1 以上の 18 系/],
  ["noConfig", /読み込める Stylelint の設定がありません/],
  ["通信切断", /Stylelint の実行に失敗/],
] as const)(
  "準備が %s の場合は理由を表示し、本文を渡さない",
  async (result, message) => {
    invoke.mockImplementation(async (method) => {
      if (method !== "prepareStylelint") return;
      if (result === "通信切断") throw Error("IPC disconnected");
      return { kind: result };
    });
    const { model, save } = await openFile();
    click(startLabel);
    expect(
      (await screen.findByRole("region", { name: "Stylelint" })).textContent,
    ).toMatch(message);
    expect(stylelint().getByRole("alert").textContent).toMatch(message);
    expect(requests("prepareStylelint")).toEqual([
      ["prepareStylelint", session, path],
    ]);
    expect(requests("runStylelint")).toEqual([]);
    expect(model.getValue()).toBe(source);
    expect(save).not.toHaveBeenCalled();
  },
);

it.each([
  ["ignored", "status", /無視設定に該当/],
  ["autofixed", "alert", /設定の fix を無効/],
  ["changed", "alert", /もう一度「Stylelint で検査」から確認/],
  ["busy", "alert", /実行が終わってから再試行/],
  ["timeout", "alert", /実行が時間切れ/],
  ["outputLimit", "alert", /出力が上限を超えました/],
  ["configuration", "alert", /実行ディレクトリの端末で設定エラーを確認/],
  ["invalidOutput", "alert", /JSON 診断結果を返しませんでした/],
  ["通信切断", "alert", /Stylelint の実行に失敗/],
] as const)(
  "実行結果が %s の場合は状態を区別し、本文とカーソルの位置を保つ",
  async (result, role, message) => {
    invoke.mockImplementation(async (method) => {
      if (method === "prepareStylelint") return target;
      if (method !== "runStylelint") return;
      if (result === "通信切断") throw Error("IPC disconnected");
      return { kind: result };
    });
    const { pane, model, save } = await openFile();
    act(() => pane.setPosition({ lineNumber: 2, column: 3 }));
    fireEvent.click(
      (await review()).getByRole("button", { name: approveLabel }),
    );
    expect((await stylelint().findByText(message)).textContent).toMatch(
      message,
    );
    expect(stylelint().getByRole(role).textContent).toMatch(message);
    expect(requests("runStylelint")).toEqual([
      ["runStylelint", session, path, target.token, source],
    ]);
    expect(model.getValue()).toBe(source);
    expect(pane.getPosition()).toMatchObject({ lineNumber: 2, column: 3 });
    expect(save).not.toHaveBeenCalled();
  },
);

it("CSS 以外のファイルを開いた場合は Stylelint の操作を表示しない", async () => {
  await openFile("請求明細\n", "invoice.txt");
  expect(screen.queryByRole("button", { name: startLabel })).toBeNull();
  expect(requests("prepareStylelint")).toEqual([]);
});
