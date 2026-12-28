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
import { afterEach, expect, it, vi } from "vitest";
import type { DependencyTypeResult } from "../../../src/modules/editor/dependencyTypeContract.ts";
import { deferred } from "../../../test/deferred.ts";
import { useDependencyTypes } from "./DependencyTypes.tsx";

const importText = 'import "widget";';
const content = "export declare const widget: true;";
const found: DependencyTypeResult = {
  status: "found",
  compilerVersion: "5.9.3",
  specifier: "widget",
  declarationPath: "node_modules/widget/index.d.ts",
  provider: { name: "widget", version: "1.2.3" },
  content,
};

const disposeModels = new Set<() => void>();
afterEach(() => {
  cleanup();
  for (const dispose of disposeModels) dispose();
  disposeModels.clear();
  vi.unstubAllGlobals();
});

function openEditor(invoke: ReturnType<typeof vi.fn>) {
  vi.stubGlobal("grove", { invoke });
  const model = editor.createModel(importText, "plaintext");
  disposeModels.add(() => model.dispose());
  const focus = vi.fn();
  const editorRef: { current: editor.IStandaloneCodeEditor | null } = {
    current: {
      getModel: () => model,
      getPosition: () => ({ lineNumber: 1, column: 12 }),
      focus,
    } as unknown as editor.IStandaloneCodeEditor,
  };
  function EditorView({ session }: { session: string }) {
    const { toolbar, panel } = useDependencyTypes(
      session,
      "app/main.ts",
      editorRef,
      false,
    );
    return (
      <>
        {toolbar}
        {panel}
      </>
    );
  }
  const { rerender } = render(<EditorView session="first" />);
  return {
    model,
    focus,
    detach: () => {
      editorRef.current = null;
    },
    switchSession: () => rerender(<EditorView session="second" />),
  };
}

const action = () => screen.getByRole("button", { name: "依存の型宣言" });
const panel = () => screen.getByRole("region", { name: "依存の型宣言" });

it("現在の本文とカーソルを渡し、型宣言を閉じたらエディターに戻る", async () => {
  const invoke = vi.fn().mockResolvedValue(found);
  const { focus, model } = openEditor(invoke);
  fireEvent.click(action());
  await within(panel()).findByText(content);
  expect(invoke).toHaveBeenCalledExactlyOnceWith(
    "dependencyType",
    "first",
    "app/main.ts",
    {
      source: importText,
      offset: 11,
    },
  );
  expect(panel()).toBe(document.activeElement);
  expect(within(panel()).getByText("推定 (NodeNext)")).toBeDefined();
  fireEvent.keyDown(panel(), { key: "Escape", isComposing: true });
  expect(panel()).toBeDefined();
  fireEvent.click(within(panel()).getByRole("button", { name: "閉じる" }));
  expect(focus).toHaveBeenCalledOnce();
  expect(screen.queryByRole("region")).toBeNull();
  expect(model.getValue()).toBe(importText);
});

it("編集直前に送った古い応答が返っても宣言を表示しない", async () => {
  const reply = deferred<DependencyTypeResult>();
  const { model } = openEditor(vi.fn().mockReturnValue(reply.promise));
  fireEvent.click(action());
  expect(within(panel()).getByRole("status").textContent).toContain(
    "探しています",
  );
  act(() => model.setValue('import "different";'));
  await act(async () => reply.resolve(found));
  expect(within(panel()).getByRole("status").textContent).toContain(
    "対象が変わりました",
  );
  expect(screen.queryByText(content)).toBeNull();
});

it("セッションを切り替えると、前の作業ツリーの遅い応答を表示しない", async () => {
  const old = deferred<DependencyTypeResult>();
  const invoke = vi
    .fn()
    .mockReturnValueOnce(old.promise)
    .mockResolvedValueOnce({ status: "scope" });
  const { switchSession } = openEditor(invoke);
  fireEvent.click(action());
  switchSession();
  fireEvent.click(action());
  await within(panel()).findByText(/許可範囲を超える候補/);
  await act(async () => old.resolve(found));
  expect(screen.queryByText(content)).toBeNull();
  expect(invoke).toHaveBeenLastCalledWith(
    "dependencyType",
    "second",
    "app/main.ts",
    expect.anything(),
  );
});

