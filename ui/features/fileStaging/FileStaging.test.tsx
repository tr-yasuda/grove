// @vitest-environment jsdom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { deferred } from "../../../test/deferred.ts";
import { FileStaging } from "./FileStaging.tsx";
import type { Listing, Preview } from "./types.ts";

const first = "first.txt";
const second = "second.txt";
const listing: Listing = {
  staged: [{ path: second, status: "modified" }],
  unstaged: [{ path: first, status: "modified" }],
};

function preview(path: string, action: Preview["action"]): Preview {
  return {
    path,
    action,
    token: `token:${path}`,
    before: { mode: "100644", oid: "a".repeat(40) },
    after: { mode: "100644", oid: "b".repeat(40) },
    diff: "-現在の版\n+操作後の版",
    previousUndo: undefined,
    uncertainUndo: undefined,
    replacesStaged: action === "unstage",
    afterMatchesHead: action === "unstage",
  };
}

beforeEach(() => {
  Object.assign(HTMLDialogElement.prototype, {
    showModal(this: HTMLDialogElement) {
      this.setAttribute("open", "");
    },
    close(this: HTMLDialogElement) {
      this.removeAttribute("open");
    },
  });
});

afterEach(() => {
  cleanup();
  Reflect.deleteProperty(HTMLDialogElement.prototype, "showModal");
  Reflect.deleteProperty(HTMLDialogElement.prototype, "close");
  vi.unstubAllGlobals();
});

function staging(invoke: Window["grove"]["invoke"], disabled = false) {
  vi.stubGlobal("grove", { invoke, on: vi.fn() });
  const refreshIndex = vi.fn();
  const view = render(
    <FileStaging
      session="review"
      worktree="/worktree"
      disabled={disabled}
      refreshIndex={refreshIndex}
    />,
  );
  const open = screen.getByRole("button", { name: "Git ステージ" });
  const user = userEvent.setup();
  return { refreshIndex, open, user, view };
}

test("表示前のプレビューは確定できず、遅れて返った別ファイルの応答でも確定先が変わらない", async () => {
  const pending = deferred<Preview>();
  const invoke = vi.fn(
    async (method: string, _session: unknown, path: unknown) => {
      if (method === "fileStagePaths") return listing;
      if (method === "fileStagePreview") {
        return path === first ? pending.promise : preview(second, "unstage");
      }
    },
  );
  const { refreshIndex, open, user } = staging(invoke);
  await user.click(open);
  const dialog = within(screen.getByRole("dialog", { name: "Git ステージ" }));
  await user.click(await dialog.findByRole("button", { name: /first\.txt/ }));
  expect(dialog.getByText("プレビューを読み込み中…")).toBeTruthy();
  expect(dialog.queryByRole("button", { name: "ステージする" })).toBeNull();
  await user.click(dialog.getByRole("button", { name: /second\.txt/ }));
  const confirm = await dialog.findByRole("button", {
    name: "ステージを解除する",
  });
  await act(async () => pending.resolve(preview(first, "stage")));
  expect(dialog.queryByRole("heading", { name: first })).toBeNull();
  expect(
    invoke.mock.calls.filter(([method]) => method === "fileStageApply"),
  ).toEqual([]);
  await user.click(confirm);
  expect(invoke).toHaveBeenCalledWith(
    "fileStageApply",
    "review",
    second,
    "unstage",
    `token:${second}`,
  );
  expect(refreshIndex).toHaveBeenCalledTimes(1);
});

test("一覧の読み込みに失敗しても同じ作業ツリーの一覧を再取得できる", async () => {
  let firstRequest = true;
  const invoke = vi.fn(async (method: string) => {
    if (method === "fileStagePaths") {
      if (firstRequest) {
        firstRequest = false;
        throw Error("read failed");
      }
      return listing;
    }
  });
  const { open, user } = staging(invoke);
  await user.click(open);
  const dialog = within(screen.getByRole("dialog", { name: "Git ステージ" }));
  expect((await dialog.findByRole("alert")).textContent).toContain(
    "一覧を読み込めませんでした",
  );
  await user.click(dialog.getByRole("button", { name: "一覧を更新" }));
  expect(
    await dialog.findByRole("button", { name: /first\.txt/ }),
  ).toBeTruthy();
  expect(dialog.queryByRole("alert")).toBeNull();
});

