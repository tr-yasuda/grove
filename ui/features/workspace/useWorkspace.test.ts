// @vitest-environment jsdom
import * as submission from "../activity/useSubmission.ts";

import { errorWithMessage } from "../../../test/errorWithMessage.ts";
import { createHash, webcrypto } from "node:crypto";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { deferred } from "../../../test/deferred.ts";
import * as bookmarkStorage from "./bookmarkStorage.ts";
import { useWorkspace } from "./useWorkspace.ts";

afterEach(() => {
  cleanup();
  localStorage.clear();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});
it("前回の完了情報が後から届いてもセッションの初回検査は一度だけ行い、要求に応じて更新する", async () => {
  localStorage.setItem("current", JSON.stringify("alpha"));
  const inspect = vi.fn((id: string) => ({
    rev: id,
    files: ["file"],
    branches: ["main"],
    trees: ["tree"],
  }));
  window.grove = {
    on: () => () => {},
    invoke: async (method, ...args) => {
      switch (method) {
        case "list":
          return ["alpha", "bravo"].map((id) => ({
            id,
            state: "completed",
            base: "head",
          }));
        case "detail":
          return {
            points: [{ label: "After", time: 123 }],
            events: [],
            notes: [],
            asks: [],
          };
        case "inspect":
          return inspect(String(args[0]));
        case "changes":
          return [];
        default:
          throw Error(method);
      }
    },
  };
  const { result } = renderHook(useWorkspace);
  await waitFor(() => expect(result.current.meta?.rev).toBe("alpha"));
  act(() => result.current.navigate("bravo"));
  await waitFor(() => expect(result.current.meta?.rev).toBe("bravo"));
  expect(inspect.mock.calls).toEqual([["alpha"], ["bravo"]]);
  const first = result.current.meta;
  act(() => result.current.refreshChanges());
  await waitFor(() => expect(inspect).toHaveBeenCalledTimes(3));
  await waitFor(() => expect(result.current.updating).toBe(false));
  expect(result.current.meta?.branches).toBe(first?.branches);
  expect(result.current.meta?.trees).toBe(first?.trees);
  act(() => result.current.navigate("alpha"));
  await waitFor(() => expect(inspect).toHaveBeenCalledTimes(4), {
    timeout: 2000,
  });
  expect(result.current.meta?.rev).toBe("alpha");
});

it("承認待ち中に明示的に更新するとステージ情報を再検査する", async () => {
  localStorage.setItem("current", JSON.stringify("session"));
  let stagedChangesDiffer = false;
  const inspect = vi.fn(() => ({
    rev: "base",
    files: [],
    branches: [],
    trees: [],
    stagedChangesDiffer,
  }));
  window.grove = {
    on: () => () => {},
    invoke: async (method) => {
      switch (method) {
        case "list":
          return [{ id: "session", state: "waiting", base: "base" }];
        case "detail":
          return { events: [], points: [], notes: [], asks: [] };
        case "inspect":
          return inspect();
        case "changes":
          return [];
        default:
          throw Error(method);
      }
    },
  };
  const { result } = renderHook(useWorkspace);
  await waitFor(() =>
    expect(result.current.meta?.stagedChangesDiffer).toBe(false),
  );
  stagedChangesDiffer = true;
  await act(async () => result.current.refreshChanges());
  expect(result.current.meta?.stagedChangesDiffer).toBe(true);
  expect(inspect).toHaveBeenCalledTimes(2);
});

// Both sessions change the same path. A cache that matches only the path,
// or that never refreshes a restored comparison, must fail these scenarios.
async function openTwoReviews() {
  localStorage.setItem("current", JSON.stringify("alpha"));
  const revisions = new Map([
    ["alpha", "alpha-1"],
    ["bravo", "bravo-1"],
  ]);
  const completedAt = new Map([
    ["alpha", 123],
    ["bravo", 456],
  ]);
  const inspect = vi.fn((sessionId: string) => ({
    rev: revisions.get(sessionId),
    files: ["index.ts"],
    branches: ["main"],
    trees: ["tree"],
  }));
  const changes = vi.fn(() => [
    { path: "index.ts", oldPath: "index.ts", status: "M" },
  ]);
  const readDiff = vi.fn((revision: unknown, _path: unknown) => ({
    before: "original",
    after: revision,
  }));
  window.grove = {
    on: () => () => {},
    invoke: async (method, sessionId, _base, revision, path) => {
      switch (method) {
        case "list":
          return Array.from(revisions.keys(), (id) => ({
            id,
            state: "completed",
            base: "head",
          }));
        case "detail":
          return {
            points: [
              { label: "After", time: completedAt.get(String(sessionId)) },
            ],
            events: [],
            notes: [],
            asks: [],
          };
        case "inspect":
          return inspect(String(sessionId));
        case "changes":
          return changes();
        case "diff":
          return readDiff(revision, path);
        default:
          throw Error(method);
      }
    },
  };
  const { result, unmount } = renderHook(useWorkspace);
  const navigate = (id: string) => act(async () => result.current.navigate(id));
  const preview = () => result.current.canvas.preview?.after;
  await waitFor(() => expect(preview()).toBe("alpha-1"));
  await navigate("bravo");
  await waitFor(() => expect(preview()).toBe("bravo-1"));
  expect(inspect.mock.calls).toEqual([["alpha"], ["bravo"]]);
  expect(changes).toHaveBeenCalledTimes(2);
  inspect.mockClear();
  changes.mockClear();
  readDiff.mockClear();
  vi.useFakeTimers();
  return {
    result,
    unmount,
    navigate,
    preview,
    revisions,
    completedAt,
    inspect,
    changes,
    readDiff,
  };
}

it("最後に選んだセッションでは150msで外部変更の再検査を始める", async () => {
  const { navigate, inspect, revisions, preview } = await openTwoReviews();
  revisions.set("alpha", "alpha-new");
  await navigate("alpha");
  await act(async () => vi.advanceTimersByTimeAsync(150));
  expect(inspect.mock.calls).toEqual([["alpha"]]);
  expect(preview()).toBe("alpha-new");
});

it("例外のソースを照合中にセッションを替えると、移動先のエディターを保つ", async () => {
  const { result, navigate, preview } = await openTwoReviews();
  const read = deferred<{
    location: {
      session: string;
      path: string;
      line: number;
      column: number;
      version: string;
    };
    content: string;
  }>();
  const invoke = window.grove.invoke;
  const lookup = vi
    .spyOn(window.grove, "invoke")
    .mockImplementation((method, ...args) =>
      method === "readVitePreviewException"
        ? read.promise
        : invoke(method, ...args),
    );
  const pending = result.current.openWorktreeLocation({
    session: "bravo",
    previewRun: "bravo-preview",
    exception: 1,
  });
  expect(lookup).toHaveBeenCalledWith(
    "readVitePreviewException",
    "bravo",
    "bravo-preview",
    1,
  );
  await navigate("alpha");
  await act(async () =>
    read.resolve({
      location: {
        session: "bravo",
        path: "index.ts",
        line: 1,
        column: 1,
        version: "fixture-version",
      },
      content: "別作業先の本文",
    }),
  );
  expect(await pending).toBe(false);
  expect(result.current.id).toBe("alpha");
  expect(preview()).toBe("alpha-1");
  expect(result.current.canvas.fileLocation).toBeUndefined();
});

it("切り替え途中の走査を取り消し、移動先が決まってからキャッシュ済みのプレビューを再検証する", async () => {
  const { result, navigate, preview, revisions, inspect, changes } =
    await openTwoReviews();
  revisions.set("bravo", "bravo-external-edit");
  await navigate("alpha");
  expect(preview()).toBe("alpha-1");
  expect(result.current.updating).toBe(true);
  await navigate("bravo");
  expect(preview()).toBe("bravo-1");
  expect(inspect).not.toHaveBeenCalled();
  expect(changes).not.toHaveBeenCalled();
  await act(async () => {
    await vi.runAllTimersAsync();
  });
  expect(inspect.mock.calls).toEqual([["bravo"]]);
  expect(changes).toHaveBeenCalledTimes(1);
  expect(preview()).toBe("bravo-external-edit");
  expect(result.current.updating).toBe(false);
});

it("明示的な更新要求があれば保留中の走査を取り消して直ちに更新する", async () => {
  const { result, navigate, preview, revisions, inspect } =
    await openTwoReviews();
  await navigate("alpha");
  revisions.set("alpha", "alpha-edited");
  expect(inspect).not.toHaveBeenCalled();
  await act(async () => result.current.refreshChanges());
  expect(preview()).toBe("alpha-edited");
  await act(async () => {
    await vi.runAllTimersAsync();
  });
  expect(inspect.mock.calls).toEqual([["alpha"]]);
});

it("離れている間に別の実行が完了していたらキャッシュの待ち時間を省いて更新する", async () => {
  const { navigate, preview, revisions, completedAt, inspect } =
    await openTwoReviews();
  revisions.set("alpha", "alpha-next-turn");
  completedAt.set("alpha", 789);
  await navigate("alpha");
  expect(inspect.mock.calls).toEqual([["alpha"]]);
  expect(preview()).toBe("alpha-next-turn");
});

it("比較元を変えるときは新しい改名一覧を取得してから差分を計算する", async () => {
  const { result } = await openTwoReviews();
  const changedPaths = deferred<unknown>();
  const previousInvoke = window.grove.invoke;
  const invoke = vi
    .spyOn(window.grove, "invoke")
    .mockImplementation((method, ...args) =>
      method === "changes"
        ? changedPaths.promise
        : previousInvoke(method, ...args),
    );
  await act(async () => result.current.setBaseRevision("another-base"));
  expect(result.current.changes).toEqual([]);
  expect(result.current.current).toBeUndefined();
  expect(result.current.updating).toBe(true);
  expect(
    invoke.mock.calls.filter(([method]) => method === "diff"),
  ).toHaveLength(0);
  await act(async () =>
    changedPaths.resolve([
      { path: "index.ts", oldPath: "original.ts", status: "R" },
    ]),
  );
  expect(invoke.mock.calls.filter(([method]) => method === "diff")).toEqual([
    ["diff", "bravo", "another-base", "bravo-1", "index.ts", "original.ts"],
  ]);
  expect(result.current.updating).toBe(false);
});

it("キャッシュ済みのワークスペースを更新してもレビューコメントの対象版は変わらない", async () => {
  const { result, navigate, preview, revisions } = await openTwoReviews();
  await navigate("alpha");
  revisions.set("alpha", "alpha-updated");
  act(() => {
    result.current.openNote({
      id: "comment",
      sid: "alpha",
      side: "old",
      path: "index.ts",
      oldPath: "index.ts",
      base: "head",
      target: "alpha-1",
      start: 1,
      end: 1,
      code: "original",
      text: "replace",
      delivery: "sent",
      sent: 123,
      retryToken: "",
    });
  });
  await act(async () => {
    await vi.runAllTimersAsync();
  });
  expect(result.current.meta?.rev).toBe("alpha-updated");
  expect(result.current.canvas.rev).toBe("alpha-1");
  expect(result.current.canvas.anchor?.side).toBe("old");
  expect(preview()).toBe("alpha-1");
  await act(async () => result.current.setBaseRevision("other-tip"));
  expect(result.current.canvas.anchor).toBeUndefined();
});