it("IPC が失敗しても原因不明の宣言を表示せず、再試行できる", async () => {
  const invoke = vi
    .fn()
    .mockRejectedValueOnce(new Error("これを画面に出さない"))
    .mockResolvedValueOnce(found);
  openEditor(invoke);
  fireEvent.click(action());
  await within(panel()).findByText(/安全に読み込めません/);
  expect(screen.queryByText("これを画面に出さない")).toBeNull();
  fireEvent.click(action());
  await within(panel()).findByText(content);
});

it("検索中の連打を抑え、Esc で閉じた後の応答でパネルを開き直さない", async () => {
  const reply = deferred<DependencyTypeResult>();
  const invoke = vi.fn().mockReturnValue(reply.promise);
  const { focus } = openEditor(invoke);
  fireEvent.click(action());
  fireEvent.click(action());
  expect(invoke).toHaveBeenCalledOnce();
  expect(action().getAttribute("aria-controls")).toBe(panel().id);
  fireEvent.keyDown(panel(), { key: "Enter" });
  expect(panel()).toBe(document.activeElement);
  fireEvent.keyDown(panel(), { key: "Escape" });
  expect(focus).toHaveBeenCalledOnce();
  await act(async () => reply.resolve(found));
  expect(screen.queryByRole("region")).toBeNull();
  expect(action().getAttribute("aria-expanded")).toBe("false");
});

it("編集中のモデルが破棄された後は古い型宣言を表示しない", async () => {
  const reply = deferred<DependencyTypeResult>();
  const { model } = openEditor(vi.fn().mockReturnValue(reply.promise));
  fireEvent.click(action());
  model.dispose();
  await act(async () => reply.resolve(found));
  expect(within(panel()).getByRole("status").textContent).toContain(
    "対象が変わりました",
  );
  expect(screen.queryByText(content)).toBeNull();
});

it("設定のパスと解決モードを表示し、別の依存で版を確認できなければ前の版を残さない", async () => {
  const invoke = vi
    .fn()
    .mockResolvedValueOnce({
      ...found,
      configPath: "app/tsconfig.json",
      mode: "import",
    })
    .mockResolvedValueOnce({
      ...found,
      specifier: "local-widget",
      declarationPath: "node_modules/local-widget/index.d.ts",
      mode: "require",
      provider: undefined,
    });
  const { model } = openEditor(invoke);
  fireEvent.click(action());
  const view = within(panel());
  await view.findByText("widget (import)");
  expect(view.getByText("widget@1.2.3")).toBeDefined();
  expect(view.getByText("app/tsconfig.json")).toBeDefined();
  act(() => model.setValue('import "local-widget";'));
  expect(view.queryByText("widget@1.2.3")).toBeNull();
  fireEvent.click(action());
  await view.findByText("local-widget (require)");
  expect(view.getByText("版を確認できません")).toBeDefined();
  expect(view.queryByText("app/tsconfig.json")).toBeNull();
  expect(view.getByLabelText("読み取り専用の宣言本文").textContent).toBe(
    content,
  );
});

it("エディターを切り離した後は検索を開始せず、結果欄にも移動しない", () => {
  const invoke = vi.fn();
  const { detach } = openEditor(invoke);
  detach();
  fireEvent.click(action());
  expect(invoke).not.toHaveBeenCalled();
  expect(screen.queryByRole("region")).toBeNull();
});

it("本文の上限を超えたときは問い合わせず、上限まで短くしたら同じファイルで調べ直せる", async () => {
  const invoke = vi.fn().mockResolvedValue(found);
  const { model } = openEditor(invoke);
  const atLimit = importText.padEnd(1024 * 1024);
  act(() => model.setValue(atLimit + " "));
  fireEvent.click(action());
  expect(invoke).not.toHaveBeenCalled();
  expect(within(panel()).getByRole("status").textContent).toContain("上限");
  expect(panel()).toBe(document.activeElement);
  act(() => model.setValue(atLimit));
  fireEvent.click(action());
  await within(panel()).findByText(content);
  expect(invoke).toHaveBeenCalledOnce();
});