test("競合または表示用のパスは変更の対象に選べない", async () => {
  const invoke = vi.fn(async (method: string) => {
    if (method === "fileStagePaths")
      return {
        staged: [
          { path: "conflict.txt", status: "unmerged" },
          { path: "", status: "added", unsupportedLabel: "bad\\xFF.txt" },
        ],
        unstaged: [],
      } satisfies Listing;
  });
  const { open, user } = staging(invoke);
  await user.click(open);
  const dialog = within(screen.getByRole("dialog", { name: "Git ステージ" }));
  const conflicted = await dialog.findByRole<HTMLButtonElement>("button", {
    name: /conflict\.txt/,
  });
  const unreadable = dialog.getByRole<HTMLButtonElement>("button", {
    name: /bad\\xFF\.txt/,
  });
  expect(conflicted.disabled).toBe(true);
  expect(unreadable.disabled).toBe(true);
  await user.click(unreadable);
  expect(
    invoke.mock.calls.some(([method]) => method === "fileStagePreview"),
  ).toBe(false);
});

test("復元の差分を開いても書き込まず、確定後に古い確認が拒否されれば理由を表示する", async () => {
  const key = "restore-record";
  const token = "validated-restore";
  const invoke = vi.fn(async (method: string) => {
    if (method === "fileStagePaths") return listing;
    if (method === "fileStageLast")
      return { key, path: second, action: "stage" };
    if (method === "fileStageUndoPreview")
      return {
        ...preview(second, "stage"),
        token,
        indexChanged: true,
      };
    if (method === "fileStageUndo")
      throw Error(
        "Error invoking method: Error: [file-stage:stale] internal details",
      );
  });
  const { open, user } = staging(invoke);
  await user.click(open);
  const dialog = within(screen.getByRole("dialog", { name: "Git ステージ" }));
  await user.click(
    await dialog.findByRole("button", { name: "直前の操作を元に戻す" }),
  );
  expect(
    (await dialog.findByText(/前回の操作後にインデックスが変わりました/))
      .textContent,
  ).toBeTruthy();
  expect(invoke).toHaveBeenCalledWith("fileStageUndoPreview", "review", key);
  expect(invoke.mock.calls.some(([method]) => method === "fileStageUndo")).toBe(
    false,
  );
  await user.click(dialog.getByRole("button", { name: /^元に戻す$/ }));
  expect(invoke).toHaveBeenCalledWith("fileStageUndo", "review", key, token);
  const alert = await dialog.findByRole("alert");
  expect(alert.textContent).toContain(
    "HEAD、対象ファイル、またはインデックスが変わりました。",
  );
  expect(alert.textContent).not.toContain("internal details");
});

test("前にステージした版と復元対象の変更を確定前に表示する", async () => {
  const invoke = vi.fn(async (method: string) => {
    if (method === "fileStagePaths") return listing;
    if (method === "fileStagePreview")
      return {
        ...preview(first, "stage"),
        replacesStaged: true,
        afterMatchesHead: true,
        previousUndo: {
          path: "previous.txt",
          key: "previous",
          action: "stage",
        },
        uncertainUndo: {
          path: "interrupted.txt",
          key: "interrupted",
          action: "unstage",
          before: { mode: "100644", oid: "c".repeat(40) },
        },
      } satisfies Preview;
  });
  const { open, user } = staging(invoke);
  await user.click(open);
  const dialog = within(screen.getByRole("dialog", { name: "Git ステージ" }));
  await user.click(await dialog.findByRole("button", { name: /first\.txt/ }));
  expect(
    await dialog.findByText(/保存済みの版は HEAD と同じです/),
  ).toBeTruthy();
  expect(dialog.getByText("previous.txt", { exact: true })).toBeTruthy();
  expect(dialog.getByRole("alert").textContent).toContain("interrupted.txt");
  expect(dialog.getByRole("alert").textContent).toContain(
    `refs/ade/file-stage/${"c".repeat(40)}`,
  );
});

test("中断した操作の確認先を示し、非対応ファイルに確定操作を出さない", async () => {
  const invoke = vi.fn(async (method: string) => {
    if (method === "fileStagePaths") return listing;
    if (method === "fileStageLast")
      throw Error("[file-stage:unknown-outcome] recovery pending");
    if (method === "fileStagePreview")
      throw Error("[file-stage:encoding] unreadable contents");
  });
  const { open, user } = staging(invoke);
  await user.click(open);
  const dialog = within(screen.getByRole("dialog", { name: "Git ステージ" }));
  expect((await dialog.findByRole("alert")).textContent).toContain(
    "GIT_OPTIONAL_LOCKS=0 git status",
  );
  expect(
    dialog.queryByRole("button", { name: "直前の操作を元に戻す" }),
  ).toBeNull();
  await user.click(await dialog.findByRole("button", { name: /first\.txt/ }));
  expect(
    await dialog.findByText(/通常の UTF-8 テキストファイルが対象/),
  ).toBeTruthy();
  expect(dialog.queryByRole("button", { name: "ステージする" })).toBeNull();
});