it("元に戻す操作で未編集の状態に戻っても、保存中は画面移動や再読み込みを防ぐ", async () => {
  const { result, navigate } = await openTwoReviews();
  const writing = deferred<void>();
  const previousInvoke = window.grove.invoke;
  const invoke = vi
    .spyOn(window.grove, "invoke")
    .mockImplementation((method, ...args) => {
      if (method === "readEditorText") return Promise.resolve("original");
      if (method === "write") return writing.promise;
      return previousInvoke(method, ...args);
    });
  await act(async () => result.current.openView(true, "index.ts"));
  result.current.canvas.dirty.current = true;
  const pending = result.current.canvas.saveFile("edited");
  expect(invoke).toHaveBeenCalledWith(
    "write",
    "bravo",
    "index.ts",
    "original",
    "edited",
  );
  result.current.canvas.dirty.current = false;
  expect(result.current.editedPath(["index.ts"])).toBe("index.ts");
  expect(result.current.editedPath(["another.ts"])).toBeUndefined();
  expect(result.current.canStageConflict("index.ts")).toBe(false);
  expect(result.current.canStageConflict("another.ts")).toBe(true);
  await expect(result.current.canvas.saveFile("duplicate")).rejects.toThrow(
    errorWithMessage("現在のファイルを保存できません。"),
  );
  const reads = () =>
    invoke.mock.calls.filter(([method]) => method === "readEditorText");
  expect(reads()).toEqual([["readEditorText", "bravo", "index.ts"]]);
  await act(async () => {
    result.current.openView(true, "index.ts");
    result.current.refreshChanges();
  });
  expect(reads()).toEqual([["readEditorText", "bravo", "index.ts"]]);
  await navigate("alpha");
  act(() => result.current.openView(true, "another.ts"));
  expect(result.current.id).toBe("bravo");
  expect(result.current.current).toBe("index.ts");
  const canUnload = () =>
    window.dispatchEvent(new Event("beforeunload", { cancelable: true }));
  expect(canUnload()).toBe(false);
  await act(async () => {
    writing.resolve();
    await pending;
  });
  expect(result.current.canvas.preview?.after).toBe("edited");
  expect(result.current.editedPath(["index.ts"])).toBeUndefined();
  expect(result.current.canStageConflict("index.ts")).toBe(true);
  expect(invoke.mock.calls.filter(([method]) => method === "write")).toEqual([
    ["write", "bravo", "index.ts", "original", "edited"],
  ]);
  expect(canUnload()).toBe(true);
  await navigate("alpha");
  expect(result.current.id).toBe("alpha");
});

it("別のセッションに未確定の依頼文がある間は終了や再読み込みを止める", async () => {
  await openTwoReviews();
  const unsaved = vi
    .spyOn(submission, "hasUnsavedPromptDrafts")
    .mockReturnValue(true);
  const canUnload = () =>
    window.dispatchEvent(new Event("beforeunload", { cancelable: true }));
  try {
    expect(canUnload()).toBe(false);
    unsaved.mockReturnValue(false);
    expect(canUnload()).toBe(true);
  } finally {
    unsaved.mockRestore();
  }
});

it("SHAを指定した比較は、未保存の編集を破棄する許可を得た後だけ選択する", async () => {
  const { result, preview, readDiff } = await openTwoReviews();
  const previousInvoke = window.grove.invoke;
  const invoke = vi
    .spyOn(window.grove, "invoke")
    .mockImplementation(async (method, ...args) =>
      method === "readEditorText" ? "local" : previousInvoke(method, ...args),
    );
  await act(async () => result.current.openView(true, "index.ts"));
  act(() => result.current.showModal("Search everywhere"));
  result.current.canvas.dirty.current = true;
  const confirm = vi
    .spyOn(window, "confirm")
    .mockReturnValueOnce(false)
    .mockReturnValueOnce(true);
  await act(async () => result.current.compare("commit-a"));
  expect(confirm).toHaveBeenCalledOnce();
  expect(result.current.modal).toBe("Search everywhere");
  expect(result.current.current).toBe("index.ts");
  expect(result.current.editing).toBe(true);
  expect(preview()).toBe("local");
  expect(result.current.canvas.dirty.current).toBe(true);
  expect(readDiff).not.toHaveBeenCalled();

  await act(async () => result.current.compare("commit-a"));
  expect(confirm).toHaveBeenCalledTimes(2);
  expect(result.current.modal).toBe("");
  expect(result.current.editing).toBe(false);
  expect(result.current.canvas.dirty.current).toBe(false);
  expect(invoke).toHaveBeenCalledWith(
    "diff",
    "bravo",
    "commit-a",
    "bravo-1",
    "index.ts",
    "index.ts",
  );
  expect(preview()).toBe("bravo-1");
});

it("競合解消で保存済みのファイルを更新したらエディターを読み直し、別ファイルだけなら読み直さない", async () => {
  const { result, preview } = await openTwoReviews();
  const previousInvoke = window.grove.invoke;
  const read = vi
    .fn()
    .mockResolvedValueOnce("before stage")
    .mockResolvedValueOnce("after stage");
  vi.spyOn(window.grove, "invoke").mockImplementation(async (method, ...args) =>
    method === "readEditorText"
      ? read(...args)
      : previousInvoke(method, ...args),
  );
  await act(async () => result.current.openView(true, "index.ts"));
  expect(preview()).toBe("before stage");
  await act(async () => result.current.worktreeFilesChanged(["another.ts"]));
  expect(preview()).toBe("before stage");
  expect(read).toHaveBeenCalledExactlyOnceWith("bravo", "index.ts");
  await act(async () => result.current.worktreeFilesChanged(["index.ts"]));
  expect(preview()).toBe("after stage");
  expect(read.mock.calls).toEqual([
    ["bravo", "index.ts"],
    ["bravo", "index.ts"],
  ]);
});

it("操作できない変更パスは差分取得へ渡さず、操作できる変更の比較を続ける", async () => {
  const { result, preview, changes, readDiff } = await openTwoReviews();
  const previousInvoke = window.grove.invoke;
  vi.spyOn(window.grove, "invoke").mockImplementation(async (method, ...args) =>
    method === "changes"
      ? [
          {
            status: "M",
            path: "escaped",
            oldPath: "escaped",
            unsupportedLabel: "bad-\\xff",
          },
          ...((await previousInvoke(method, ...args)) as ReturnType<
            typeof changes
          >),
        ]
      : previousInvoke(method, ...args),
  );
  await act(async () => result.current.compare("another"));
  expect(result.current.unsupportedChanges).toEqual(["bad-\\xff"]);
  expect(result.current.canvas.hasUnsupportedChanges).toBe(true);
  expect(result.current.changes.map(({ path }) => path)).toEqual(["index.ts"]);
  expect(readDiff).toHaveBeenCalledExactlyOnceWith("bravo-1", "index.ts");
  expect(preview()).toBe("bravo-1");
});

it("ディレクトリの同期に失敗したらディスクの内容と照合してから取り消し後の内容を保存する", async () => {
  const { result, navigate, preview } = await openTwoReviews();
  const previousInvoke = window.grove.invoke;
  const diskAfterRename = deferred<string>();
  const read = vi
    .fn()
    .mockResolvedValueOnce("original")
    .mockReturnValueOnce(diskAfterRename.promise);
  const write = vi
    .fn()
    .mockRejectedValueOnce(new Error("directory sync failed"))
    .mockResolvedValueOnce(undefined);
  vi.spyOn(window.grove, "invoke").mockImplementation(
    async (method, ...args) => {
      if (method === "readEditorText" || method === "read")
        return read(...args);
      if (method === "write") return write(...args);
      return previousInvoke(method, ...args);
    },
  );
  await act(async () => result.current.openView(true, "index.ts"));
  const editorKey = result.current.canvas.key;
  const saving = result.current.canvas.saveFile("edited");
  await navigate("alpha");
  expect(result.current.id).toBe("bravo");
  expect(read).toHaveBeenNthCalledWith(2, "bravo", "index.ts");
  expect(preview()).toBe("original");
  await act(async () => {
    diskAfterRename.resolve("edited");
    await saving;
  });
  expect(result.current.error).toContain("directory sync failed");
  expect(preview()).toBe("edited");
  expect(result.current.canvas.key).toBe(editorKey);
  await act(async () => result.current.canvas.saveFile("original"));
  expect(write).toHaveBeenNthCalledWith(
    2,
    "bravo",
    "index.ts",
    "edited",
    "original",
  );
  expect(preview()).toBe("original");
  await navigate("alpha");
  expect(result.current.id).toBe("alpha");
});

it.each(["original", "another edit", undefined])(
  "ディスクの再読み込み結果が「%s」でも書き込みエラーと変更前の内容を保持する",
  async (diskText) => {
    const { result, navigate } = await openTwoReviews();
    const previousInvoke = window.grove.invoke;
    const read = vi.fn().mockResolvedValueOnce("original");
    if (diskText === undefined)
      read.mockRejectedValueOnce(new Error("read failed"));
    else read.mockResolvedValueOnce(diskText);
    vi.spyOn(window.grove, "invoke").mockImplementation(
      async (method, ...args) => {
        if (method === "readEditorText" || method === "read")
          return read(...args);
        if (method === "write") throw new Error("conflict");
        return previousInvoke(method, ...args);
      },
    );
    await act(async () => result.current.openView(true, "index.ts"));
    await expect(result.current.canvas.saveFile("change")).rejects.toThrow(
      errorWithMessage("conflict"),
    );
    expect(read).toHaveBeenNthCalledWith(2, "bravo", "index.ts");
    expect(result.current.canvas.preview?.after).toBe("original");
    await navigate("alpha");
    expect(result.current.id).toBe("alpha");
  },
);

it("別のファイルを読み込み中に元のファイルに戻っても古いエディタを再表示しない", async () => {
  const { result, preview } = await openTwoReviews();
  const intermediate = deferred<string>();
  const reopened = deferred<string>();
  const previousInvoke = window.grove.invoke;
  const reads = [
    Promise.resolve("original"),
    intermediate.promise,
    reopened.promise,
  ];
  vi.spyOn(window.grove, "invoke").mockImplementation(async (method, ...args) =>
    method === "readEditorText"
      ? reads.shift()
      : previousInvoke(method, ...args),
  );
  await act(async () => result.current.openView(true, "index.ts"));
  expect(preview()).toBe("original");
  await act(async () => result.current.openView(true, "another.ts"));
  await act(async () => result.current.openView(true, "index.ts"));
  expect(preview()).toBeUndefined();
  await act(async () => intermediate.resolve("wrong file"));
  expect(preview()).toBeUndefined();
  await act(async () => reopened.resolve("changed on disk"));
  expect(preview()).toBe("changed on disk");
  expect(result.current.recentFiles).toEqual(["index.ts"]);
});

