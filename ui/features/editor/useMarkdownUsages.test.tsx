// @vitest-environment jsdom
import { createHash } from "node:crypto";
import { useRef } from "react";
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
import type { OpenEditorLocation } from "./FileEditor.tsx";
import type { MarkdownUsageResult } from "./markdownUsageSearch.ts";
import { searchMarkdownUsages } from "./searchMarkdownUsages.ts";
import { useMarkdownUsages } from "./useMarkdownUsages.tsx";

vi.mock("./searchMarkdownUsages.ts", () => ({ searchMarkdownUsages: vi.fn() }));

const search = vi.mocked(searchMarkdownUsages);
const session = "作業ツリーA";
const path = "README.md";
const otherPath = "docs/guide.md";
const files = [path, otherPath];
const title = "見出しへのリンクを検索";
const savedSource = "# 準備\n\n[手順](#準備)\n";
const draftSource = "# 準備\n\n確認中の原稿\n\n   [手順](#準備)\n";
const localMatch = { path, line: 5, column: 4, excerpt: "[手順](#準備)" };

function found(
  matches: Extract<MarkdownUsageResult, { kind: "matches" }>["matches"],
  localOnly = false,
): MarkdownUsageResult {
  return {
    kind: "matches",
    label: "準備",
    slug: "準備",
    path,
    localOnly,
    matches,
    unread: 0,
    omitted: 0,
    limited: false,
  };
}

function Controls({
  pane,
  openLocation,
  currentSession,
  dirty,
  listed = true,
}: {
  pane: editor.IStandaloneCodeEditor;
  openLocation: OpenEditorLocation;
  currentSession: string;
  dirty: boolean;
  listed?: boolean;
}) {
  const ref = useRef(pane);
  const { toolbar, panel } = useMarkdownUsages(
    currentSession,
    path,
    savedSource,
    true,
    dirty,
    listed ? files : undefined,
    ref,
    openLocation,
  );
  return (
    <>
      {toolbar}
      {panel}
    </>
  );
}

function setup({
  dirty = false,
  listed = true,
  openLocation = vi.fn<OpenEditorLocation>(),
} = {}) {
  const model = editor.createModel(
    dirty ? draftSource : savedSource,
    "markdown",
  );
  const host = document.createElement("div");
  document.body.append(host);
  const pane = editor.create(host, { model, minimap: { enabled: false } });
  pane.setPosition({ lineNumber: 1, column: 3 });
  const controls = (currentSession: string) => (
    <Controls
      pane={pane}
      openLocation={openLocation}
      currentSession={currentSession}
      dirty={dirty}
      listed={listed}
    />
  );
  const view = render(controls(session));
  return {
    model,
    pane,
    selectSession: (name: string) => view.rerender(controls(name)),
    openLocation,
  };
}

const toolbar = () => screen.getByRole("button", { name: title });
const panel = () => screen.getByRole("region", { name: title });
const noPanel = () => screen.queryByRole("region", { name: title });

