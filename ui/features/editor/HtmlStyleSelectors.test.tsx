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
import { deferred } from "../../../test/deferred.ts";
import { stubMonacoEnvironment } from "../../../test/monacoEnvironment.ts";
import { getDraft, putDraft } from "./drafts.ts";
import { FileEditor, type OpenEditorLocation } from "./FileEditor.tsx";
import { SnippetLibrary } from "./SnippetLibrary.tsx";
import * as versioning from "./textVersion.ts";

vi.mock("./htmlStyleSearch.ts", async () => {
  const { findHtmlStyleMatches } = await import("./htmlStyleMatches.ts");
  return {
    searchHtmlStyles: (
      request: { source: string; path: string; cursor: number },
      readStylesheet: (path: string, maxBytes: number) => Promise<string>,
      signal: AbortSignal,
    ) =>
      findHtmlStyleMatches(
        request.source,
        request.path,
        request.cursor,
        readStylesheet,
        signal,
      ),
  };
});
vi.mock("./drafts.ts", () => ({ getDraft: vi.fn(), putDraft: vi.fn() }));

const session = "領収書";
const path = "orders/receipt.html";
const cssPath = "orders/receipt.css";
const source = `<link rel="stylesheet" href="./receipt.css">
<style>  .order {}</style>
<p class="order">領収書</p>`;
const css = "\uFEFF/* 領収書 */\r\nli > .order { color: green }\r\n";
const title = "CSS セレクターを探す";
const read = vi.fn<(...args: unknown[]) => Promise<string>>();
const hash = (text: string) => createHash("sha256").update(text).digest("hex");

beforeEach(() => {
  vi.mocked(getDraft).mockResolvedValue(undefined);
  vi.mocked(putDraft).mockResolvedValue(false);
  vi.stubGlobal("grove", {
    invoke: async (method: string, ...args: unknown[]) => {
      if (method === "read") return read(...args);
    },
    on: () => () => {},
  });
  stubMonacoEnvironment();
});

