// @vitest-environment jsdom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import type { editor } from "monaco-editor/editor/editor.api.js";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { deferred } from "../../../test/deferred.ts";
import type {
  JavaBuildPlan,
  JavaBuildResult,
} from "../../../src/modules/lsp/JavaProjectBuild.ts";
import { JavaProjectBuild } from "./JavaProjectBuild.tsx";

const snapshot = {
  path: "module/src/Main.java",
  text: "class Main {}",
  view: 1,
  version: 1,
};
const plan = {
  kind: "ready",
  token: "approved-build",
  cwd: "/worktree",
  project: "module",
  path: snapshot.path,
  outputs: ["module/bin", "module/test-bin"],
} satisfies JavaBuildPlan;
const title = "Java の増分ビルドを確認";
const review = "増分ビルドを確認";
const start = "増分ビルドを実行";

beforeEach(() => {
  Object.defineProperties(HTMLDialogElement.prototype, {
    showModal: {
      configurable: true,
      value(this: HTMLDialogElement) {
        this.open = true;
      },
    },
    close: {
      configurable: true,
      value(this: HTMLDialogElement) {
        this.open = false;
      },
    },
  });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  Reflect.deleteProperty(HTMLDialogElement.prototype, "showModal");
  Reflect.deleteProperty(HTMLDialogElement.prototype, "close");
});

function openBuild(
  options: {
    saved?: boolean;
    sync?: () => unknown;
    prepare?: () => unknown;
    build?: () => unknown;
  } = {},
) {
  const invoke = vi.fn(async (operation: string) => {
    switch (operation) {
      case "languageServerSync":
        return options.sync ? options.sync() : "synced";
      case "languageServerPrepareJavaBuild":
        return options.prepare ? options.prepare() : plan;
      case "languageServerStartJavaBuild":
        return options.build ? options.build() : { kind: "succeeded" };
      case "languageServerCancelJavaBuild":
        return undefined;
      default:
        throw Error("Unexpected operation");
    }
  });
  vi.stubGlobal("grove", { invoke, on: () => () => {} });
  let edit: (() => void) | undefined;
  const model = {
    onDidChangeContent(listener: () => void) {
      edit = listener;
      return {
        dispose: () => {
          edit = undefined;
        },
      };
    },
  } as unknown as editor.ITextModel;
  const instance = { getModel: () => model, inComposition: false };
  const pane = { current: instance as unknown as editor.IStandaloneCodeEditor };
  const view = render(
    <JavaProjectBuild
      session="session"
      connection="server"
      pane={pane}
      saved={options.saved ?? true}
      readSnapshot={() => snapshot}
    />,
  );
  return { invoke, edit: () => act(() => edit?.()), instance, view };
}

async function click(
  name: string,
  area: Pick<typeof screen, "getByRole"> = screen,
) {
  await act(async () => {
    fireEvent.click(area.getByRole("button", { name }));
  });
}

test("確認に出力先を全件表示し、取り消すと承認だけを破棄する", async () => {
  const { invoke } = openBuild();
  await click(review);
  const dialog = within(screen.getByRole("dialog", { name: title }));
  expect(dialog.getByText("module/bin")).toBeTruthy();
  expect(dialog.getByText("module/test-bin")).toBeTruthy();
  await click("キャンセル", dialog);
  expect(screen.queryByRole("dialog", { name: title })).toBeNull();
  expect(invoke).toHaveBeenCalledWith(
    "languageServerCancelJavaBuild",
    "session",
    "server",
    plan.token,
  );
  expect(
    invoke.mock.calls.some(([name]) => name === "languageServerStartJavaBuild"),
  ).toBe(false);
});

test("入力を変更したあとに旧版の確認が届いたら承認を破棄する", async () => {
  const pending = deferred<JavaBuildPlan>();
  const { invoke, edit } = openBuild({ prepare: () => pending.promise });
  await click(review);
  expect(screen.getByText("所属する Java プロジェクトを確認中…")).toBeTruthy();
  await edit();
  await act(async () => pending.resolve(plan));
  expect(screen.queryByRole("dialog", { name: title })).toBeNull();
  expect(invoke).toHaveBeenCalledWith(
    "languageServerCancelJavaBuild",
    "session",
    "server",
    plan.token,
  );
});

test("編集中に古いビルド結果が届いても現在の版の成功にしない", async () => {
  const pending = deferred<JavaBuildResult>();
  const { invoke, edit } = openBuild({ build: () => pending.promise });
  await click(review);
  await click(start, within(screen.getByRole("dialog", { name: title })));
  expect(screen.getByText("JDT LS が増分ビルドを実行中…")).toBeTruthy();
  expect(invoke).toHaveBeenCalledWith(
    "languageServerStartJavaBuild",
    "session",
    "server",
    plan.token,
  );
  await edit();
  await act(async () => pending.resolve({ kind: "succeeded" }));
  expect(
    screen.queryByText("JDT LS が増分ビルドの完了を通知しました。"),
  ).toBeNull();
  expect(screen.queryByText("JDT LS が増分ビルドを実行中…")).toBeNull();
});

