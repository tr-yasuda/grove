// @vitest-environment jsdom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { editor, Selection } from "monaco-editor/editor/editor.api.js";
import { useState } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { deferred } from "../../../test/deferred.ts";
import { stubMonacoEnvironment } from "../../../test/monacoEnvironment.ts";
import type { LineBookmark } from "../workspace/lineBookmarks.ts";
import { getDraft, putDraft } from "./drafts.ts";
import { FileEditor } from "./FileEditor.tsx";
import { captureLineBookmark } from "./lineBookmarkAnchor.ts";
import { SnippetLibrary } from "./SnippetLibrary.tsx";
import type { EditorLineBookmarkActions } from "./useEditorLineBookmarks.ts";

vi.mock("./drafts.ts", () => ({ getDraft: vi.fn(), putDraft: vi.fn() }));
const path = "report.txt";
const text = "はじめ\n目印\nおわり";
const session = "editor-bookmarks";
const unavailable = /ブックマークの行を確認できません/;
const writeFailure = /行ブックマークを保存できませんでした/;

beforeEach(() => {
  stubMonacoEnvironment();
  vi.mocked(getDraft).mockResolvedValue(undefined);
  vi.mocked(putDraft).mockResolvedValue(false);
  vi.stubGlobal("indexedDB", {
    open() {
      const request = { onerror: () => {}, error: new Error("Test profile") };
      queueMicrotask(() => request.onerror());
      return request;
    },
  });
  vi.stubGlobal("grove", {
    invoke: vi.fn().mockResolvedValue({}),
    on: () => () => {},
  });
});