it("固定した比較と対象版を保ったまま同じ差分の取得を再試行する", async () => {
  const { result, preview } = await openTwoReviews();
  const previousInvoke = window.grove.invoke;
  let diffAttempts = 0;
  const invoke = vi
    .spyOn(window.grove, "invoke")
    .mockImplementation(async (method, ...args) => {
      if (method === "diff" && ++diffAttempts === 1)
        throw new Error("temporary failure");
      return previousInvoke(method, ...args);
    });
  await act(async () => result.current.setBaseRevision("branch-tip"));
  expect(result.current.canvas.warning).toContain("temporary failure");
  await act(async () => result.current.canvas.retryCanvas());
  expect(result.current.canvas.warning).toBe("");
  expect(preview()).toBe("bravo-1");
  const expectedRequest = [
    "diff",
    "bravo",
    "branch-tip",
    "bravo-1",
    "index.ts",
    "index.ts",
  ];
  expect(invoke.mock.calls.filter(([method]) => method === "diff")).toEqual([
    expectedRequest,
    expectedRequest,
  ]);
});

it("差分の取得に失敗した後に更新すると同じツリーと同じパスで再試行する", async () => {
  const { result, revisions, preview } = await openTwoReviews();
  const previousInvoke = window.grove.invoke;
  let failNext = true;
  vi.spyOn(window.grove, "invoke").mockImplementation(
    async (method, ...args) => {
      if (method === "diff" && failNext) {
        failNext = false;
        throw new Error("busy");
      }
      return previousInvoke(method, ...args);
    },
  );
  revisions.set("bravo", "bravo-next");
  await act(async () => result.current.refreshChanges());
  expect(result.current.canvas.warning).toContain("busy");
  await act(async () => result.current.refreshChanges());
  expect(result.current.canvas.warning).toBe("");
  expect(preview()).toBe("bravo-next");
});

it("作業ツリーの取得エラーを空の差分として扱わず、再試行するまでエラーを表示する", async () => {
  const { result, preview } = await openTwoReviews();
  const previousInvoke = window.grove.invoke;
  let failNext = true;
  vi.spyOn(window.grove, "invoke").mockImplementation(
    async (method, ...args) => {
      if (method === "inspect" && failNext) {
        failNext = false;
        throw new Error("cannot inspect checkout");
      }
      return previousInvoke(method, ...args);
    },
  );
  await act(async () => result.current.refreshChanges());
  expect(result.current.canvas.warning).toContain("cannot inspect checkout");
  await act(async () => result.current.canvas.retryCanvas());
  expect(result.current.canvas.warning).toBe("");
  expect(preview()).toBe("bravo-1");
});

it("作業ツリーの一覧を取得できても変更一覧の取得に失敗したら比較を完了させない", async () => {
  const { result, preview } = await openTwoReviews();
  const invoke = window.grove.invoke;
  const compare = vi
    .fn()
    .mockRejectedValueOnce(new Error("Comparison read failed"))
    .mockResolvedValueOnce([
      { path: "index.ts", oldPath: "index.ts", status: "M" },
    ]);
  vi.spyOn(window.grove, "invoke").mockImplementation(async (method, ...args) =>
    method === "changes" ? compare(...args) : invoke(method, ...args),
  );
  await act(async () => result.current.compare("commit-marker"));
  expect(result.current.meta?.files).toEqual(["index.ts"]);
  expect(result.current.comparisonReady).toBe(false);
  expect(result.current.canvas.warning).toContain("Comparison read failed");
  expect(result.current.current).toBeUndefined();
  await act(async () => result.current.canvas.retryCanvas());
  expect(result.current.comparisonReady).toBe(true);
  expect(result.current.canvas.warning).toBe("");
  expect(preview()).toBe("bravo-1");
  expect(compare.mock.calls).toEqual([
    ["bravo", "commit-marker", "bravo-1", true],
    ["bravo", "commit-marker", "bravo-1", true],
  ]);
});

it("記録されていたセッションがなくなっていたら既存のセッションを開き、履歴だけの失敗を知らせる", async () => {
  localStorage.setItem("current", JSON.stringify("removed-session"));
  const invoked = vi.fn(async (method: string, session: unknown) => {
    switch (method) {
      case "list":
        return [{ id: "existing-session", base: "head", state: "completed" }];
      case "detail":
        if (session === "existing-session")
          throw new Error("History database is busy");
        return { events: [], points: [], asks: [], notes: [] };
      case "inspect":
        return {
          rev: "commit-tip",
          files: ["existing.txt"],
          branches: ["main"],
          trees: [],
        };
      case "changes":
        return [];
      default:
        throw Error(method);
    }
  });
  vi.stubGlobal("grove", { on: () => () => {}, invoke: invoked });
  const { result } = renderHook(useWorkspace);
  await waitFor(() => expect(result.current.comparisonReady).toBe(true));
  expect(result.current.selectedSession?.id).toBe("existing-session");
  expect(result.current.meta?.files).toEqual(["existing.txt"]);
  expect(result.current.error).toContain("History database is busy");
  expect(result.current.canvas.warning).toBe("");
  expect(invoked.mock.calls.filter(([method]) => method === "inspect")).toEqual(
    [["inspect", "existing-session"]],
  );
});

it("別のセッションで編集中の内容が未保存なら移動前の再試行の結果を無視する", async () => {
  const { result, navigate, preview } = await openTwoReviews();
  const abandoned = deferred<string>();
  const previousInvoke = window.grove.invoke;
  let bravoReads = 0;
  const invoke = vi
    .spyOn(window.grove, "invoke")
    .mockImplementation(async (method, ...args) => {
      if (method === "readEditorText") {
        if (args[0] === "alpha") return "alpha baseline";
        if (++bravoReads === 1) throw new Error("temporary read error");
        return abandoned.promise;
      }
      return previousInvoke(method, ...args);
    });
  await act(async () => result.current.openView(true, "index.ts"));
  expect(result.current.canvas.warning).toContain("temporary read error");
  await act(async () => result.current.openView(true, "index.ts"));
  expect(bravoReads).toBe(2);
  await navigate("alpha");
  await act(async () => result.current.openView(true, "index.ts"));
  result.current.canvas.dirty.current = true;
  await act(async () => abandoned.resolve("abandoned response"));
  await act(async () => result.current.refreshChanges());
  expect(preview()).toBe("alpha baseline");
  expect(result.current.canvas.warning).toBe("");
  expect(result.current.canvas.dirty.current).toBe(true);
  expect(
    invoke.mock.calls.filter(
      ([method, session]) => method === "readEditorText" && session === "alpha",
    ),
  ).toHaveLength(1);
});

it("未保存の編集で画面移動ができなくても作成が完了したフォームは閉じる", async () => {
  const { result } = await openTwoReviews();
  act(() => result.current.showModal("New session"));
  result.current.canvas.dirty.current = true;
  const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
  act(() => result.current.activateSession("created"));
  expect(confirm).toHaveBeenCalledOnce();
  expect(result.current.modal).toBe("");
  expect(result.current.id).toBe("bravo");
  expect(result.current.canvas.dirty.current).toBe(true);
});

it("検索結果を対象のフォルダー内に表示し、移動を取り消したら未保存のファイルにとどまる", async () => {
  const { result } = await openTwoReviews();
  const originalInvoke = window.grove.invoke;
  vi.spyOn(window.grove, "invoke").mockImplementation(async (method, ...args) =>
    method === "readEditorText" ? "text" : originalInvoke(method, ...args),
  );
  await act(async () => result.current.openView(true, "src/core/entry.ts"));
  expect(result.current.dir).toBe("src/core/");
  act(() => result.current.setDirectory("other/"));
  await act(async () => result.current.openView(true, "src/core/entry.ts"));
  expect(result.current.dir).toBe("src/core/");
  result.current.canvas.dirty.current = true;
  vi.spyOn(window, "confirm").mockReturnValue(false);
  await act(async () => result.current.openView(true, "tests/new.ts"));
  expect(result.current.dir).toBe("src/core/");
  expect(result.current.current).toBe("src/core/entry.ts");
  expect(result.current.canvas.dirty.current).toBe(true);
});

it("更新や再選択で外部の編集を読み直し、内容が変わらなければ同じモデルを使う", async () => {
  const { result, preview } = await openTwoReviews();
  const previousInvoke = window.grove.invoke;
  let diskText = "original";
  vi.spyOn(window.grove, "invoke").mockImplementation(async (method, ...args) =>
    method === "readEditorText"
      ? diskText
      : method === "write"
        ? undefined
        : previousInvoke(method, ...args),
  );
  const reselect = () =>
    act(async () => result.current.openView(true, "index.ts"));
  await reselect();
  const originalKey = result.current.canvas.key;
  await reselect();
  expect(result.current.canvas.key).toBe(originalKey);
  diskText = "from terminal";
  await act(async () => result.current.refreshChanges());
  expect(preview()).toBe(diskText);
  expect(result.current.canvas.key).not.toBe(originalKey);
  diskText = "from Codex";
  await reselect();
  expect(preview()).toBe(diskText);
  await act(async () => result.current.canvas.saveFile("edited"));
  expect(window.grove.invoke).toHaveBeenCalledWith(
    "write",
    "bravo",
    "index.ts",
    diskText,
    "edited",
  );
});

it("入力、保存、新たな読み込み要求があれば古い再読み込み結果を破棄する", async () => {
  const { result, preview } = await openTwoReviews();
  const previousInvoke = window.grove.invoke;
  const duringEdit = deferred<string>();
  const beforeSave = deferred<string>();
  const superseded = deferred<string>();
  const reads = [
    Promise.resolve("original"),
    duringEdit.promise,
    beforeSave.promise,
    superseded.promise,
    Promise.resolve("latest"),
  ];
  vi.spyOn(window.grove, "invoke").mockImplementation(
    async (method, ...args) => {
      if (method === "readEditorText") return reads.shift();
      if (method === "write") return;
      return previousInvoke(method, ...args);
    },
  );
  await act(async () => result.current.openView(true, "index.ts"));
  const refresh = () => act(async () => result.current.refreshChanges());
  await refresh();
  result.current.canvas.dirty.current = true;
  await act(async () => duringEdit.resolve("stale"));
  expect(preview()).toBe("original");
  result.current.canvas.dirty.current = false;
  await refresh();
  await act(async () => result.current.canvas.saveFile("edited"));
  await act(async () => beforeSave.resolve("stale"));
  expect(preview()).toBe("edited");
  await refresh();
  await refresh();
  await act(async () => superseded.resolve("stale"));
  expect(preview()).toBe("latest");
});

