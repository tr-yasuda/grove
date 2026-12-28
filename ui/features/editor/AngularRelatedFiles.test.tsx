// @vitest-environment jsdom
import { createHash } from "node:crypto";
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
import type {
  AngularRelatedFile,
  AngularRelatedFiles,
} from "../../../src/modules/angular/relatedFiles.ts";
import { deferred } from "../../../test/deferred.ts";
import { stubMonacoEnvironment } from "../../../test/monacoEnvironment.ts";
import { getDraft, putDraft } from "./drafts.ts";
import {
  FileEditor,
  type FileEditorProps,
  type OpenEditorLocation,
} from "./FileEditor.tsx";
import { SnippetLibrary } from "./SnippetLibrary.tsx";

vi.mock("./drafts.ts", () => ({ getDraft: vi.fn(), putDraft: vi.fn() }));

const title = "Angular の関連ファイル";
const session = "領収書";
const path = "src/sale.tpl";
const source = "<p>領収書</p>\r\n";
const sourceVersion = createHash("sha256").update(source).digest("hex");
const receipt: AngularRelatedFile = {
  kind: "component",
  component: "Receipt",
  location: {
    session,
    path: "src/receipt.ts",
    line: 3,
    column: 14,
    version: "component-version",
    sourceFile: { path, version: sourceVersion },
  },
};

const search = vi.fn<(...args: unknown[]) => Promise<AngularRelatedFiles>>();
const cancel = vi.fn();
const invoke = async (method: string, ...args: unknown[]) => {
  if (method === "angularRelatedFiles") return search(...args);
  if (method === "cancelAngularRelatedFiles") cancel(...args);
};

beforeEach(() => {
  vi.mocked(getDraft).mockResolvedValue(undefined);
  vi.mocked(putDraft).mockResolvedValue(false);
  vi.stubGlobal("grove", { invoke, on: () => () => {} });
  stubMonacoEnvironment();
});