afterEach(() => {
  cleanup();
  localStorage.clear();
  vi.resetAllMocks();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function pane() {
  const [active] = editor.getEditors();
  if (!active) throw Error("エディターを開けませんでした");
  return active;
}

function bookmarkStore(initial: LineBookmark[] = []) {
  const removing = new Set<string>();
  return {
    removing,
    store: {
      entries: initial,
      loading: false,
      loadFailed: false,
      reload: vi.fn(),
      add: vi.fn().mockResolvedValue(true),
      isAvailable: (id: string) => !removing.has(id),
      prepareSave: vi.fn(),
      rename: vi.fn(),
      remove: vi.fn(),
    } satisfies EditorLineBookmarkActions["store"],
  };
}

function openFile(
  store: EditorLineBookmarkActions["store"],
  bookmarkToOpen?: LineBookmark,
  initialText = text,
) {
  const finishJump = vi.fn();
  const recordJump = vi.fn();
  const saveFile = vi.fn().mockResolvedValue(undefined);
  function BookmarkControls({
    current,
  }: {
    current: EditorLineBookmarkActions["store"];
  }) {
    const [jump, setJump] = useState<EditorLineBookmarkActions["jump"]>();
    return (
      <SnippetLibrary>
        {bookmarkToOpen && (
          <button
            type="button"
            onClick={() => setJump({ session, bookmark: bookmarkToOpen })}
          >
            記録した行を開く
          </button>
        )}
        <FileEditor
          session={session}
          path={path}
          after={initialText}
          onSave={saveFile}
          openLocation={async () => false}
          structureTreeOpen={false}
          setStructureTreeOpen={() => {}}
          lineBookmarks={{ store: current, jump, finishJump, recordJump }}
        />
      </SnippetLibrary>
    );
  }
  const view = render(<BookmarkControls current={store} />);
  return {
    ...view,
    finishJump,
    recordJump,
    updateBookmarks(entries: LineBookmark[]) {
      view.rerender(<BookmarkControls current={{ ...store, entries }} />);
    },
  };
}

async function targetBookmark(source = text): Promise<LineBookmark> {
  return { id: "target", path, anchor: await captureLineBookmark(source, 2) };
}

function targetDecoration() {
  return pane()
    .getModel()
    ?.getAllDecorations()
    .filter(
      ({ options }) => options.linesDecorationsClassName === "gc-line-bookmark",
    );
}

function addCurrentBookmark() {
  fireEvent.click(screen.getByRole("button", { name: "現在行をブックマーク" }));
}

function openRecordedLine() {
  fireEvent.click(screen.getByRole("button", { name: "記録した行を開く" }));
}

it("行を登録中に同じ操作を繰り返しても1件だけ保存し、拒否された印は取り除く", async () => {
  const pending = deferred<boolean>();
  const { store } = bookmarkStore();
  store.add.mockReturnValueOnce(pending.promise).mockResolvedValueOnce(true);
  openFile(store);
  await screen.findByText("保存済み");
  act(() => pane().setPosition({ lineNumber: 2, column: 1 }));
  addCurrentBookmark();
  expect(targetDecoration()).toHaveLength(1);
  addCurrentBookmark();
  expect(store.add).toHaveBeenCalledExactlyOnceWith(
    expect.any(String),
    path,
    text,
    2,
  );
  await act(async () => pending.resolve(false));
  expect(targetDecoration()).toHaveLength(0);
  await act(async () => addCurrentBookmark());
  expect(store.add).toHaveBeenCalledTimes(2);
  expect(targetDecoration()).toHaveLength(1);
  addCurrentBookmark();
  expect(store.add).toHaveBeenCalledTimes(2);
});

it("行ブックマークの保存に失敗したら印を消し、同じ行を再登録できる", async () => {
  const { store } = bookmarkStore();
  store.add.mockRejectedValueOnce(new Error("Unable to save"));
  openFile(store);
  await screen.findByText("保存済み");
  act(() => pane().setPosition({ lineNumber: 3, column: 1 }));
  addCurrentBookmark();
  await screen.findByText(writeFailure);
  expect(targetDecoration()).toHaveLength(0);
  addCurrentBookmark();
  expect(screen.queryByText(writeFailure)).toBeNull();
  expect(store.add).toHaveBeenCalledTimes(2);
  expect(targetDecoration()).toHaveLength(1);
});

it("行の手前に改行を加えても、別ファイルのブックマークを混ぜずに追跡した行へ移動する", async () => {
  const target = await targetBookmark();
  const { store } = bookmarkStore([
    target,
    { ...target, id: "other", path: "other.txt" },
  ]);
  const { finishJump, recordJump } = openFile(store, target);
  await screen.findByText("保存済み");
  await waitFor(() => expect(targetDecoration()).toHaveLength(1));
  act(() => pane().trigger("keyboard", "paste", { text: "追加\n" }));
  act(() => pane().setPosition({ lineNumber: 1, column: 1 }));
  openRecordedLine();
  await waitFor(() =>
    expect(finishJump).toHaveBeenCalledExactlyOnceWith({
      session,
      bookmark: target,
    }),
  );
  expect(recordJump).toHaveBeenCalledExactlyOnceWith(
    { session, bookmark: target },
    3,
  );
  expect(pane().getPosition()).toMatchObject({ lineNumber: 3, column: 1 });
  expect(pane().hasTextFocus()).toBe(true);
  expect(targetDecoration()).toHaveLength(1);
});

it("ディスクの本文を照合できない場合は移動せず、元の本文に戻した後は再照合して移動できる", async () => {
  const target = await targetBookmark();
  const { store } = bookmarkStore([target]);
  const { finishJump, recordJump } = openFile(
    store,
    target,
    "外部の変更\n" + text,
  );
  await screen.findByText("保存済み");
  openRecordedLine();
  await screen.findByText(unavailable);
  expect(recordJump).not.toHaveBeenCalled();
  expect(finishJump).toHaveBeenCalledOnce();
  expect(pane().getPosition()).toMatchObject({ lineNumber: 1, column: 1 });
  act(() => pane().setSelection(new Selection(1, 1, 2, 1)));
  act(() => pane().trigger("keyboard", "deleteLeft", undefined));
  await waitFor(() => expect(targetDecoration()).toHaveLength(1));
  openRecordedLine();
  await waitFor(() =>
    expect(recordJump).toHaveBeenCalledExactlyOnceWith(
      { session, bookmark: target },
      2,
    ),
  );
  expect(screen.queryByText(unavailable)).toBeNull();
});

it.each(["一覧から削除", "解除処理中"])(
  "ブックマークが%sなら、表示されたままの移動要求でカーソルを動かさない",
  async (status) => {
    const target = await targetBookmark();
    const { store, removing } = bookmarkStore(
      status === "一覧から削除" ? [] : [target],
    );
    const { finishJump, recordJump } = openFile(store, target);
    await screen.findByText("保存済み");
    removing.add(target.id);
    openRecordedLine();
    expect(finishJump).toHaveBeenCalledExactlyOnceWith({
      session,
      bookmark: target,
    });
    expect(recordJump).not.toHaveBeenCalled();
    expect(pane().getPosition()).toMatchObject({ lineNumber: 1, column: 1 });
  },
);

it.each(["本文を編集", "解除を開始", "画面を閉じる", "照合エラー"])(
  "移動の照合を待つ間に%sと、古い要求を反映しない",
  async (change) => {
    const target = await targetBookmark();
    const { store, removing } = bookmarkStore([target]);
    const { finishJump, recordJump, unmount } = openFile(store, target);
    const release = deferred<void>();
    const originalDigest = crypto.subtle.digest.bind(crypto.subtle);
    vi.spyOn(crypto.subtle, "digest").mockImplementation(
      async (algorithm, data) => {
        await release.promise;
        if (change === "照合エラー") throw new Error("Digest unavailable");
        return originalDigest(algorithm, data);
      },
    );
    await screen.findByText("保存済み");
    openRecordedLine();
    if (change === "本文を編集") {
      act(() => pane().trigger("keyboard", "paste", { text: "追記\n" }));
    } else if (change === "解除を開始") {
      removing.add(target.id);
    } else if (change === "画面を閉じる") {
      unmount();
    }
    await act(async () => release.resolve());
    if (change === "本文を編集" || change === "照合エラー") {
      await screen.findByText(unavailable);
    }
    const expectedCompletions = Number(change !== "画面を閉じる");
    await waitFor(() =>
      expect(finishJump).toHaveBeenCalledTimes(expectedCompletions),
    );
    expect(recordJump).not.toHaveBeenCalled();
  },
);

it("一覧の更新が続いても、照合中の行を追跡しながら保存途中の印を残す", async () => {
  const target = await targetBookmark();
  const buffer = deferred<void>();
  const addition = deferred<boolean>();
  const { store } = bookmarkStore([target]);
  store.add.mockReturnValueOnce(addition.promise);
  const realDigest = crypto.subtle.digest.bind(crypto.subtle);
  const started = deferred<void>();
  vi.spyOn(crypto.subtle, "digest").mockImplementationOnce(
    async (algorithm, data) => {
      started.resolve();
      await buffer.promise;
      return realDigest(algorithm, data);
    },
  );

  const { updateBookmarks } = openFile(store);
  await screen.findByText("保存済み");
  await started.promise;
  act(() => pane().setPosition({ lineNumber: 3, column: 1 }));
  addCurrentBookmark();
  act(() => pane().setPosition({ lineNumber: 1, column: 1 }));
  act(() => pane().trigger("keyboard", "paste", { text: "編集\n" }));
  updateBookmarks([{ ...target, name: "別画面で付けた名前" }]);
  expect(targetDecoration()?.map(({ range }) => range.startLineNumber)).toEqual(
    [4],
  );

  await act(async () => buffer.resolve());
  const markedLines = () =>
    targetDecoration()
      ?.map(({ range }) => range.startLineNumber)
      .sort();
  await waitFor(() => expect(markedLines()).toEqual([3, 4]));
  updateBookmarks([{ ...target, name: "更新した名前" }]);
  expect(markedLines()).toEqual([3, 4]);

  await act(async () => addition.resolve(false));
  expect(markedLines()).toEqual([3]);
});