it("手動での再読み込みに失敗してもエディタを保ち、後から再試行できる", async () => {
  const { result, preview } = await openTwoReviews();
  const previousInvoke = window.grove.invoke;
  const read = vi
    .fn()
    .mockResolvedValueOnce("original")
    .mockRejectedValueOnce(new Error("file unavailable"))
    .mockResolvedValueOnce("recovered");
  vi.spyOn(window.grove, "invoke").mockImplementation(async (method, ...args) =>
    method === "readEditorText" ? read() : previousInvoke(method, ...args),
  );
  await act(async () => result.current.openView(true, "index.ts"));
  const firstKey = result.current.canvas.key;
  await act(async () => result.current.refreshChanges());
  expect(result.current.error).toContain("file unavailable");
  expect(result.current.canvas.key).toBe(firstKey);
  expect(preview()).toBe("original");
  await act(async () => result.current.refreshChanges());
  expect(preview()).toBe("recovered");
});

it("ファイルを開いている途中で更新したら最新の読み込み結果だけを反映する", async () => {
  const { result, preview } = await openTwoReviews();
  const previousInvoke = window.grove.invoke;
  const initial = deferred<string>();
  const intermediate = deferred<string>();
  const latest = deferred<string>();
  const readFile = vi
    .fn()
    .mockReturnValueOnce(
      initial.promise.then(() => {
        throw new Error("obsolete error");
      }),
    )
    .mockReturnValueOnce(intermediate.promise)
    .mockReturnValueOnce(latest.promise);
  vi.spyOn(window.grove, "invoke").mockImplementation(async (method, ...args) =>
    method === "readEditorText" ? readFile() : previousInvoke(method, ...args),
  );
  await act(async () => result.current.openView(true, "index.ts"));
  await act(async () => result.current.refreshChanges());
  await act(async () => result.current.openView(true, "index.ts"));
  expect(readFile).toHaveBeenCalledTimes(3);
  await act(async () => intermediate.resolve("outdated"));
  expect(preview()).toBeUndefined();
  await act(async () => latest.resolve("current"));
  expect(preview()).toBe("current");
  await act(async () => initial.resolve("obsolete"));
  expect(preview()).toBe("current");
  expect(result.current.canvas.warning).toBe("");
});

it("検索中の連続通知をまとめ、パレットを閉じなくても最新のセッション状態を反映する", async () => {
  localStorage.setItem("current", JSON.stringify("east"));
  let notify!: Parameters<Window["grove"]["on"]>[0];
  let refreshes = 0;
  let state = "running";
  window.grove = {
    on: (listener) => {
      notify = listener;
      return () => {};
    },
    invoke: async (method) => {
      if (method === "list") {
        refreshes++;
        return [{ id: "east", state }];
      }
      if (method === "detail")
        return { events: [], points: [], notes: [], asks: [] };
      if (method === "inspect")
        return { rev: "base", files: [], trees: [], branches: [] };
      return [];
    },
  };
  const { result } = renderHook(useWorkspace);
  await waitFor(() =>
    expect(result.current.selectedSession?.state).toBe("running"),
  );
  state = "waiting";
  refreshes = 0;
  vi.useFakeTimers();
  act(() => result.current.showModal("Search everywhere"));
  act(() => notify("east", "進捗ログ\n"));
  await act(() => vi.advanceTimersByTimeAsync(600));
  expect(refreshes).toBe(0);
  expect(result.current.selectedSession?.state).toBe("running");
  for (let burst = 0; burst < 4; burst++) {
    notify("east");
    await act(() => vi.advanceTimersByTimeAsync(100));
    expect(refreshes).toBe(0);
  }
  notify("east");
  await act(() => vi.advanceTimersByTimeAsync(100));
  expect(refreshes).toBe(1);
  expect(result.current.selectedSession?.state).toBe("waiting");
  act(() => result.current.showModal(""));
  notify("east");
  await act(() => vi.advanceTimersByTimeAsync(100));
  expect(refreshes).toBe(2);
});

async function openTwoFiles(before = "original") {
  const workspace = await openTwoReviews();
  workspace.changes.mockReturnValue(
    ["a.ts", "b.ts"].map((path) => ({ path, oldPath: path, status: "M" })),
  );
  workspace.readDiff.mockImplementation((revision, path) => ({
    before,
    after: `${revision}/${path}`,
  }));
  await act(async () => workspace.result.current.setBaseRevision("another"));
  const open = (path: string) =>
    act(async () => workspace.result.current.openView(false, path));
  return { ...workspace, open };
}

it("同じ比較で二つの変更を往復しても本文を再取得せず、版が変われば読み直す", async () => {
  const { result, revisions, preview, readDiff, open } = await openTwoFiles();
  expect(preview()).toBe("bravo-1/a.ts");
  await open("b.ts");
  expect(preview()).toBe("bravo-1/b.ts");
  await open("a.ts");
  expect(preview()).toBe("bravo-1/a.ts");
  expect(readDiff).toHaveBeenCalledTimes(2);
  revisions.set("bravo", "bravo-2");
  await act(async () => result.current.refreshChanges());
  expect(preview()).toBe("bravo-2/a.ts");
  expect(readDiff).toHaveBeenCalledTimes(3);
});

it("変更前後の本文がUTF-16で合計8MiBを超える比較は別のファイルから戻るときに読み直す", async () => {
  const { readDiff, preview, open } = await openTwoFiles(
    "a".repeat(4 * 1024 * 1024),
  );
  expect(preview()).toBe("bravo-1/a.ts");
  await open("b.ts");
  expect(preview()).toBe("bravo-1/b.ts");
  readDiff.mockReturnValueOnce({
    before: "元の内容",
    after: "作業ツリーにある新しい本文",
  });
  await open("a.ts");
  expect(readDiff.mock.calls).toEqual([
    ["bravo-1", "a.ts"],
    ["bravo-1", "b.ts"],
    ["bravo-1", "a.ts"],
  ]);
  expect(preview()).toBe("作業ツリーにある新しい本文");
});

it("読み込みに成功したファイルをセッション別に記録し、再起動後も開いた順に表示する", async () => {
  const { result, navigate, unmount } = await openTwoReviews();
  const previousInvoke = window.grove.invoke;
  vi.spyOn(window.grove, "invoke").mockImplementation(async (method, ...args) =>
    method === "readEditorText"
      ? args.join("/")
      : previousInvoke(method, ...args),
  );
  await navigate("alpha");
  await act(async () => result.current.openView(true, "index.ts"));
  await act(async () => result.current.openView(true, "nested/index.ts"));
  expect(result.current.recentFiles).toEqual(["nested/index.ts", "index.ts"]);
  await act(async () => result.current.openView(true, "index.ts"));
  expect(result.current.recentFiles).toEqual(["index.ts", "nested/index.ts"]);
  await navigate("bravo");
  expect(result.current.recentFiles).toEqual([]);
  await act(async () => result.current.openView(true, "index.ts"));
  expect(result.current.canvas.preview?.after).toBe("bravo/index.ts");
  expect(result.current.recentFiles).toEqual(["index.ts"]);
  await navigate("alpha");
  expect(result.current.canvas.preview?.after).toBe("alpha/index.ts");
  expect(result.current.recentFiles).toEqual(["index.ts", "nested/index.ts"]);
  const lastUsedSession = () =>
    JSON.parse(localStorage.getItem("grove.recentFiles") ?? "[]")[0]?.sessionId;
  expect(lastUsedSession()).toBe("bravo");
  await act(async () => result.current.openView(true, "index.ts"));
  expect(lastUsedSession()).toBe("alpha");
  unmount();
  vi.useRealTimers();

  const reopened = renderHook(useWorkspace);
  expect(reopened.result.current.recentFiles).toEqual([
    "index.ts",
    "nested/index.ts",
  ]);
  await waitFor(() =>
    expect(reopened.result.current.canvas.preview?.after).toBe(
      "alpha/index.ts",
    ),
  );
});

it("前に開いた画像を選び直しても、今回の画像の読み込み成功まで履歴を更新しない", async () => {
  const { result, navigate } = await openTwoReviews();
  const previousInvoke = window.grove.invoke;
  let image = "data:image/png;base64,valid";
  vi.spyOn(window.grove, "invoke").mockImplementation(
    async (method, ...args) => {
      if (method === "image") return image;
      if (method === "readEditorText") return "text";
      return previousInvoke(method, ...args);
    },
  );
  const latest = () =>
    JSON.parse(localStorage.getItem("grove.recentFiles") ?? "[]")[0]?.sessionId;

  await navigate("alpha");
  await act(async () => result.current.openView(true, "image.png"));
  act(() => result.current.canvas.imageOpened());
  expect(result.current.canvas.previewReady).toBe(true);
  expect(latest()).toBe("alpha");
  await navigate("bravo");
  await act(async () => result.current.openView(true, "index.ts"));
  expect(latest()).toBe("bravo");

  image = "data:image/png;base64,corrupt";
  await navigate("alpha");
  expect(result.current.canvas.preview?.after).toBe(image);
  expect(result.current.canvas.previewReady).toBe(false);
  await act(async () => result.current.openView(true, "image.png"));
  expect(latest()).toBe("bravo");
  act(() => result.current.canvas.setWarning("破損した画像"));
  expect(latest()).toBe("bravo");

  image = "data:image/png;base64,repaired";
  await act(async () => result.current.openView(true, "image.png"));
  expect(latest()).toBe("bravo");
  act(() => result.current.canvas.imageOpened());
  expect(result.current.canvas.previewReady).toBe(true);
  expect(latest()).toBe("alpha");
});

it("データベースを解析できて初めて履歴に載せ、読み込み失敗は履歴に載せない", async () => {
  const { result } = await openTwoReviews();
  const snapshot = new Uint8Array([0, 1, 2]).buffer;
  const read = vi
    .fn()
    .mockResolvedValueOnce({ kind: "invalid" })
    .mockResolvedValueOnce({ kind: "sqlite", bytes: snapshot });
  const invoke = window.grove.invoke;
  vi.spyOn(window.grove, "invoke").mockImplementation(async (method, ...args) =>
    method === "sqliteSnapshot" ? read(...args) : invoke(method, ...args),
  );
  await act(async () => result.current.openView(true, "corrupt.sqlite"));
  expect(result.current.canvas.warning).toMatch(/認識できませんでした/);
  expect(result.current.canvas.previewReady).toBe(false);
  expect(result.current.recentFiles).toEqual([]);

  await act(async () => result.current.openView(true, "good.sqlite"));
  expect(result.current.canvas.preview?.sqlite).toBe(snapshot);
  expect(result.current.canvas.previewReady).toBe(false);
  expect(result.current.recentFiles).toEqual([]);
  act(() => result.current.canvas.sqliteOpened());
  expect(result.current.canvas.previewReady).toBe(true);
  expect(result.current.recentFiles).toEqual(["good.sqlite"]);
  act(() => result.current.canvas.sqliteOpened());
  expect(result.current.recentFiles).toEqual(["good.sqlite"]);
  expect(read.mock.calls).toEqual([
    ["bravo", "corrupt.sqlite"],
    ["bravo", "good.sqlite"],
  ]);
});