test("未保存や IME の変換中はビルドの照会を送らない", async () => {
  const unsaved = openBuild({ saved: false });
  expect(
    screen.getByRole<HTMLButtonElement>("button", { name: review }).disabled,
  ).toBe(true);
  expect(
    screen.getByText("ファイルを保存してからビルドできます。"),
  ).toBeTruthy();
  await click(review);
  expect(unsaved.invoke).not.toHaveBeenCalled();
  unsaved.view.unmount();
  const composing = openBuild();
  composing.instance.inComposition = true;
  await click(review);
  expect(composing.invoke).not.toHaveBeenCalled();
});

test.each([
  ["unsaved", "エディターと保存版が一致しません。"],
  ["failed", "JDT LS が要求を完了できませんでした。"],
  ["unsupported", "この接続では増分ビルドを利用できません。"],
  ["projectUnavailable", ".project、.classpath を確認してください。"],
  ["eclipseLoading", "JDT LS がプロジェクトを読み込んだ後に"],
  ["eclipseLinks", ".project に Eclipse のリンクされたリソースがあります。"],
  ["eclipseReferences", "別の Eclipse プロジェクトを参照しているため"],
  ["eclipseBuilder", "Eclipse 標準の Java ビルダーだけ"],
  ["eclipseResources", "ソースフォルダーのリソースを合計 64 MiB 以内"],
  ["eclipseClasspath", "ソースフォルダーの絞り込みとクラスパス"],
  [
    "eclipseOutput",
    "ソースと別の出力先を指定し、リンクやプロジェクト設定を確認してください。",
  ],
  ["eclipseExistingOutputs", "空の専用出力先を指定してください。"],
  ["eclipseReload", "Eclipse の設定が接続時と一致しません。"],
  ["eclipseAnnotations", "アノテーション処理が有効のため"],
  ["stale", "保存版、プロジェクト、または接続が変わりました。"],
  ["busy", "この接続のビルドが終わるまで待ってください。"],
  ["unknown", "言語サーバーを起動し直してください。"],
] as const)(
  "確認で %s が返ったら理由を表示して実行を出さない",
  async (kind, message) => {
    const { invoke } = openBuild({ prepare: () => ({ kind }) });
    await click(review);
    expect(screen.getByText(message, { exact: false })).toBeTruthy();
    expect(screen.queryByRole("button", { name: start })).toBeNull();
    expect(
      invoke.mock.calls.some(
        ([name]) => name === "languageServerStartJavaBuild",
      ),
    ).toBe(false);
  },
);

test.each([
  ["succeeded", "JDT LS が増分ビルドの完了を通知しました。"],
  ["errors", "ビルドでエラーが見つかりました。"],
  ["cancelled", "JDT LS がビルドを取り消しました。"],
  ["changedDuringBuild", "出力を確認してから、次のビルドを確認してください。"],
] as const)(
  "実行結果 %s に対応するメッセージを表示する",
  async (kind, message) => {
    openBuild({ build: () => ({ kind }) });
    await click(review);
    await click(start, within(screen.getByRole("dialog", { name: title })));
    expect(screen.getByText(message, { exact: false })).toBeTruthy();
  },
);

test("同期できない版は照会せず、応答を失ったビルドには再起動を案内する", async () => {
  const stale = openBuild({ sync: () => "stale" });
  await click(review);
  expect(
    stale.invoke.mock.calls.some(
      ([name]) => name === "languageServerPrepareJavaBuild",
    ),
  ).toBe(false);
  stale.view.unmount();
  const lost = openBuild({
    build: () => Promise.reject(new Error("IPC closed")),
  });
  await click(review);
  await click(start, within(screen.getByRole("dialog", { name: title })));
  expect(
    screen.getByText(/出力を確認し、言語サーバーを起動し直してください/),
  ).toBeTruthy();
  await lost.edit();
  expect(
    screen.getByRole("button", { name: review }).hasAttribute("disabled"),
  ).toBe(true);
});

test("同期中の編集で古い確認を作らず、確認の通信障害を表示する", async () => {
  const pendingSync = deferred<string>();
  const waiting = openBuild({ sync: () => pendingSync.promise });
  await click(review);
  await waiting.edit();
  await act(async () => pendingSync.resolve("synced"));
  expect(
    waiting.invoke.mock.calls.some(
      ([name]) => name === "languageServerPrepareJavaBuild",
    ),
  ).toBe(false);
  waiting.view.unmount();
  openBuild({ prepare: () => Promise.reject(Error("IPC closed")) });
  await click(review);
  expect(
    screen.getByText("JDT LS が要求を完了できませんでした。"),
  ).toBeTruthy();
  expect(screen.queryByRole("button", { name: start })).toBeNull();
});