afterEach(() => {
  cleanup();
  vi.resetAllMocks();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function renderEditor(overrides: Partial<FileEditorProps> = {}) {
  let props: FileEditorProps = {
    session,
    path,
    after: source,
    onSave: async () => {},
    openLocation: async () => false,
    structureTreeOpen: false,
    setStructureTreeOpen: () => {},
    ...overrides,
  };
  const file = () => (
    <SnippetLibrary>
      <FileEditor
        key={JSON.stringify([props.session, props.path])}
        {...props}
      />
    </SnippetLibrary>
  );
  const view = render(file());
  return {
    update(next: Partial<FileEditorProps>) {
      props = { ...props, ...next };
      view.rerender(file());
    },
  };
}

const toolbar = () =>
  screen.getByRole<HTMLButtonElement>("button", { name: title });
const panel = () => screen.getByRole("region", { name: title });

it("宣言の位置を使って開き、版の不一致が起きた場合は再検索できる", async () => {
  search.mockResolvedValue({
    kind: "results",
    files: [receipt],
    incomplete: false,
  });
  const openLocation = vi
    .fn<OpenEditorLocation>()
    .mockImplementationOnce(
      async (_location, _excerpt, _signal, reportFailure) => {
        reportFailure?.("移動先の本文が変わりました。");
        return false;
      },
    )
    .mockResolvedValueOnce(true);
  renderEditor({ openLocation });
  await screen.findByText("保存済み");

  fireEvent.click(toolbar());
  const candidateName = "コンポーネント src/receipt.ts Receipt";
  const candidate = await within(panel()).findByRole("button", {
    name: candidateName,
  });
  expect(search).toHaveBeenCalledWith(
    session,
    path,
    sourceVersion,
    expect.any(String),
  );
  fireEvent.click(candidate);
  expect((await within(panel()).findByRole("alert")).textContent).toBe(
    "移動先の本文が変わりました。",
  );
  expect(openLocation).toHaveBeenCalledWith(
    receipt.location,
    undefined,
    expect.any(AbortSignal),
    expect.any(Function),
  );
  expect(editor.getEditors()[0]?.getValue()).toBe(source);

  fireEvent.click(within(panel()).getByRole("button", { name: "閉じる" }));
  expect(editor.getEditors()[0]?.hasTextFocus()).toBe(true);
  fireEvent.click(toolbar());
  fireEvent.click(
    await within(panel()).findByRole("button", {
      name: candidateName,
    }),
  );
  await waitFor(() =>
    expect(screen.queryByRole("region", { name: title })).toBeNull(),
  );
});

it("検索中にセッションを切り替えると、元の検索を取り消して古い候補を表示しない", async () => {
  const old = deferred<AngularRelatedFiles>();
  search
    .mockReturnValueOnce(old.promise)
    .mockResolvedValueOnce({ kind: "results", files: [], incomplete: false });
  const view = renderEditor();
  await screen.findByText("保存済み");

  fireEvent.click(toolbar());
  expect(within(panel()).getByRole("status").textContent).toBe(
    "関連ファイルを探しています…",
  );
  await waitFor(() => expect(search).toHaveBeenCalledOnce());
  const requestId = search.mock.calls[0]?.[3];
  expect(requestId).toEqual(expect.any(String));

  view.update({ session: "別の作業ツリー" });
  expect(cancel).toHaveBeenCalledWith(session, requestId);
  await screen.findByText("保存済み");
  fireEvent.click(toolbar());
  const empty = "関連ファイルが見つかりませんでした。";
  await within(panel()).findByText(empty);

  await act(() =>
    old.resolve({ kind: "results", files: [receipt], incomplete: false }),
  );
  expect(within(panel()).getByText(empty)).toBeDefined();
  expect(within(panel()).queryByText("Receipt", { exact: true })).toBeNull();

  fireEvent.keyDown(panel(), { key: "Escape", isComposing: true });
  expect(panel()).toBe(document.activeElement);
  fireEvent.keyDown(panel(), { key: "Escape" });
  expect(screen.queryByRole("region", { name: title })).toBeNull();
  expect(editor.getEditors()[0]?.hasTextFocus()).toBe(true);
});

it("読み込み失敗と保存済み本文の不一致、確認範囲が限られた結果を区別する", async () => {
  search
    .mockRejectedValueOnce(Error("読み込み失敗"))
    .mockResolvedValueOnce({ kind: "stale" })
    .mockResolvedValueOnce({ kind: "results", files: [], incomplete: true });
  renderEditor();
  await screen.findByText("保存済み");

  fireEvent.click(toolbar());
  expect((await within(panel()).findByRole("alert")).textContent).toBe(
    "関連ファイルを読み込めませんでした。",
  );
  fireEvent.click(toolbar());
  fireEvent.click(toolbar());
  expect((await within(panel()).findByRole("alert")).textContent).toMatch(
    /変更を再読み込み/,
  );
  fireEvent.click(toolbar());
  fireEvent.click(toolbar());
  await within(panel()).findByText(
    "確認できない宣言またはファイルがあります。",
  );
  expect(
    within(panel()).getByText("関連ファイルが見つかりませんでした。"),
  ).toBeDefined();
});

it("未保存の編集がある間は関連ファイルの検索を始めない", async () => {
  renderEditor();
  await screen.findByText("保存済み");
  const pane = editor.getEditors()[0]!;
  act(() => pane.trigger("keyboard", "type", { text: "下書き" }));
  expect(toolbar().disabled).toBe(true);
  fireEvent.click(toolbar());
  expect(search).not.toHaveBeenCalled();
  expect(pane.getValue()).toContain("下書き");
  act(() => pane.getModel()?.undo());
  expect(toolbar().disabled).toBe(false);
});

it("検索元の版を計算している間に一覧を閉じると、遅れて検索を開始しない", async () => {
  search.mockResolvedValue({
    kind: "results",
    files: [receipt],
    incomplete: false,
  });
  renderEditor();
  await screen.findByText("保存済み");
  const version = deferred<ArrayBuffer>();
  vi.spyOn(crypto.subtle, "digest").mockReturnValueOnce(version.promise);

  fireEvent.click(toolbar());
  fireEvent.click(within(panel()).getByRole("button", { name: "閉じる" }));
  await act(() => version.resolve(new ArrayBuffer(32)));
  expect(screen.queryByRole("region", { name: title })).toBeNull();
  expect(search).not.toHaveBeenCalled();
  expect(cancel).not.toHaveBeenCalled();

  fireEvent.click(toolbar());
  await within(panel()).findByRole("button", {
    name: "コンポーネント src/receipt.ts Receipt",
  });
  expect(search).toHaveBeenCalledExactlyOnceWith(
    session,
    path,
    sourceVersion,
    expect.any(String),
  );
});