it("テキストとして登録した行ブックマークはファイルがSQLiteに置き換わったら開けないと伝える", async () => {
  const { result } = await openTwoReviews();
  const formerText = "以前のメモ";
  const version = createHash("sha256").update(formerText).digest("hex");
  const bookmark = {
    id: "previous-file",
    path: "notes.db",
    anchor: { line: 1, documentVersion: version, lineVersion: version },
  };
  vi.spyOn(bookmarkStorage, "storedBookmarks").mockImplementation(
    async (_key, validate) => [bookmark].filter(validate),
  );
  const invoke = window.grove.invoke;
  const bytes = new Uint8Array([0, 1]).buffer;
  const read = vi.fn();
  vi.spyOn(window.grove, "invoke").mockImplementation(
    async (method, ...args) => {
      if (method === "sqliteSnapshot") return { kind: "sqlite", bytes };
      if (method === "readWorktreeLocation") return read(...args);
      return invoke(method, ...args);
    },
  );
  await act(async () => result.current.openView(true, "notes.db"));
  expect(result.current.lineBookmarks.entries).toEqual([bookmark]);
  expect(result.current.canvas.preview?.sqlite).toBe(bytes);
  act(() => result.current.lineBookmarks.open(bookmark));
  expect(result.current.error).toBe(
    "このファイルで行ブックマークを開けません。テキストファイルを確認してください。",
  );
  expect(result.current.canvas.lineBookmarks?.jump).toBeUndefined();
  expect(result.current.recentLocations).toEqual([]);
  expect(read).not.toHaveBeenCalled();
});

it("指定した文字コードで閲覧中は保存を拒否し、行ブックマークの復帰方法を伝える", async () => {
  const { result } = await openTwoReviews();
  const version = createHash("sha256").update("original").digest("hex");
  const bookmark = {
    id: "previous-file",
    path: "legacy.txt",
    anchor: { line: 1, documentVersion: version, lineVersion: version },
  };
  vi.spyOn(bookmarkStorage, "storedBookmarks").mockImplementation(
    async (_key, validate) => [bookmark].filter(validate),
  );
  const original = window.grove.invoke;
  const invoke = vi
    .spyOn(window.grove, "invoke")
    .mockImplementation(async (method, ...args) => {
      if (method === "readEditorText") return "original";
      if (method === "readWithEncoding") return "別の文字コードの本文";
      return original(method, ...args);
    });
  await act(async () => result.current.openView(true, "legacy.txt"));
  await act(async () => result.current.canvas.openWithEncoding?.("shift_jis"));
  expect(result.current.canvas.preview?.encoding).toBe("shift_jis");
  await expect(result.current.canvas.saveFile("更新")).rejects.toThrow(
    "現在のファイルを保存できません",
  );
  act(() => result.current.lineBookmarks.open(bookmark));
  expect(result.current.error).toBe(
    "行ブックマークを開くには、ファイルを UTF-8 で開いてください。",
  );
  expect(invoke.mock.calls.some(([method]) => method === "write")).toBe(false);
  await act(async () => result.current.canvas.retryCanvas());
  expect(result.current.canvas.preview?.after).toBe("original");
  expect(result.current.canvas.lineBookmarks?.jump).toBeUndefined();
});

it.each([
  {
    label: "保存済みの本文と一致する",
    verification: { content: "見出し\nブックマーク" },
    retained: true,
  },
  { label: "外部編集で版が変わった", verification: undefined, retained: false },
])(
  "行ブックマークへの移動は同じ位置を保存済みの本文で確認できた場合だけ履歴に残す ($label)",
  async ({ verification, retained }) => {
    const { result } = await openTwoReviews();
    const text = "見出し\nブックマーク";
    const digest = (contents: string) =>
      createHash("sha256").update(contents).digest("hex");
    const bookmark = {
      id: "line-bookmark",
      path: "index.ts",
      anchor: {
        line: 2,
        documentVersion: digest(text),
        lineVersion: digest("ブックマーク"),
      },
    };
    vi.stubGlobal("crypto", webcrypto);
    vi.spyOn(bookmarkStorage, "storedBookmarks").mockImplementation(
      async (_key, validate) => [bookmark].filter(validate),
    );
    const invoke = window.grove.invoke;
    const verified = deferred<void>();
    const readLocation = vi
      .fn<(...args: unknown[]) => Promise<unknown>>()
      .mockImplementation(async () => {
        verified.resolve();
        return verification;
      });
    vi.spyOn(window.grove, "invoke").mockImplementation(
      async (method, ...args) => {
        if (method === "readEditorText") return text;
        if (method === "readWorktreeLocation") return readLocation(...args);
        return invoke(method, ...args);
      },
    );
    await act(async () => result.current.openView(true, "index.ts"));
    expect(result.current.lineBookmarks.entries).toEqual([bookmark]);
    act(() =>
      result.current.lineBookmarks.open({ ...bookmark, id: "removed" }),
    );
    expect(result.current.canvas.lineBookmarks?.jump).toBeUndefined();
    act(() => result.current.lineBookmarks.open(bookmark));
    const jump = result.current.canvas.lineBookmarks?.jump;
    expect(jump).toEqual({ session: "bravo", bookmark });
    result.current.canvas.dirty.current = true;
    await act(async () =>
      result.current.canvas.lineBookmarks!.recordJump(jump!, 2),
    );
    expect(readLocation).not.toHaveBeenCalled();
    expect(result.current.recentLocations).toEqual([]);
    result.current.canvas.dirty.current = false;
    await act(async () => {
      result.current.canvas.lineBookmarks!.recordJump(jump!, 2);
      result.current.canvas.lineBookmarks!.finishJump(jump!);
      await verified.promise;
    });
    const saved = {
      path: "index.ts",
      line: 2,
      column: 1,
      version: digest(text),
    };
    expect(readLocation).toHaveBeenCalledExactlyOnceWith({
      ...saved,
      session: "bravo",
    });
    expect(result.current.recentLocations).toEqual(
      retained ? [{ ...saved, kind: "viewed" }] : [],
    );
    expect(result.current.canvas.lineBookmarks?.jump).toBeUndefined();
  },
);

it("作業ツリーの比較版が読み込まれても選択済みのファイル行を開く", async () => {
  const { result, revisions } = await openTwoReviews();
  const inspection = deferred<unknown>();
  const readLocation = deferred<{ content: string }>();
  const invoke = window.grove.invoke;
  vi.spyOn(window.grove, "invoke").mockImplementation((method, ...args) => {
    if (method === "inspect") return inspection.promise;
    if (method === "readWorktreeLocation") return readLocation.promise;
    return invoke(method, ...args);
  });
  act(() => {
    result.current.refreshChanges();
    result.current.showModal("Find in worktree");
  });
  const opening = result.current.openWorktreeLocation({
    session: "bravo",
    path: "src/result.ts",
    line: 3,
    column: 2,
  });
  revisions.set("bravo", "bravo-new");
  await act(async () =>
    inspection.resolve({
      rev: "bravo-new",
      files: ["src/result.ts"],
      branches: ["main"],
      trees: ["tree"],
    }),
  );
  expect(result.current.canvas.rev).toBe("bravo-new");
  await act(async () => readLocation.resolve({ content: "a\nb\nc\n" }));
  expect(await opening).toBe(true);
  expect(result.current.canvas.preview?.after).toBe("a\nb\nc\n");
  expect(result.current.recentFiles).toEqual(["src/result.ts"]);
  expect(result.current.canvas.fileLocation).toMatchObject({
    line: 3,
    column: 2,
  });
});

it("本文検索から外部で追加されたファイルを開くと一覧を更新して履歴から再訪できる", async () => {
  const { result } = await openTwoReviews();
  const invoke = window.grove.invoke;
  vi.spyOn(window.grove, "invoke").mockImplementation(
    async (method, ...args) => {
      if (method === "readWorktreeLocation") return { content: "external" };
      if (method === "inspect")
        return { ...result.current.meta, files: ["external.ts"] };
      return invoke(method, ...args);
    },
  );
  act(() => result.current.showModal("Find in worktree"));
  await act(async () => {
    expect(
      await result.current.openWorktreeLocation({
        session: "bravo",
        path: "external.ts",
        line: 1,
        column: 1,
      }),
    ).toBe(true);
  });
  expect(result.current.recentFiles).toEqual(["external.ts"]);
  expect(result.current.meta?.files).toContain("external.ts");
  expect(result.current.canvas.preview?.after).toBe("external");
});

it("結果を閉じると、読み取り中だった別ファイルの候補へ移動しない", async () => {
  const { result } = await openTwoReviews();
  const readLocation = deferred<{ content: string }>();
  const invoke = window.grove.invoke;
  vi.spyOn(window.grove, "invoke").mockImplementation((method, ...args) => {
    if (method === "readWorktreeLocation") return readLocation.promise;
    return invoke(method, ...args);
  });
  const controller = new AbortController();
  const opening = result.current.openWorktreeLocation(
    { session: "bravo", path: "src/result.ts", line: 1 },
    undefined,
    controller.signal,
  );
  controller.abort();
  await act(async () => readLocation.resolve({ content: "destination" }));
  expect(await opening).toBe(false);
  expect(result.current.recentFiles).not.toContain("src/result.ts");
  expect(result.current.canvas.fileLocation).toBeUndefined();
});