test("実行権限だけの変更を確認でき、応答を待つ間の Escape で確定結果を見失わない", async () => {
  const pending = deferred<void>();
  const initial = preview(first, "stage");
  const invoke = vi.fn(async (method: string) => {
    if (method === "fileStagePaths") return listing;
    if (method === "fileStagePreview")
      return {
        ...initial,
        after: { mode: "100755", oid: initial.before?.oid ?? "" },
        diff: "",
      } satisfies Preview;
    if (method === "fileStageApply") return pending.promise;
  });
  const { open, user } = staging(invoke);
  await user.click(open);
  const shell = screen.getByRole("dialog", { name: "Git ステージ" });
  const dialog = within(shell);
  await user.click(await dialog.findByRole("button", { name: /first\.txt/ }));
  expect(await dialog.findByText("100755")).toBeTruthy();
  expect(dialog.getByText("本文の差分はありません。")).toBeTruthy();
  await user.click(dialog.getByRole("button", { name: "ステージする" }));
  expect(dialog.getByText("インデックスを更新中…")).toBeTruthy();
  fireEvent(shell, new Event("cancel", { cancelable: true }));
  expect(screen.getByRole("dialog", { name: "Git ステージ" })).toBe(shell);
  await act(async () => pending.resolve());
  expect(dialog.getByText("インデックスを更新しました。")).toBeTruthy();
});

test.each([
  {
    description: "保存した別の版",
    after: { mode: "100644" as const, oid: "c".repeat(40) },
    afterMatchesHead: false,
    warning: "現在ステージされている版が、保存済みの版に置き換わります。",
  },
  {
    description: "ファイルの削除",
    after: null,
    afterMatchesHead: false,
    warning: "現在ステージされている版が、ファイルの削除に置き換わります。",
  },
  {
    description: "ステージ済みの追加を外す操作",
    after: null,
    afterMatchesHead: true,
    warning:
      "作業ツリーにも HEAD にもファイルがありません。現在ステージされている追加が次のコミットから外れます。",
  },
])(
  "$description が現在ステージされている版に与える影響を確認できる",
  async ({ after, afterMatchesHead, warning }) => {
    const invoke = vi.fn(async (method: string) => {
      if (method === "fileStagePaths") return listing;
      if (method === "fileStagePreview")
        return {
          ...preview(first, "stage"),
          after,
          afterMatchesHead,
          replacesStaged: true,
          diff: after ? "-現在の版\n+保存した別の版" : "-現在の版",
        } satisfies Preview;
    });
    const { open, user } = staging(invoke);
    await user.click(open);
    const dialog = within(screen.getByRole("dialog", { name: "Git ステージ" }));
    await user.click(await dialog.findByRole("button", { name: /first\.txt/ }));
    expect(await dialog.findByText(warning)).toBeTruthy();
    expect(!!dialog.queryByText("ファイルなし")).toBe(after === null);
    expect(
      invoke.mock.calls.some(([method]) => method === "fileStageApply"),
    ).toBe(false);
  },
);

test("セッションの操作可否が変わると表示していたプレビューを閉じる", async () => {
  const pending = deferred<Preview>();
  const invoke = vi.fn(async (method: string) => {
    if (method === "fileStagePaths") return listing;
    if (method === "fileStagePreview") return pending.promise;
  });
  const { open, user, refreshIndex, view } = staging(invoke);
  await user.click(open);
  const dialog = within(screen.getByRole("dialog", { name: "Git ステージ" }));
  await user.click(await dialog.findByRole("button", { name: /first\.txt/ }));
  expect(dialog.getByText("プレビューを読み込み中…")).toBeTruthy();
  view.rerender(
    <FileStaging
      session="review"
      worktree="/worktree"
      disabled
      refreshIndex={refreshIndex}
    />,
  );
  await act(async () => pending.resolve(preview(first, "stage")));
  expect(screen.queryByRole("dialog", { name: "Git ステージ" })).toBeNull();
  expect(
    screen.getByRole<HTMLButtonElement>("button", { name: "Git ステージ" })
      .disabled,
  ).toBe(true);
});

test("復元が完了すると結果を表示し、消費した復元対象を一覧から外す", async () => {
  let restored = false;
  const invoke = vi.fn(async (method: string) => {
    if (method === "fileStagePaths") return listing;
    if (method === "fileStageLast" && !restored)
      return { key: "restore-record", path: second, action: "unstage" };
    if (method === "fileStageUndoPreview")
      return { ...preview(second, "unstage"), indexChanged: false };
    if (method === "fileStageUndo") restored = true;
  });
  const { open, user } = staging(invoke);
  await user.click(open);
  const dialog = within(screen.getByRole("dialog", { name: "Git ステージ" }));
  await user.click(
    await dialog.findByRole("button", { name: "直前の操作を元に戻す" }),
  );
  await user.click(await dialog.findByRole("button", { name: /^元に戻す$/ }));
  expect(await dialog.findByText("直前の操作を元に戻しました。")).toBeTruthy();
  expect(
    dialog.queryByRole("button", { name: "直前の操作を元に戻す" }),
  ).toBeNull();
});
