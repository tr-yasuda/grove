// @vitest-environment jsdom

import { createHash, webcrypto } from "node:crypto";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { deferred } from "../../../test/deferred.ts";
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
      if (method === "read") return Promise.resolve("original");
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
  const reads = () => invoke.mock.calls.filter(([method]) => method === "read");
  expect(reads()).toEqual([["read", "bravo", "index.ts"]]);
  await act(async () => {
    result.current.openView(true, "index.ts");
    result.current.refreshChanges();
  });
  expect(reads()).toEqual([["read", "bravo", "index.ts"]]);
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
  expect(canUnload()).toBe(true);
  await navigate("alpha");
  expect(result.current.id).toBe("alpha");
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
      if (method === "read") return read(...args);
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
        if (method === "read") return read(...args);
        if (method === "write") throw new Error("conflict");
        return previousInvoke(method, ...args);
      },
    );
    await act(async () => result.current.openView(true, "index.ts"));
    await expect(result.current.canvas.saveFile("change")).rejects.toThrow(
      "conflict",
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
    method === "read" ? reads.shift() : previousInvoke(method, ...args),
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

it("別のセッションで編集中の内容が未保存なら移動前の再試行の結果を無視する", async () => {
  const { result, navigate, preview } = await openTwoReviews();
  const abandoned = deferred<string>();
  const previousInvoke = window.grove.invoke;
  let bravoReads = 0;
  const invoke = vi
    .spyOn(window.grove, "invoke")
    .mockImplementation(async (method, ...args) => {
      if (method === "read") {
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
      ([method, session]) => method === "read" && session === "alpha",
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
    method === "read" ? "text" : originalInvoke(method, ...args),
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
    method === "read"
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
      if (method === "read") return reads.shift();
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
    method === "read" ? read() : previousInvoke(method, ...args),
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
    method === "read" ? readFile() : previousInvoke(method, ...args),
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
  let notify!: (id: string) => void;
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
  const { readDiff, open } = await openTwoFiles("a".repeat(4 * 1024 * 1024));
  await open("b.ts");
  await open("a.ts");
  expect(readDiff).toHaveBeenCalledTimes(3);
});

it("読み込みに成功したファイルをセッション別に記録し、再起動後も開いた順に表示する", async () => {
  const { result, navigate, unmount } = await openTwoReviews();
  const previousInvoke = window.grove.invoke;
  vi.spyOn(window.grove, "invoke").mockImplementation(async (method, ...args) =>
    method === "read" ? args.join("/") : previousInvoke(method, ...args),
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
      if (method === "read") return "text";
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
        if (method === "read") return "source";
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
      if (method === "read") return "original";
      if (method === "write") return write(...args);
      return invoke(method, ...args);
    },
  );
  await act(async () => result.current.openView(true, "index.ts"));

  await act(async () => {
    await expect(
      result.current.canvas.saveFile("failed", { line: 1, column: 1 }),
    ).rejects.toThrow("保存先の空き容量が不足しています。");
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
    method === "read" ? args.join("/") : invoke(method, ...args),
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