it.each([
  {
    condition: "設定の変更",
    response: { symbolConfigChanged: true },
    message: "TypeScript の設定が変わりました。再検索してください。",
  },
  {
    condition: "対象フォルダーの変更",
    response: { symbolScopeChanged: true },
    message: "TypeScript の検索対象が変わりました。再検索してください。",
  },
  {
    condition: "ファイルの読込失敗",
    response: new Error("File is unreadable"),
    message:
      "ファイルを読み込めませんでした。作業ツリーを確認して再検索してください。",
  },
])(
  "検索結果を照合できない場合は移動せず理由を伝える ($condition)",
  async ({ response, message }) => {
    const { result, preview } = await openTwoReviews();
    const invoke = window.grove.invoke;
    const read = vi.fn(async () => {
      if (response instanceof Error) throw response;
      return response;
    });
    vi.spyOn(window.grove, "invoke").mockImplementation(
      async (method, ...args) => {
        if (method === "readWorktreeLocation") return read();
        if (method === "readEditorText") return "現在開いている本文";
        return invoke(method, ...args);
      },
    );
    await act(async () => result.current.openView(true, "index.ts"));
    act(() => result.current.showModal("Find in worktree"));
    const location = { session: "bravo", path: "src/result.ts", line: 2 };
    const report = vi.fn();
    await act(async () => {
      expect(
        await result.current.openWorktreeLocation(
          { ...location, session: "alpha" },
          undefined,
          undefined,
          report,
        ),
      ).toBe(false);
      expect(
        await result.current.openWorktreeLocation(
          location,
          undefined,
          AbortSignal.abort(),
          report,
        ),
      ).toBe(false);
    });
    expect(read).not.toHaveBeenCalled();
    expect(report).not.toHaveBeenCalled();
    await act(async () => {
      expect(
        await result.current.openWorktreeLocation(
          location,
          undefined,
          undefined,
          report,
        ),
      ).toBe(false);
    });
    expect(read).toHaveBeenCalledOnce();
    expect(report).toHaveBeenCalledExactlyOnceWith(message);
    expect(result.current.modal).toBe("Find in worktree");
    expect(result.current.current).toBe("index.ts");
    expect(preview()).toBe("現在開いている本文");
    expect(result.current.recentFiles).toEqual(["index.ts"]);
  },
);

it.each([
  { label: "ワークスペース", inline: false },
  { label: "結果一覧", inline: true },
])(
  "別ファイルの照合中に編集が始まると、$label で保存を案内して元のファイルに留まる",
  async ({ inline }) => {
    const { result } = await openTwoReviews();
    const readLocation = deferred<{ content: string }>();
    const invoke = window.grove.invoke;
    vi.spyOn(window.grove, "invoke").mockImplementation(
      async (method, ...args) => {
        if (method === "readEditorText") return "source";
        if (method === "readWorktreeLocation") return readLocation.promise;
        return invoke(method, ...args);
      },
    );
    const confirmChange = vi.spyOn(window, "confirm").mockReturnValue(true);
    await act(async () => result.current.openView(true, "index.ts"));
    const reportInline = vi.fn<(message: string) => void>();
    const opening = result.current.openWorktreeLocation(
      { session: "bravo", path: "src/result.ts", line: 1 },
      undefined,
      undefined,
      inline ? reportInline : undefined,
    );
    result.current.canvas.dirty.current = true;
    await act(async () => readLocation.resolve({ content: "destination" }));
    expect(await opening).toBe(false);
    expect(confirmChange).not.toHaveBeenCalled();
    expect(result.current.current).toBe("index.ts");
    expect(result.current.canvas.dirty.current).toBe(true);
    const message =
      "編集中のファイルを保存してから、もう一度検索してください。";
    expect(reportInline.mock.calls).toEqual(inline ? [[message]] : []);
    expect(result.current.error).toBe(inline ? "" : message);
  },
);

it("同じ作業ツリーファイルの別々の行へ移動すると、両方の位置が新しい順に残る", async () => {
  const { result } = await openTwoReviews();
  const invoke = window.grove.invoke;
  vi.spyOn(window.grove, "invoke").mockImplementation(async (method, ...args) =>
    method === "readWorktreeLocation"
      ? { content: "first\nsecond\n" }
      : invoke(method, ...args),
  );
  const location = {
    session: "bravo",
    path: "index.ts",
    column: 2,
    version: "a".repeat(64),
  };
  for (const line of [1, 2]) {
    act(() => result.current.showModal("Find in worktree"));
    await act(async () => {
      expect(
        await result.current.openWorktreeLocation({ ...location, line }),
      ).toBe(true);
    });
  }

  expect(result.current.recentLocations).toEqual([
    {
      path: "index.ts",
      line: 2,
      column: 2,
      version: location.version,
      kind: "viewed",
    },
    {
      path: "index.ts",
      line: 1,
      column: 2,
      version: location.version,
      kind: "viewed",
    },
  ]);
});

it("最近の位置は記録時の版を指定し、本文が変わればエディターを切り替えない", async () => {
  const { result } = await openTwoReviews();
  const invoke = window.grove.invoke;
  const read = vi
    .fn()
    .mockResolvedValueOnce({ content: "abc\ndef\n" })
    .mockResolvedValueOnce(undefined);
  vi.spyOn(window.grove, "invoke").mockImplementation(async (method, ...args) =>
    method === "readWorktreeLocation" ? read(...args) : invoke(method, ...args),
  );
  const saved = {
    path: "index.ts",
    line: 2,
    column: 2,
    version: "a".repeat(64),
    kind: "viewed" as const,
  };
  const { kind: _, ...location } = saved;
  const report = vi.fn();
  act(() => result.current.reportError("永続化を確認できませんでした。"));
  await act(async () => {
    expect(await result.current.openRecentLocation(saved, report)).toBe(true);
  });
  expect(read).toHaveBeenLastCalledWith({ session: "bravo", ...location });
  expect(result.current.canvas.fileLocation).toMatchObject({
    line: 2,
    column: 2,
  });

  act(() => result.current.showModal("Recent locations"));
  await act(async () => {
    expect(await result.current.openRecentLocation(saved, report)).toBe(false);
  });
  expect(result.current.modal).toBe("Recent locations");
  expect(report).toHaveBeenLastCalledWith(
    expect.stringContaining("変更を再読み込み"),
  );
  expect(result.current.error).toBe("永続化を確認できませんでした。");
  expect(result.current.canvas.preview?.after).toBe("abc\ndef\n");
});

it("保存が失敗した位置は記録せず、成功した変更箇所を保存した本文の版で記録する", async () => {
  const { result } = await openTwoReviews();
  vi.stubGlobal("crypto", webcrypto);
  const invoke = window.grove.invoke;
  const write = vi
    .fn()
    .mockRejectedValueOnce(new Error("ENOSPC"))
    .mockResolvedValueOnce(undefined);
  vi.spyOn(window.grove, "invoke").mockImplementation(
    async (method, ...args) => {
      if (method === "readEditorText" || method === "read") return "original";
      if (method === "write") return write(...args);
      return invoke(method, ...args);
    },
  );
  await act(async () => result.current.openView(true, "index.ts"));

  await act(async () => {
    await expect(
      result.current.canvas.saveFile("failed", { line: 1, column: 1 }),
    ).rejects.toThrow(errorWithMessage("保存先の空き容量が不足しています。"));
  });
  expect(result.current.recentLocations).toEqual([]);

  await act(async () =>
    result.current.canvas.saveFile("original\n編集した行", {
      line: 2,
      column: 1,
    }),
  );
  vi.useRealTimers();
  await waitFor(() =>
    expect(result.current.recentLocations).toEqual([
      {
        path: "index.ts",
        line: 2,
        column: 1,
        kind: "edited",
        version: createHash("sha256")
          .update("original\n編集した行")
          .digest("hex"),
      },
    ]),
  );
});

it("離れたセッションの本文照合が遅れても、新しいセッションのファイル履歴を先頭に保つ", async () => {
  const { result, navigate } = await openTwoReviews();
  const digest = deferred<ArrayBuffer>();
  vi.stubGlobal("crypto", { subtle: { digest: () => digest.promise } });
  const invoke = window.grove.invoke;
  vi.spyOn(window.grove, "invoke").mockImplementation(async (method, ...args) =>
    method === "readEditorText" ? args.join("/") : invoke(method, ...args),
  );
  await navigate("alpha");
  await act(async () => result.current.openView(true, "index.ts"));
  result.current.canvas.readEditorPosition.current = () => ({
    line: 1,
    column: 3,
  });
  await navigate("bravo");
  result.current.canvas.readEditorPosition.current = null;
  await act(async () => result.current.openView(true, "index.ts"));
  const sessionOrder = () =>
    JSON.parse(localStorage.getItem("grove.recentFiles") ?? "[]").map(
      (entry: { sessionId: string }) => entry.sessionId,
    );
  expect(sessionOrder()).toEqual(["bravo", "alpha"]);

  await act(async () => digest.resolve(new ArrayBuffer(32)));
  expect(sessionOrder()).toEqual(["bravo", "alpha"]);
  await navigate("alpha");
  expect(result.current.recentLocations).toMatchObject([
    { path: "index.ts", line: 1, column: 3, kind: "viewed" },
  ]);
});

async function openMarkdownSource() {
  vi.stubGlobal("crypto", webcrypto);
  const workspace = await openTwoReviews();
  const invoke = window.grove.invoke;
  const readLocation = vi.fn();
  const write = vi.fn();
  const source = "[準備](guide.md#準備)";
  vi.spyOn(window.grove, "invoke").mockImplementation(
    async (method, ...args) => {
      if (method === "readEditorText") return source;
      if (method === "readWorktreeLocation") return readLocation(...args);
      if (method === "write") return write(...args);
      return invoke(method, ...args);
    },
  );
  await act(async () =>
    workspace.result.current.openView(true, "docs/index.md"),
  );
  return { ...workspace, readLocation, source, write };
}

it("プレビューのファイルリンクから別の Markdown 原稿の先頭を開く", async () => {
  const { result, preview, readLocation } = await openMarkdownSource();
  readLocation.mockResolvedValue({ content: "# リンク先\n" });
  const report = vi.fn();
  await act(async () => {
    expect(
      await result.current.canvas.openMarkdownLink(
        "docs/guide.md",
        undefined,
        new AbortController().signal,
        report,
      ),
    ).toBe(true);
  });
  expect(readLocation).toHaveBeenCalledExactlyOnceWith({
    session: "bravo",
    path: "docs/guide.md",
    line: 1,
    column: 1,
  });
  expect(result.current.current).toBe("docs/guide.md");
  expect(preview()).toBe("# リンク先\n");
  expect(result.current.canvas.fileLocation).toMatchObject({
    line: 1,
    column: 1,
  });
  expect(result.current.recentFiles).toEqual([
    "docs/guide.md",
    "docs/index.md",
  ]);
  expect(report).toHaveBeenCalledExactlyOnceWith("");
});

it("プレビューの見出しリンクは移動先の版と行を照合してから原稿を開く", async () => {
  const { result, preview, readLocation } = await openMarkdownSource();
  const content = "# ガイド\n\n## 準備\n説明\n";
  readLocation.mockResolvedValue({ content });
  const findLine = vi.fn(() => 3);
  const version = createHash("sha256").update(content).digest("hex");
  const target = { session: "bravo", path: "docs/guide.md", column: 1 };
  await act(async () => {
    expect(
      await result.current.canvas.openMarkdownLink(
        target.path,
        findLine,
        new AbortController().signal,
        vi.fn(),
      ),
    ).toBe(true);
  });
  expect(findLine).toHaveBeenCalledExactlyOnceWith(content);
  expect(readLocation.mock.calls).toEqual([
    [{ ...target, line: 1 }],
    [{ ...target, line: 3, version }],
  ]);
  expect(result.current.current).toBe("docs/guide.md");
  expect(preview()).toBe(content);
  expect(result.current.canvas.fileLocation).toMatchObject({
    line: 3,
    column: 1,
  });
  expect(result.current.recentLocations).toContainEqual({
    path: "docs/guide.md",
    line: 3,
    column: 1,
    version,
    kind: "viewed",
  });
});