afterEach(() => {
  cleanup();
  vi.resetAllMocks();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function file(session: string, openLocation: OpenEditorLocation) {
  return (
    <SnippetLibrary>
      <FileEditor
        key={session}
        session={session}
        path={path}
        after={source}
        onSave={async () => {}}
        openLocation={openLocation}
        structureTreeOpen={false}
        setStructureTreeOpen={() => {}}
      />
    </SnippetLibrary>
  );
}

const pane = () => editor.getEditors()[0];
const search = () =>
  fireEvent.click(screen.getByRole("button", { name: title }));
const panel = () => screen.getByRole("region", { name: title });
const editAtClass = () =>
  act(() => pane().setPosition({ lineNumber: 3, column: 12 }));

it("選んだクラスの埋め込み位置に未保存の本文のまま戻り、エディターにフォーカスを戻す", async () => {
  read.mockResolvedValue(css);
  const openLocation = vi.fn<OpenEditorLocation>();
  render(file(session, openLocation));
  await screen.findByText("保存済み");
  act(() =>
    pane().trigger("keyboard", "type", { text: "<!-- 手元の編集 -->" }),
  );
  editAtClass();
  search();
  fireEvent.click(
    await within(panel()).findByRole("button", {
      name: /orders\/receipt\.html:2:10.*\.order/,
    }),
  );
  expect(screen.queryByRole("region", { name: title })).toBeNull();
  expect(pane().getPosition()).toMatchObject({ lineNumber: 2, column: 10 });
  expect(pane().getValue()).toBe(`<!-- 手元の編集 -->${source}`);
  expect(pane().hasTextFocus()).toBe(true);
  expect(openLocation).not.toHaveBeenCalled();
});

it("移動直前に照合するため HTML と CSS の版を渡し、失効時に再検索できる", async () => {
  read.mockResolvedValue(css);
  const openLocation = vi
    .fn<OpenEditorLocation>()
    .mockImplementationOnce(async (_location, _excerpt, _signal, report) => {
      report?.("検索した位置が変わりました。");
      return false;
    })
    .mockResolvedValue(true);
  render(file(session, openLocation));
  await screen.findByText("保存済み");
  editAtClass();
  search();
  const name = /orders\/receipt\.css:2:6.*\.order/;
  fireEvent.click(await within(panel()).findByRole("button", { name }));
  expect((await within(panel()).findByRole("alert")).textContent).toBe(
    "検索した位置が変わりました。",
  );
  expect(openLocation).toHaveBeenCalledWith(
    {
      session,
      path: cssPath,
      sourceFile: { path, version: hash(source) },
      line: 2,
      column: 6,
      version: hash(css),
    },
    undefined,
    expect.any(AbortSignal),
    expect.any(Function),
  );
  fireEvent.keyDown(panel(), { key: "Escape", isComposing: true });
  expect(panel()).toBe(document.activeElement);
  fireEvent.keyDown(panel(), { key: "Escape" });
  expect(pane().hasTextFocus()).toBe(true);
  search();
  fireEvent.click(await within(panel()).findByRole("button", { name }));
  await waitFor(() =>
    expect(screen.queryByRole("region", { name: title })).toBeNull(),
  );
});

it("クラス名を変更したり別のセッションへ移ったりしている間の古い検索結果が出ない", async () => {
  const edited = deferred<string>();
  const replaced = deferred<string>();
  read
    .mockReturnValueOnce(edited.promise)
    .mockReturnValueOnce(replaced.promise);
  const openLocation = vi.fn<OpenEditorLocation>();
  const view = render(file(session, openLocation));
  await screen.findByText("保存済み");
  editAtClass();
  search();
  await waitFor(() =>
    expect(read).toHaveBeenCalledExactlyOnceWith(session, cssPath, 512 * 1024),
  );
  act(() => pane().trigger("keyboard", "type", { text: "new" }));
  await act(() => edited.resolve(css));
  expect(screen.queryByRole("region", { name: title })).toBeNull();
  search();
  await waitFor(() => expect(read).toHaveBeenCalledTimes(2));
  view.rerender(file("別の作業ツリー", openLocation));
  await act(() => replaced.resolve(css));
  expect(screen.queryByRole("region", { name: title })).toBeNull();
});

it("移動の照合中に別の候補を選んだときは、先に選んだ候補に戻らない", async () => {
  read.mockResolvedValue("main .order {}\nfooter .order {}");
  const openLocation = vi.fn<OpenEditorLocation>().mockResolvedValue(false);
  render(file(session, openLocation));
  await screen.findByText("保存済み");
  editAtClass();
  search();
  const main = await within(panel()).findByRole("button", {
    name: /main \.order$/,
  });
  const footer = within(panel()).getByRole("button", {
    name: /footer \.order$/,
  });
  const first = deferred<string>();
  vi.spyOn(versioning, "textVersion")
    .mockReturnValueOnce(first.promise)
    .mockResolvedValueOnce(hash(source));
  fireEvent.click(main);
  fireEvent.click(footer);
  await waitFor(() =>
    expect(
      openLocation.mock.calls.map(([location]) => [
        location.path,
        location.line,
        location.column,
      ]),
    ).toEqual([[cssPath, 2, 8]]),
  );
  await act(() => first.resolve(hash(source)));
  expect(openLocation).toHaveBeenCalledOnce();
});

it("クラス名にカーソルがない場合に対象を案内し、読み込めなかった CSS と候補がない場合を表示する", async () => {
  const openLocation = vi.fn<OpenEditorLocation>();
  read.mockRejectedValue(Error("CSS が見つかりません"));
  render(file(session, openLocation));
  await screen.findByText("保存済み");
  act(() => pane().setPosition({ lineNumber: 1, column: 1 }));
  search();
  await within(panel()).findByText(
    "class 属性のクラス名にカーソルを置いてください。",
  );
  expect(read).not.toHaveBeenCalled();
  fireEvent.click(within(panel()).getByRole("button", { name: "閉じる" }));
  expect(pane().hasTextFocus()).toBe(true);
  act(() => {
    pane().setSelection({
      startLineNumber: 3,
      startColumn: 11,
      endLineNumber: 3,
      endColumn: 16,
    });
    pane().trigger("keyboard", "type", { text: "unknown" });
  });
  search();
  await within(panel()).findByText(
    "検索したスタイルに該当するクラスセレクターはありません。",
  );
  expect(
    within(panel()).getByText(
      "検索できなかったスタイルがあるか、検索上限に達しました。",
    ),
  ).toBeDefined();
  expect(openLocation).not.toHaveBeenCalled();
});
