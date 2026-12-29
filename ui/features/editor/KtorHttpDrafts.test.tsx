// @vitest-environment jsdom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import { editor } from "monaco-editor/editor/editor.api.js";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { KtorRoutesResult } from "../../../src/modules/kotlin/ktorRoutesContract.ts";
import { deferred } from "../../../test/deferred.ts";
import { stubMonacoEnvironment } from "../../../test/monacoEnvironment.ts";
import { useKtorHttpDrafts } from "./KtorHttpDrafts.tsx";

const title = "Ktor の HTTP 下書き";
const invoke = vi.fn<Window["grove"]["invoke"]>();
const text = 'fun Application.module() {\n  routing { get("/latest") {} }\n}';
const sourceOffset = text.indexOf("get");
const response = {
  kind: "routes",
  routes: [{ offset: sourceOffset, method: "GET", path: "/latest" }],
} satisfies KtorRoutesResult;

beforeEach(() => {
  stubMonacoEnvironment();
  invoke.mockReset().mockResolvedValue(response);
  vi.stubGlobal("grove", { invoke, on: () => () => {} });
});

afterEach(() => {
  cleanup();
  for (const pane of editor.getEditors()) pane.dispose();
  for (const model of editor.getModels()) model.dispose();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function openEditor(value = text, readOnly = false) {
  const pane = editor.create(document.createElement("div"), {
    value,
    readOnly,
  });
  const editing = { current: pane };
  function Editor({ enabled }: { enabled: boolean }) {
    const { toolbar, panel } = useKtorHttpDrafts("session", enabled, editing);
    return (
      <>
        {toolbar}
        {panel}
      </>
    );
  }
  const component = render(<Editor enabled />);
  const opener = screen.getByRole("button", { name: title });
  return { ...component, Editor, opener, pane };
}

test.each([
  ["sourceSyntax", "構文エラー"],
  ["inputLimit", "UTF-8"],
  ["tooManyRoutes", "256件"],
  ["pathLimit", "4,096"],
  ["trailingSlashPlugin", "IgnoreTrailingSlash"],
  ["ambiguousRoot", "末尾スラッシュが重複"],
  ["unavailable", "kotlinc"],
  ["busy", "別の Kotlin 解析"],
  ["temporaryDirectory", "一時ディレクトリー"],
  ["timeout", "30秒"],
  ["cancelled", "取り消しました"],
  ["changed", "取り消しました"],
  ["invalidOutput", "解析できませんでした"],
] as const)("解析結果 %s の原因に応じた案内を表示する", async (kind, hint) => {
  invoke.mockResolvedValueOnce({ kind } satisfies KtorRoutesResult);
  const { opener } = openEditor();
  fireEvent.click(opener);
  expect(
    (
      await within(screen.getByRole("region", { name: title })).findByRole(
        "alert",
      )
    ).textContent,
  ).toContain(hint);
});

test("編集できない間は解析せず、本文の UTF-16 上限を超えたらローカルで案内する", async () => {
  const { Editor, opener, rerender, pane } = openEditor(
    "語".repeat(1024 * 1024 + 1),
    true,
  );
  fireEvent.click(opener);
  expect(screen.queryByRole("region", { name: title })).toBeNull();
  pane.updateOptions({ readOnly: false });
  fireEvent.click(opener);
  expect(
    (
      await within(screen.getByRole("region", { name: title })).findByRole(
        "alert",
      )
    ).textContent,
  ).toContain("1 MiB");
  expect(invoke).not.toHaveBeenCalled();
  rerender(<Editor enabled={false} />);
  expect(screen.queryByRole("button", { name: title })).toBeNull();
});

test("本文を切り替えると実行中の要求を取り消し、閉じた後の応答を表示しない", async () => {
  const waiting = deferred<KtorRoutesResult>();
  invoke.mockReturnValueOnce(waiting.promise);
  const { opener, pane } = openEditor();
  fireEvent.click(opener);
  const request = invoke.mock.calls[0][2];
  expect(screen.getByRole("status").textContent).toContain("ルートの宣言");
  await act(async () => {
    pane.setModel(editor.createModel("fun x() {}"));
    waiting.resolve(response);
  });
  expect(invoke).toHaveBeenLastCalledWith("cancelKtorRoutes", request);
  expect(screen.queryByRole("region", { name: title })).toBeNull();
});

test("表示できる宣言がない時と IPC 応答を失った時を区別し、Esc は IME の変換に先に渡す", async () => {
  invoke
    .mockResolvedValueOnce({ kind: "routes", routes: [] })
    .mockRejectedValueOnce(Error("応答が途切れた"));
  const { opener } = openEditor();
  fireEvent.click(opener);
  const panel = within(screen.getByRole("region", { name: title }));
  await panel.findByText("下書きにできるルートが見つかりません。");
  const close = panel.getByRole("button", { name: "閉じる" });
  fireEvent.keyDown(close, { key: "Escape", isComposing: true });
  expect(screen.getByRole("region", { name: title })).toBeTruthy();
  fireEvent.click(close);
  expect(document.activeElement).toBe(opener);
  fireEvent.click(opener);
  expect(
    (
      await within(screen.getByRole("region", { name: title })).findByRole(
        "alert",
      )
    ).textContent,
  ).toContain("解析できませんでした");
});

test("未保存の本文を送り、対応するモデルの宣言位置に移動する", async () => {
  const { opener, pane } = openEditor("old");
  act(() => pane.getModel()?.setValue(text));
  fireEvent.click(opener);
  expect(invoke).toHaveBeenCalledExactlyOnceWith(
    "inspectKtorRoutes",
    "session",
    expect.any(String),
    text,
  );
  const select = await screen.findByRole("combobox", { name: "ルート候補" });
  expect(document.activeElement).toBe(select);
  fireEvent.change(select, { target: { value: "0" } });
  fireEvent.click(screen.getByRole("button", { name: "宣言へ移動" }));
  expect(pane.getPosition()).toMatchObject({ lineNumber: 2, column: 13 });
  fireEvent.click(opener);
  expect(screen.queryByRole("region", { name: title })).toBeNull();
});