it.each([
  {
    failure: "ファイルを読めない",
    attempts: 1,
    message: "ファイルを読み込めませんでした",
  },
  {
    failure: "テキストを開けない",
    attempts: 1,
    message: "ファイルを読み込めませんでした",
  },
  {
    failure: "上限超過",
    attempts: 1,
    message: "見出しを解析できません",
  },
  {
    failure: "見出しが存在しない",
    attempts: 1,
    message: "見出しが見つかりません",
  },
  {
    failure: "照合時に版が変わった",
    attempts: 2,
    message: "位置を確認できませんでした",
  },
])(
  "リンク先を開けないときは案内を表示し、元の原稿に留まる（$failure）",
  async ({ failure, attempts, message }) => {
    const { result, preview, readLocation, source } =
      await openMarkdownSource();
    if (failure === "ファイルを読めない")
      readLocation.mockRejectedValueOnce(new Error("ENOENT"));
    else if (failure !== "テキストを開けない")
      readLocation.mockResolvedValueOnce({ content: "# ガイド\n\n## 準備\n" });
    const findLine = vi
      .fn()
      .mockReturnValue(failure === "見出しが存在しない" ? undefined : 3);
    if (failure === "上限超過")
      findLine.mockImplementation(() => {
        throw new RangeError();
      });
    const report = vi.fn();
    await act(async () => {
      expect(
        await result.current.canvas.openMarkdownLink(
          "docs/guide.md",
          findLine,
          new AbortController().signal,
          report,
        ),
      ).toBe(false);
    });
    expect(readLocation).toHaveBeenCalledTimes(attempts);
    expect(report).toHaveBeenCalledExactlyOnceWith(
      expect.stringContaining(message),
    );
    expect(result.current.current).toBe("docs/index.md");
    expect(preview()).toBe(source);
    expect(result.current.canvas.fileLocation).toBeUndefined();
    expect(result.current.recentFiles).toEqual(["docs/index.md"]);
    expect(result.current.recentLocations).toEqual([]);
  },
);

it.each(["プレビューを閉じる", "原稿を編集する", "元のファイルを選び直す"])(
  "見出しリンクの読み込み中に%sと元の原稿に留まる",
  async (action) => {
    const { result, preview, readLocation, source } =
      await openMarkdownSource();
    const reading = deferred<{ content: string }>();
    readLocation.mockReturnValueOnce(reading.promise);
    const controller = new AbortController();
    const report = vi.fn();
    const findLine = vi.fn(() => 2);
    let opening: Promise<boolean> | undefined;
    act(() => {
      opening = result.current.canvas.openMarkdownLink(
        "docs/guide.md",
        findLine,
        controller.signal,
        report,
      );
    });
    expect(readLocation).toHaveBeenCalledTimes(1);
    await act(async () => {
      if (action === "プレビューを閉じる") controller.abort();
      else if (action === "原稿を編集する")
        result.current.canvas.dirty.current = true;
      else result.current.openView(true, "docs/index.md");
    });
    await act(async () => reading.resolve({ content: "# ガイド\n## 準備\n" }));
    await expect(opening).resolves.toBe(false);
    expect(findLine).not.toHaveBeenCalled();
    expect(readLocation).toHaveBeenCalledTimes(1);
    const editingSource = action === "原稿を編集する";
    const saveFirst = [expect.stringContaining("ファイルを保存してから")];
    expect(report.mock.calls).toEqual(editingSource ? [saveFirst] : []);
    expect(result.current.canvas.dirty.current).toBe(editingSource);
    expect(result.current.current).toBe("docs/index.md");
    expect(preview()).toBe(source);
    expect(result.current.canvas.fileLocation).toBeUndefined();
    expect(result.current.recentFiles).toEqual(["docs/index.md"]);
  },
);

it.each([
  "example.JPEG",
  "file.class",
  "recording.jfr",
  "archive.jar",
  "snapshot.sqlite3",
])(
  "専用ビューで開くファイルへのリンク（%s）は元の原稿に留まる",
  async (path) => {
    const { result, preview, readLocation, source } =
      await openMarkdownSource();
    readLocation.mockResolvedValue({ content: "UTF-8 の本文" });
    const report = vi.fn();
    await act(async () => {
      expect(
        await result.current.canvas.openMarkdownLink(
          path,
          undefined,
          new AbortController().signal,
          report,
        ),
      ).toBe(false);
    });
    expect(readLocation).not.toHaveBeenCalled();
    expect(report).toHaveBeenCalledExactlyOnceWith(
      expect.stringContaining("テキストエディターで開けません"),
    );
    expect(result.current.current).toBe("docs/index.md");
    expect(preview()).toBe(source);
  },
);

it("リンク先を読み込む間に別の移動を要求すると、その移動だけを表示する", async () => {
  const { result, preview, readLocation, source } = await openMarkdownSource();
  const linkRead = deferred<{ content: string }>();
  const laterRead = deferred<{ content: string }>();
  readLocation
    .mockReturnValueOnce(linkRead.promise)
    .mockReturnValueOnce(laterRead.promise);
  const report = vi.fn();
  const findLine = vi.fn(() => 2);
  let following: Promise<boolean> | undefined;
  let opening: Promise<boolean> | undefined;
  act(() => {
    following = result.current.canvas.openMarkdownLink(
      "docs/guide.md",
      findLine,
      new AbortController().signal,
      report,
    );
    opening = result.current.openWorktreeLocation({
      session: "bravo",
      path: "docs/other.md",
      line: 1,
    });
  });
  await act(async () => linkRead.resolve({ content: "# ガイド\n## 準備\n" }));
  await expect(following).resolves.toBe(false);
  expect(findLine).not.toHaveBeenCalled();
  expect(report).not.toHaveBeenCalled();
  expect(preview()).toBe(source);
  await act(async () => laterRead.resolve({ content: "# 別のガイド\n" }));
  await expect(opening).resolves.toBe(true);
  expect(result.current.current).toBe("docs/other.md");
  expect(preview()).toBe("# 別のガイド\n");
  expect(result.current.recentFiles).toEqual([
    "docs/other.md",
    "docs/index.md",
  ]);
});

it("未保存または保存中の原稿があれば、リンク先を読まずに保存を案内する", async () => {
  const { result, preview, readLocation, source, write } =
    await openMarkdownSource();
  const confirmChange = vi.spyOn(window, "confirm").mockReturnValue(true);
  const report = vi.fn();
  const follow = () =>
    result.current.canvas.openMarkdownLink(
      "docs/guide.md",
      undefined,
      new AbortController().signal,
      report,
    );
  result.current.canvas.dirty.current = true;
  await act(async () => expect(await follow()).toBe(false));
  expect(report).toHaveBeenCalledExactlyOnceWith(
    expect.stringContaining("ファイルを保存してから"),
  );
  expect(preview()).toBe(source);
  expect(result.current.canvas.dirty.current).toBe(true);
  const writing = deferred<void>();
  write.mockReturnValueOnce(writing.promise);
  let saving: Promise<void> | undefined;
  act(() => {
    saving = result.current.canvas.saveFile("保存中の原稿");
    result.current.canvas.dirty.current = false;
  });
  report.mockClear();
  await act(async () => expect(await follow()).toBe(false));
  expect(report).toHaveBeenCalledExactlyOnceWith(
    expect.stringContaining("保存が完了してから"),
  );
  expect(readLocation).not.toHaveBeenCalled();
  expect(confirmChange).not.toHaveBeenCalled();
  await act(async () => {
    writing.resolve();
    await saving;
  });
  expect(result.current.current).toBe("docs/index.md");
  expect(preview()).toBe("保存中の原稿");
  expect(readLocation).not.toHaveBeenCalled();
});

it("FXML の保存版が変わっていたら再読み込みを案内し、元のエディターに留まる", async () => {
  const { result, preview } = await openTwoReviews();
  const invoke = window.grove.invoke;
  vi.spyOn(window.grove, "invoke").mockImplementation(
    async (method, ...args) => {
      if (method === "readWorktreeLocation") return undefined;
      if (method === "readEditorText") return "<Pane/>";
      return invoke(method, ...args);
    },
  );
  const sourcePath = "order.fxml";
  await act(async () => result.current.openView(true, sourcePath));
  const report = vi.fn();
  const version = "a".repeat(64);
  await act(async () => {
    expect(
      await result.current.openWorktreeLocation(
        {
          session: "bravo",
          path: "src/Order.java",
          line: 2,
          version,
          sourceFile: { path: sourcePath, version },
          fxmlScope: { controller: "Order", version },
        },
        undefined,
        undefined,
        report,
      ),
    ).toBe(false);
  });
  expect(report).toHaveBeenCalledExactlyOnceWith(
    expect.stringContaining("先に「変更を再読み込み」を押してください。"),
  );
  expect(result.current.current).toBe(sourcePath);
  expect(preview()).toBe("<Pane/>");
  expect(result.current.canvas.fileLocation).toBeUndefined();
  expect(result.current.recentFiles).toEqual([sourcePath]);
});
it.each(["セッション", "比較元", "比較先", "受け取り待ち"] as const)(
  "端末から開く処理が終わる前に手動操作した場合に画面を保つ（%s）",
  async (manualSelection) => {
    await openTwoReviews();
    vi.useRealTimers();
    const previousInvoke = window.grove.invoke;
    const watch = deferred<() => void>();
    window.grove.onDesktopOpen = (listener) => {
      watch.resolve(listener);
      return () => {};
    };
    const reading = deferred<{ content: string }>();
    const target = { session: "alpha", path: "index.ts", line: 1, column: 1 };
    const desktopRequest = { kind: "location" as const, location: target };
    const receiving = deferred<typeof desktopRequest>();
    let queued = true;
    const invoke = vi
      .spyOn(window.grove, "invoke")
      .mockImplementation(async (method, ...args) => {
        if (method === "takeDesktopOpen" && queued) {
          queued = false;
          return manualSelection === "受け取り待ち"
            ? receiving.promise
            : desktopRequest;
        }
        if (method === "takeDesktopOpen" || method === "discardDesktopOpen")
          return undefined;
        if (method === "readWorktreeLocation") return reading.promise;
        return previousInvoke(method, ...args);
      });
    cleanup();
    const { result: workspace } = renderHook(useWorkspace);
    await watch.promise;
    const receivingFirst = manualSelection === "受け取り待ち";
    const requestedOperation = receivingFirst
      ? "takeDesktopOpen"
      : "readWorktreeLocation";
    await waitFor(() =>
      expect(
        invoke.mock.calls.some(([method]) => method === requestedOperation),
      ).toBe(true),
    );
    await act(async () => {
      if (
        manualSelection === "セッション" ||
        manualSelection === "受け取り待ち"
      )
        workspace.current.navigate("alpha");
      if (manualSelection === "比較元")
        workspace.current.setBaseRevision("manual-base");
      if (manualSelection === "比較先")
        workspace.current.setTargetRevision("manual-target");
    });
    if (manualSelection === "受け取り待ち") {
      await act(async () => receiving.resolve(desktopRequest));
    } else {
      await act(async () =>
        reading.resolve({
          content: "手動移動の前に依頼した別作業ツリーの本文",
        }),
      );
    }
    expect(workspace.current.id).toBe(
      manualSelection === "セッション" || manualSelection === "受け取り待ち"
        ? "alpha"
        : "bravo",
    );
    expect(workspace.current.baseRevision).toBe(
      manualSelection === "比較元" ? "manual-base" : "",
    );
    expect(workspace.current.target).toBe(
      manualSelection === "比較先" ? "manual-target" : "",
    );
    expect(
      invoke.mock.calls.filter(([method]) => method === "readWorktreeLocation"),
    ).toEqual(receivingFirst ? [] : [["readWorktreeLocation", target, true]]);
    expect(workspace.current.editing).toBe(false);
    expect(workspace.current.canvas.fileLocation).toBeUndefined();
    expect(workspace.current.desktopOpenNotice).toContain(
      "端末で同じコマンドを実行",
    );
  },
);