beforeEach(stubMonacoEnvironment);
afterEach(() => {
  cleanup();
  for (const pane of editor.getEditors()) pane.dispose();
  for (const model of editor.getModels()) model.dispose();
  document.body.replaceChildren();
  vi.resetAllMocks();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it("未保存の見出しから現在の原稿を検索し、原稿を変更せず該当行を開く", async () => {
  search.mockResolvedValue(found([localMatch], true));
  const { model, pane, openLocation } = setup({ dirty: true });
  fireEvent.click(toolbar());

  const [query] = search.mock.calls[0] ?? [];
  expect(query).toMatchObject({
    source: draftSource,
    path,
    line: 1,
    localOnly: true,
  });
  expect(await within(panel()).findByText(/この文書内だけを検索/)).toBeTruthy();
  fireEvent.click(
    within(panel()).getByRole("button", {
      name: "README.md:5:4 [手順](#準備)",
    }),
  );

  expect(pane.getPosition()).toMatchObject({ lineNumber: 5, column: 4 });
  expect(pane.hasTextFocus()).toBe(true);
  expect(model.getValue()).toBe(draftSource);
  expect(noPanel()).toBeNull();
  expect(openLocation).not.toHaveBeenCalled();
});

it.each(["本文の編集", "セッション切り替え"])(
  "検索中の%sで要求を中断し、遅い応答を表示しない",
  async (change) => {
    const reply = deferred<MarkdownUsageResult>();
    search.mockReturnValueOnce(reply.promise);
    const { model, selectSession } = setup();
    fireEvent.click(toolbar());
    const signal = search.mock.calls[0][2];
    expect(within(panel()).getByRole("status").textContent).toContain(
      "検索しています",
    );

    if (change === "本文の編集") {
      act(() => model.setValue("# 改訂版\n"));
    } else {
      selectSession("作業ツリーB");
    }
    await act(() => reply.resolve(found([localMatch])));

    expect(signal.aborted).toBe(true);
    expect(noPanel()).toBeNull();
  },
);

it("別原稿のリンクは検索元と移動先の版を照合し、移動失敗後に結果から再試行できる", async () => {
  const otherSource = "# 手順\n\n   [準備](../README.md#準備)\n";
  const version = createHash("sha256").update(otherSource).digest("hex");
  const otherMatch = {
    path: otherPath,
    line: 3,
    column: 4,
    excerpt: "[準備](../README.md#準備)",
    version,
  };
  search.mockResolvedValue(found([otherMatch]));
  const error = "検索後にファイルが変わりました。";
  const openLocation = vi
    .fn<OpenEditorLocation>()
    .mockImplementationOnce(async (_location, _excerpt, _signal, report) => {
      report?.(error);
      return false;
    })
    .mockResolvedValueOnce(true);
  const { pane } = setup({ openLocation });

  fireEvent.click(toolbar());
  expect(search.mock.calls[0][0]).toMatchObject({
    path,
    files,
    localOnly: false,
  });
  const match = await within(panel()).findByRole("button", {
    name: "docs/guide.md:3:4 [準備](../README.md#準備)",
  });
  fireEvent.click(match);

  expect((await within(panel()).findByRole("alert")).textContent).toBe(error);
  expect(openLocation).toHaveBeenCalledExactlyOnceWith(
    {
      session,
      path: otherPath,
      line: 3,
      column: 4,
      version,
      sourceFile: {
        path,
        version: createHash("sha256").update(savedSource).digest("hex"),
      },
    },
    undefined,
    expect.any(AbortSignal),
    expect.any(Function),
  );
  expect(pane.getPosition()).toMatchObject({ lineNumber: 1, column: 3 });
  fireEvent.click(match);
  await waitFor(() => expect(noPanel()).toBeNull());
});

it("IME 変換中は検索や Esc での取消を避け、変換後に Esc で本文へ戻る", async () => {
  const reply = deferred<MarkdownUsageResult>();
  search.mockReturnValueOnce(reply.promise);
  const { pane } = setup();
  const host = pane.getDomNode();
  host?.setAttribute("data-editor-composing", "");
  fireEvent.click(toolbar());
  expect(search).not.toHaveBeenCalled();
  expect(noPanel()).toBeNull();

  host?.removeAttribute("data-editor-composing");
  fireEvent.click(toolbar());
  const signal = search.mock.calls[0][2];
  expect(document.activeElement).toBe(panel());
  fireEvent.keyDown(panel(), { key: "Escape", isComposing: true });
  expect(signal.aborted).toBe(false);
  expect(panel()).toBe(document.activeElement);

  fireEvent.keyDown(panel(), { key: "Escape" });
  expect(signal.aborted).toBe(true);
  expect(pane.hasTextFocus()).toBe(true);
  await act(() => reply.resolve(found([localMatch])));
  expect(noPanel()).toBeNull();
});

it("解析が失敗したときに一致なしと表示せず、もう一度検索できる", async () => {
  search
    .mockRejectedValueOnce(Error("failed"))
    .mockResolvedValueOnce(found([]));
  setup();
  fireEvent.click(toolbar());
  expect((await within(panel()).findByRole("alert")).textContent).toContain(
    "検索できませんでした",
  );
  fireEvent.click(toolbar());
  await waitFor(() =>
    expect(within(panel()).getByRole("status").textContent).toContain(
      "見つかりませんでした",
    ),
  );
  expect(within(panel()).queryByRole("alert")).toBeNull();
});
it("リンク元を開く通信でエラーが起きても位置と抜粋を保持する", async () => {
  search.mockResolvedValueOnce(
    found([{ ...localMatch, path: otherPath, version: "a".repeat(64) }]),
  );
  setup({
    openLocation: vi
      .fn<OpenEditorLocation>()
      .mockRejectedValue(Error("failed")),
  });
  fireEvent.click(toolbar());
  const match = await within(panel()).findByRole("button", {
    name: /docs\/guide.md/,
  });
  fireEvent.click(match);
  expect((await within(panel()).findByRole("alert")).textContent).toContain(
    "開けませんでした",
  );
  expect(match.isConnected).toBe(true);
});

it("ファイル一覧がまだないときは作業ツリー全体の結果として扱わない", async () => {
  search.mockResolvedValueOnce(found([]));
  setup({ listed: false });
  fireEvent.click(toolbar());
  expect((await within(panel()).findByRole("alert")).textContent).toContain(
    "この文書だけ",
  );
  expect(search.mock.calls[0][0].files).toEqual([]);
});

it("エディター内で日本語を変換しているときは未確定の原稿を検索しない", () => {
  const { pane } = setup();
  pane.focus();
  const input = screen.getByRole("textbox", { name: "Editor content" });
  fireEvent.compositionStart(input);
  expect(pane.inComposition).toBe(true);
  fireEvent.click(toolbar());
  expect(search).not.toHaveBeenCalled();
  expect(noPanel()).toBeNull();
  fireEvent.compositionEnd(input);
});