it("保存中に端末の要求を受け取ったときは保存と選択中の作業ツリーを保つ", async () => {
  const { unmount } = await openTwoReviews();
  vi.useRealTimers();
  unmount();
  const previousInvoke = window.grove.invoke;
  const subscription = deferred<() => void>();
  window.grove.onDesktopOpen = (listener) => {
    subscription.resolve(listener);
    return () => {};
  };
  const writing = deferred<void>();
  const target = { session: "alpha", path: "index.ts", line: 1, column: 1 };
  let queued = false;
  const invoke = vi
    .spyOn(window.grove, "invoke")
    .mockImplementation(async (method, ...args) => {
      if (method === "discardDesktopOpen") return undefined;
      if (method === "readEditorText") return "保存前の本文";
      if (method === "write") return writing.promise;
      if (method === "takeDesktopOpen") {
        if (!queued) return undefined;
        queued = false;
        return { kind: "location", location: target };
      }
      return previousInvoke(method, ...args);
    });
  const { result } = renderHook(useWorkspace);
  const notify = await subscription.promise;
  await act(async () => result.current.openView(true, "index.ts"));
  await waitFor(() =>
    expect(result.current.canvas.preview?.after).toBe("保存前の本文"),
  );
  const save = result.current.canvas.saveFile("保存する本文");
  expect(invoke).toHaveBeenCalledWith(
    "write",
    "bravo",
    "index.ts",
    "保存前の本文",
    "保存する本文",
  );
  queued = true;
  await act(async () => notify());
  expect(result.current.desktopOpenNotice).toContain("保存が完了してから");
  expect(invoke).not.toHaveBeenCalledWith("readWorktreeLocation", target, true);
  await act(async () => {
    writing.resolve();
    await save;
  });
  expect(result.current.id).toBe("bravo");
  expect(result.current.canvas.preview?.after).toBe("保存する本文");
});

it.each([
  "独立ダイアログ",
  "Monaco の IME 変換",
  "入力欄の IME 変換",
  "手動移動",
] as const)(
  "%sが端末からの読み込み中に始まったときは待機中の要求も画面に反映しない",
  async (foreground) => {
    const { unmount } = await openTwoReviews();
    vi.useRealTimers();
    unmount();
    const previousInvoke = window.grove.invoke;
    const subscription = deferred<() => void>();
    window.grove.onDesktopOpen = (listener) => {
      subscription.resolve(listener);
      return () => {};
    };
    const reading = deferred<{ content: string }>();
    const discarding = deferred<void>();
    const nextTake = deferred<void>();
    let holdNextTake = false;
    const first = { session: "alpha", path: "index.ts", line: 1, column: 1 };
    const later = { ...first, session: "bravo", column: 2 };
    const queue = [first];
    const invoke = vi
      .spyOn(window.grove, "invoke")
      .mockImplementation(async (method, ...args) => {
        if (method === "takeDesktopOpen") {
          if (holdNextTake) {
            holdNextTake = false;
            await nextTake.promise;
          }
          const location = queue.shift();
          return location && { kind: "location", location };
        }
        if (method === "discardDesktopOpen") {
          await discarding.promise;
          queue.length = 0;
          holdNextTake = true;
          return undefined;
        }
        if (method === "readWorktreeLocation")
          return args[0] === first ? reading.promise : { content: "古い要求" };
        return previousInvoke(method, ...args);
      });
    const dialog = document.createElement("dialog");
    const editor = document.createElement("div");
    const input = document.createElement("textarea");
    const { result } = renderHook(useWorkspace);
    const notify = await subscription.promise;
    await waitFor(() =>
      expect(invoke).toHaveBeenCalledWith("readWorktreeLocation", first, true),
    );
    queue.push(later);
    act(() => notify());
    try {
      if (foreground === "独立ダイアログ") {
        dialog.open = true;
        document.body.append(dialog);
      } else if (foreground === "Monaco の IME 変換") {
        editor.dataset.editorComposing = "true";
        document.body.append(editor);
      } else if (foreground === "入力欄の IME 変換") {
        document.body.append(input);
        input.focus();
        input.dispatchEvent(
          new CompositionEvent("compositionstart", { bubbles: true }),
        );
      } else {
        await act(async () => result.current.navigate("alpha"));
      }
      await act(async () => reading.resolve({ content: "端末の最初の要求" }));
      expect(result.current.id).toBe(
        foreground === "手動移動" ? "alpha" : "bravo",
      );
      expect(result.current.editing).toBe(false);
      expect(invoke).toHaveBeenCalledWith("discardDesktopOpen");
      expect(result.current.desktopOpenNotice).toBe("");
      await act(async () => discarding.resolve());
      expect(result.current.desktopOpenNotice).toContain(
        "端末で同じコマンドを実行",
      );
      expect(
        invoke.mock.calls.filter(
          ([method]) => method === "readWorktreeLocation",
        ),
      ).toEqual([["readWorktreeLocation", first, true]]);
    } finally {
      dialog.remove();
      editor.remove();
      input.dispatchEvent(
        new CompositionEvent("compositionend", { bubbles: true }),
      );
      input.remove();
    }
    expect(queue).toEqual([]);
    queue.push(later);
    await act(async () => {
      notify();
      nextTake.resolve();
    });
    await waitFor(() =>
      expect(result.current.canvas.preview?.after).toBe("古い要求"),
    );
    expect(result.current.id).toBe("bravo");
  },
);

it.each([
  {
    failure: "queue-full",
    notice: "端末からの要求が多すぎます。必要なコマンドを再実行してください。",
  },
  {
    failure: "unavailable",
    notice:
      "端末で指定したファイルを開けません。Grove のセッションの作業ツリー内にあるファイルを指定してください。",
  },
  {
    failure: "ipc",
    notice:
      "ファイルを開けませんでした。作業ツリーとテキストファイルを確認してください。",
  },
])(
  "端末の位置を受け取れないときも作業を保ち、再実行できる（$failure）",
  async ({ failure, notice }) => {
    const { unmount } = await openTwoReviews();
    vi.useRealTimers();
    unmount();
    const previousInvoke = window.grove.invoke;
    const listener = deferred<() => void>();
    window.grove.onDesktopOpen = (notify) => {
      listener.resolve(notify);
      return () => {};
    };
    const location = { session: "alpha", path: "index.ts", line: 1, column: 1 };
    const retry = { kind: "location", location };
    const take = vi.fn().mockResolvedValue(undefined);
    const invoke = vi
      .spyOn(window.grove, "invoke")
      .mockImplementation(async (method, ...args) => {
        if (method === "takeDesktopOpen") return take();
        if (method === "readWorktreeLocation")
          return { content: "端末から開いた本文" };
        return previousInvoke(method, ...args);
      });
    const { result } = renderHook(useWorkspace);
    const notify = await listener.promise;
    const review = { before: "original", after: "bravo-1" };
    await waitFor(() =>
      expect(result.current.canvas.preview).toMatchObject(review),
    );
    act(() => result.current.reportError("作業中の操作の失敗"));
    take.mockImplementationOnce(async () => {
      if (failure === "ipc") throw Error("受け取り失敗");
      return { kind: failure };
    });
    await act(async () => notify());
    await waitFor(() => expect(result.current.desktopOpenNotice).toBe(notice));
    expect(result.current.id).toBe("bravo");
    expect(result.current.editing).toBe(false);
    expect(result.current.canvas.preview).toMatchObject(review);
    expect(invoke.mock.calls.map(([method]) => method)).not.toContain(
      "readWorktreeLocation",
    );

    expect(result.current.error).toBe("作業中の操作の失敗");
    act(() => result.current.clearDesktopOpenNotice());
    expect(result.current.desktopOpenNotice).toBe("");
    expect(result.current.error).toBe("作業中の操作の失敗");

    take.mockResolvedValueOnce(retry);
    await act(async () => notify());
    await waitFor(() =>
      expect(result.current.canvas.preview?.after).toBe("端末から開いた本文"),
    );
    expect(result.current.id).toBe("alpha");
  },
);

it("型階層から宣言への移動を待つ間にアーカイブに切り替えたら古い応答を適用しない", async () => {
  const { result, preview } = await openTwoReviews();
  const read = deferred<{ content: string }>();
  const invoke = window.grove.invoke;
  const lookup = vi
    .spyOn(window.grove, "invoke")
    .mockImplementation((method, ...args) =>
      method === "readWorktreeLocation"
        ? read.promise
        : invoke(method, ...args),
    );
  const request = {
    session: "bravo",
    path: "src/main/java/Payment.java",
    line: 1,
    version: "a".repeat(64),
    javaSnapshot: {
      path: "src/main/java/Payment.java",
      directory: "src/main/java",
      version: "b".repeat(64),
      purpose: "hierarchy" as const,
    },
  };
  const opened = result.current.openWorktreeLocation(request);
  expect(lookup).toHaveBeenCalledWith("readWorktreeLocation", request);
  act(() => result.current.showArchive(true));
  await act(async () => read.resolve({ content: "interface Payment {}" }));
  expect(await opened).toBe(false);
  expect(preview()).toBe("bravo-1");
});
