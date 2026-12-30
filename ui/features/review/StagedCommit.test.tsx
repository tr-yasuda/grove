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
import { useState } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { deferred } from "../../../test/deferred.ts";
import type { DiffReviewProps } from "./DiffReview.tsx";
import { StagedReview } from "./StagedReview.tsx";
import { emptyStagedCommitDraft } from "./StagedCommitDialog.tsx";

vi.mock("monaco-editor/nls/lang/ja.js", () => ({}));
vi.mock("./DiffReview.tsx", () => ({
  DiffReview: ({ after }: DiffReviewProps) => <pre>{after}</pre>,
}));

const head = "a".repeat(64);
const tree = "b".repeat(64);
const commit = "c".repeat(64);
const branch = "refs/heads/ade/grove-v1-session-12345678";
const request = "9cbca60d-a998-4121-81e8-356cbad708ae";
const files = [
  { path: "rules.txt", oldPath: "rules.txt", status: "M" },
  { path: "outside.txt", oldPath: "outside.txt", status: "A" },
];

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

function setup(
  finalize: (args: unknown[]) => Promise<unknown> = async () => ({
    status: "committed",
    commit,
  }),
  preview: (message: string) => Promise<unknown> = async (message) => ({
    request,
    branch,
    head,
    tree,
    message: message + "\n",
  }),
  canAcknowledge = vi.fn(async () => true),
  recoveryReady = vi.fn(async () => true),
  readRecovery?: () => Promise<unknown>,
  historyRefs: string[] | "unavailable" = [branch],
) {
  let listingFiles = files;
  let recovery: {
    request: string;
    branch: string;
    head: string;
    tree: string;
    result?: unknown;
  } | null = null;
  const invoke = vi.fn(async (method: string, ...args: unknown[]) => {
    switch (method) {
      case "gitStagedChanges":
        return { head, files: listingFiles, renameDetectionUnavailable: false };
      case "gitStagedFile":
        return { before: "base", after: "staged" };
      case "gitStagedCancel":
      case "gitCommitHistoryCancel":
        return;
      case "gitStagedCommitPreview":
        return preview(String(args[2]));
      case "gitStagedCommit": {
        recovery = { request: String(args[2]), branch, head, tree };
        const outcome = await finalize(args);
        recovery.result = outcome;
        if (outcome && typeof outcome === "object") {
          if ("status" in outcome && outcome.status === "committed")
            listingFiles = [];
          if ("reason" in outcome && outcome.reason === "recovery-unavailable")
            recovery = null;
        }
        return outcome;
      }
      case "gitStagedCommitRecovery":
        return readRecovery ? readRecovery() : recovery;
      case "gitStagedCommitAcknowledge":
        if (recovery?.request !== args[1] || !(await canAcknowledge()))
          return false;
        recovery = null;
        return true;
      case "gitStagedCommitRecoveryReady":
        return recoveryReady();
      case "gitCommitHistoryRefs":
        if (historyRefs === "unavailable") throw Error("Could not list refs");
        return historyRefs;
      case "gitCommitHistory":
        if (
          args[1] === branch &&
          historyRefs !== "unavailable" &&
          !historyRefs.includes(branch)
        )
          throw Error("The original branch no longer exists");
        return {
          tip: commit,
          commits: [
            {
              id: commit,
              date: "2026-12-30T18:02:00Z",
              subject: "料金を変更",
              author: "Grove Test",
              authorEmail: "grove-test@example.org",
            },
          ],
        };
      default:
        throw Error(method);
    }
  });
  vi.stubGlobal("grove", { invoke });
  const user = userEvent.setup();
  const refreshWorkspace = vi.fn();
  function Review() {
    const [draft, saveDraft] = useState(emptyStagedCommitDraft);
    return (
      <StagedReview
        session="session"
        draft={draft}
        saveDraft={saveDraft}
        refreshWorkspace={refreshWorkspace}
      />
    );
  }
  const view = render(<Review />);
  function reload() {
    view.unmount();
    render(<Review />);
  }
  return { invoke, user, refreshWorkspace, reload };
}

async function prepare(user: ReturnType<typeof userEvent.setup>) {
  await user.click(screen.getByRole("button", { name: "ステージ済みの差分" }));
  const staged = within(
    screen.getByRole("dialog", { name: "ステージ済みの差分" }),
  );
  await user.click(
    await staged.findByRole("button", { name: "コミットを準備" }),
  );
  const dialog = within(screen.getByRole("dialog", { name: "コミットを準備" }));
  return { dialog, staged };
}

it("一覧全体と実際のメッセージを明示的に確認した場合だけコミットし、結果の版から履歴を開く", async () => {
  const pending = deferred<{ status: "committed"; commit: string }>();
  const { invoke, user, refreshWorkspace } = setup(() => pending.promise);
  const { dialog, staged } = await prepare(user);
  const subject = dialog.getByRole("textbox", { name: "件名" });
  expect(document.activeElement).toBe(subject);
  await user.type(subject, "料金を変更");
  const body = dialog.getByRole("textbox", { name: "本文（任意）" });
  await user.type(body, "変更の理由\n二行目");
  expect(
    invoke.mock.calls.some(([method]) => method === "gitStagedCommit"),
  ).toBe(false);
  const reviewRequest = invoke.mock.calls.find(
    ([method]) => method === "gitStagedChanges",
  )?.[2];
  fireEvent.compositionStart(subject);
  expect(fireEvent.keyDown(subject, { key: "Enter" })).toBe(false);
  fireEvent.compositionEnd(subject);
  expect(fireEvent.keyDown(subject, { key: "Enter", isComposing: true })).toBe(
    false,
  );
  expect(
    invoke.mock.calls.some(([method]) => method === "gitStagedCommitPreview"),
  ).toBe(false);

  const next = dialog.getByRole("button", { name: "コミット内容を確認" });
  await user.click(next);
  expect(await dialog.findByText(branch)).toBeDefined();
  expect(dialog.getByText(head)).toBeDefined();
  expect(dialog.getByText(tree)).toBeDefined();
  expect(dialog.getByText("変更 · rules.txt")).toBeDefined();
  expect(dialog.getByText("追加 · outside.txt")).toBeDefined();
  expect(dialog.getByText(/二行目/).textContent).toBe(
    "料金を変更\n\n変更の理由\n二行目\n",
  );

  const save = dialog.getByRole("button", { name: "ローカルにコミット" });
  await user.click(save);
  expect(await dialog.findByText("コミットしています…")).toBeDefined();
  fireEvent(
    screen.getByRole("dialog", { name: "コミットを準備" }),
    new Event("cancel", { cancelable: true }),
  );
  expect(dialog.getByText("コミットしています…")).toBeDefined();
  expect(
    invoke.mock.calls.filter(([method]) => method === "gitStagedCommit"),
  ).toEqual([
    [
      "gitStagedCommit",
      "session",
      reviewRequest,
      request,
      "料金を変更\n\n変更の理由\n二行目",
    ],
  ]);
  await act(() => pending.resolve({ status: "committed", commit }));
  expect(await dialog.findByText(commit)).toBeDefined();
  expect(
    invoke.mock.calls.some(
      ([method]) => method === "gitStagedCommitAcknowledge",
    ),
  ).toBe(false);
  expect(refreshWorkspace).toHaveBeenCalledOnce();
  expect(
    await staged.findByText("ステージ済みの変更はありません。"),
  ).toBeDefined();

  await user.click(dialog.getByRole("button", { name: "コミット履歴を開く" }));
  const history = within(screen.getByRole("dialog", { name: "コミット履歴" }));
  expect(await history.findByText(commit)).toBeDefined();
  expect(invoke).toHaveBeenCalledWith(
    "gitCommitHistory",
    "session",
    commit,
    null,
    expect.any(String),
  );
  await user.click(
    within(history.getByRole("banner")).getByRole("button", { name: "閉じる" }),
  );
  expect(
    invoke.mock.calls.some(
      ([method]) => method === "gitStagedCommitAcknowledge",
    ),
  ).toBe(false);
  await user.click(dialog.getByRole("button", { name: "差分に戻る" }));
  expect(invoke).toHaveBeenCalledWith(
    "gitStagedCommitAcknowledge",
    "session",
    request,
    "result",
  );
});

it("件名が空白かメッセージが 64 KiB を超えると確認できず、上限ちょうどの UTF-8 メッセージは確認できる", async () => {
  const { invoke, user } = setup();
  const { dialog } = await prepare(user);
  const subject = dialog.getByRole("textbox", { name: "件名" });
  const body = dialog.getByRole("textbox", { name: "本文（任意）" });
  const review = dialog.getByRole<HTMLButtonElement>("button", {
    name: "コミット内容を確認",
  });

  await user.type(body, "本文だけではコミットしない");
  await user.type(subject, "   ");
  expect(review.disabled).toBe(true);
  await user.clear(subject);
  await user.type(subject, "題");
  const withinLimit = "あ".repeat(21_843) + "ab";
  fireEvent.change(body, { target: { value: withinLimit + "c" } });
  expect(review.disabled).toBe(true);
  expect(dialog.getByRole("alert").textContent).toContain("64 KiB");
  expect(invoke).not.toHaveBeenCalledWith(
    "gitStagedCommitPreview",
    expect.anything(),
    expect.anything(),
    expect.anything(),
  );

  fireEvent.change(body, { target: { value: withinLimit } });
  await user.click(review);
  await dialog.findByRole("button", { name: "ローカルにコミット" });
  expect(invoke).toHaveBeenCalledWith(
    "gitStagedCommitPreview",
    "session",
    expect.any(String),
    "題\n\n" + withinLimit,
  );
});

it("確定できなかったときは古い承認で再実行せず、一覧を更新して下書きを引き継ぐ", async () => {
  const { invoke, user } = setup(async () => ({
    status: "failed",
    reason: "stale",
  }));
  const { dialog, staged } = await prepare(user);
  await user.type(dialog.getByRole("textbox", { name: "件名" }), "料金を変更");
  await user.click(dialog.getByRole("button", { name: "コミット内容を確認" }));
  await user.click(
    await dialog.findByRole("button", { name: "ローカルにコミット" }),
  );
  expect((await dialog.findByRole("alert")).textContent).toContain(
    "変わりました",
  );
  expect(
    dialog.queryByRole("button", { name: "ローカルにコミット" }),
  ).toBeNull();
  await user.click(dialog.getByRole("button", { name: "一覧を更新して戻る" }));
  await user.click(
    await staged.findByRole("button", { name: "コミットを準備" }),
  );
  expect(
    screen.getByRole<HTMLInputElement>("textbox", { name: "件名" }).value,
  ).toBe("料金を変更");
  expect(
    invoke.mock.calls.filter(([method]) => method === "gitStagedChanges"),
  ).toHaveLength(2);
  expect(
    invoke.mock.calls.filter(([method]) => method === "gitStagedCommit"),
  ).toHaveLength(1);
});

it.each([false, true])(
  "応答が不明なら実行を止め、ブランチの履歴を開く（IPC 切断 %s）",
  async (disconnected) => {
    const { invoke, user, reload } = setup(async () => {
      if (disconnected) throw Error("IPC closed");
      return { status: "unknown", reason: "unconfirmed" };
    });
    const { dialog } = await prepare(user);
    await user.type(
      dialog.getByRole("textbox", { name: "件名" }),
      "料金を変更",
    );
    await user.click(
      dialog.getByRole("button", { name: "コミット内容を確認" }),
    );
    await user.click(
      await dialog.findByRole("button", { name: "ローカルにコミット" }),
    );
    expect((await dialog.findByRole("alert")).textContent).toContain(
      "結果を確認できませんでした",
    );
    expect(
      dialog.queryByRole("button", { name: "ローカルにコミット" }),
    ).toBeNull();

    reload();
    await user.click(
      screen.getByRole("button", { name: "ステージ済みの差分" }),
    );
    const reopened = within(
      screen.getByRole("dialog", { name: "ステージ済みの差分" }),
    );
    await user.click(
      await reopened.findByRole("button", { name: "コミットの結果を確認" }),
    );
    const recovery = within(
      screen.getByRole("dialog", { name: "コミットを準備" }),
    );
    expect(await recovery.findByRole("alert")).toBeDefined();
    expect(
      recovery.getByRole("heading", { name: "コミットの結果を確認" }),
    ).toBeDefined();
    expect(recovery.queryByRole("textbox", { name: "件名" })).toBeNull();
    expect(recovery.getByText(head)).toBeDefined();
    expect(recovery.getByText(tree)).toBeDefined();
    expect(recovery.queryByText("料金を変更")).toBeNull();
    expect(
      recovery.queryByRole("button", { name: "履歴を確認したので一覧を更新" }),
    ).toBeNull();
    expect(
      recovery.queryByRole("button", { name: "コミット内容を確認" }),
    ).toBeNull();
    await user.click(
      recovery.getByRole("button", { name: "コミット履歴を開く" }),
    );
    const history = within(
      screen.getByRole("dialog", { name: "コミット履歴" }),
    );
    expect(await history.findByText(commit)).toBeDefined();
    expect(invoke).toHaveBeenCalledWith(
      "gitCommitHistory",
      "session",
      branch,
      null,
      expect.any(String),
    );
    expect(
      invoke.mock.calls.filter(([method]) => method === "gitStagedCommit"),
    ).toHaveLength(1);
    await user.click(
      within(history.getByRole("banner")).getByRole("button", {
        name: "閉じる",
      }),
    );
    await user.click(
      recovery.getByRole("button", { name: "履歴を確認したので一覧を更新" }),
    );
    expect(invoke).toHaveBeenCalledWith(
      "gitStagedCommitAcknowledge",
      "session",
      request,
      "history",
    );
    expect(screen.queryByRole("dialog", { name: "コミットを準備" })).toBeNull();
    expect(
      await reopened.findByRole("button", { name: "コミットを準備" }),
    ).toBeDefined();
    expect(
      invoke.mock.calls.filter(([method]) => method === "gitStagedCommit"),
    ).toHaveLength(1);
  },
);

it("照合できないときは確定操作を出さず、確認画面を閉じても入力を保持する", async () => {
  const { invoke, user } = setup(undefined, async () => {
    throw Error("index changed after listing");
  });
  const { dialog, staged } = await prepare(user);
  await user.type(dialog.getByRole("textbox", { name: "件名" }), "料金を変更");
  await user.click(dialog.getByRole("button", { name: "コミット内容を確認" }));
  expect((await dialog.findByRole("alert")).textContent).toContain(
    "コミット内容を確認できませんでした",
  );
  expect(
    dialog.queryByRole("button", { name: "ローカルにコミット" }),
  ).toBeNull();
  await user.click(dialog.getByRole("button", { name: "一覧を更新して戻る" }));
  expect(document.activeElement).toBe(
    staged.getByRole("button", { name: "一覧を更新" }),
  );
  await user.click(
    await staged.findByRole("button", { name: "コミットを準備" }),
  );
  expect(
    screen.getByRole<HTMLInputElement>("textbox", { name: "件名" }).value,
  ).toBe("料金を変更");
  expect(
    invoke.mock.calls.filter(([method]) => method === "gitStagedCommit"),
  ).toEqual([]);
});

it("main が復旧記録を保存できなかった場合は件名を保持し、受領の記録を送らない", async () => {
  const { invoke, user } = setup(async () => ({
    status: "failed",
    reason: "recovery-unavailable",
  }));
  const { dialog, staged } = await prepare(user);
  await user.type(dialog.getByRole("textbox", { name: "件名" }), "料金を変更");
  await user.click(dialog.getByRole("button", { name: "コミット内容を確認" }));
  await user.click(
    await dialog.findByRole("button", { name: "ローカルにコミット" }),
  );
  expect((await dialog.findByRole("alert")).textContent).toContain(
    "復旧記録を保存できなかった",
  );
  expect(
    invoke.mock.calls.some(
      ([method]) => method === "gitStagedCommitAcknowledge",
    ),
  ).toBe(false);
  await user.click(dialog.getByRole("button", { name: "一覧を更新して戻る" }));
  await user.click(
    await staged.findByRole("button", { name: "コミットを準備" }),
  );
  expect(
    screen.getByRole<HTMLInputElement>("textbox", { name: "件名" }).value,
  ).toBe("料金を変更");
});

it("コミットが成立した後の片付けエラーを SHA と一緒に表示する", async () => {
  const { invoke, user } = setup(async () => ({
    status: "committed",
    commit,
    cleanupRequired: true,
  }));
  const { dialog } = await prepare(user);
  await user.type(dialog.getByRole("textbox", { name: "件名" }), "料金を変更");
  await user.click(dialog.getByRole("button", { name: "コミット内容を確認" }));
  await user.click(
    await dialog.findByRole("button", { name: "ローカルにコミット" }),
  );
  expect(await dialog.findByText(commit)).toBeDefined();
  expect((await dialog.findByRole("alert")).textContent).toContain(
    "git status",
  );
  expect(
    dialog.getByRole("button", { name: "コミット履歴を開く" }),
  ).toBeDefined();
  expect(
    invoke.mock.calls.filter(([method]) => method === "gitStagedCommit"),
  ).toHaveLength(1);
});

it("確認中に件名を直した場合は内容を照合し直し、新しい承認と入力だけを送る", async () => {
  const newerRequest = "6148e971-a51b-407b-aceb-31d82499b4a0";
  const { invoke, user } = setup(undefined, async (message) => ({
    request: message === "更新後の件名" ? newerRequest : request,
    branch,
    head,
    tree,
    message: message + "\n",
  }));
  const { dialog, staged } = await prepare(user);
  const subjectField = () => dialog.getByRole("textbox", { name: "件名" });
  await user.type(subjectField(), "元の件名");
  await user.click(dialog.getByRole("button", { name: "コミット内容を確認" }));
  expect(await dialog.findByText("元の件名")).toBeDefined();
  const firstList = invoke.mock.calls.find(
    ([method]) => method === "gitStagedChanges",
  )?.[2];
  await user.click(dialog.getByRole("button", { name: "メッセージを編集" }));
  expect(document.activeElement).toBe(subjectField());
  expect(
    dialog.queryByRole("button", { name: "ローカルにコミット" }),
  ).toBeNull();
  await user.clear(subjectField());
  await user.type(subjectField(), "更新後の件名");
  await user.click(dialog.getByRole("button", { name: "コミット内容を確認" }));
  expect(await dialog.findByText("更新後の件名")).toBeDefined();
  const secondList = invoke.mock.calls.filter(
    ([method]) => method === "gitStagedChanges",
  )[1][2];
  expect(firstList).not.toBe(secondList);
  expect(invoke).toHaveBeenCalledWith("gitStagedCancel", "session", firstList);
  await user.click(dialog.getByRole("button", { name: "ローカルにコミット" }));
  expect(await dialog.findByText(commit)).toBeDefined();
  expect(
    invoke.mock.calls.filter(([method]) => method === "gitStagedCommit"),
  ).toEqual([
    ["gitStagedCommit", "session", secondList, newerRequest, "更新後の件名"],
  ]);
  await user.click(dialog.getByRole("button", { name: "差分に戻る" }));
  expect(document.activeElement).toBe(
    staged.getByRole("button", { name: "一覧を更新" }),
  );
});

it("フックが作業先のブランチを変更した場合もコミット ID とコミット先の履歴を開ける", async () => {
  const { invoke, user } = setup(async () => ({
    status: "committed",
    commit,
    branchChanged: true,
  }));
  const { dialog } = await prepare(user);
  await user.type(dialog.getByRole("textbox", { name: "件名" }), "料金を変更");
  await user.click(dialog.getByRole("button", { name: "コミット内容を確認" }));
  await user.click(
    await dialog.findByRole("button", { name: "ローカルにコミット" }),
  );
  expect(await dialog.findByText(commit)).toBeDefined();
  expect((await dialog.findByRole("alert")).textContent).toContain(branch);
  await user.click(dialog.getByRole("button", { name: "コミット履歴を開く" }));
  const history = within(screen.getByRole("dialog", { name: "コミット履歴" }));
  expect(await history.findByText(commit)).toBeDefined();
  expect(invoke).toHaveBeenCalledWith(
    "gitCommitHistory",
    "session",
    branch,
    null,
    expect.any(String),
  );
});

it("確定の応答を表示する画面がなくなったときは、記録を残して次の画面から結果を確認できる", async () => {
  const result = deferred<{ status: "committed"; commit: string }>();
  const { invoke, user, reload } = setup(() => result.promise);
  const { dialog } = await prepare(user);
  await user.type(dialog.getByRole("textbox", { name: "件名" }), "料金を変更");
  await user.click(dialog.getByRole("button", { name: "コミット内容を確認" }));
  await user.click(
    await dialog.findByRole("button", { name: "ローカルにコミット" }),
  );
  expect(await dialog.findByText("コミットしています…")).toBeDefined();
  reload();
  await act(() => result.resolve({ status: "committed", commit }));

  expect(
    invoke.mock.calls.some(
      ([method]) => method === "gitStagedCommitAcknowledge",
    ),
  ).toBe(false);
  await user.click(screen.getByRole("button", { name: "ステージ済みの差分" }));
  const staged = within(
    screen.getByRole("dialog", { name: "ステージ済みの差分" }),
  );
  await user.click(
    await staged.findByRole("button", { name: "コミットの結果を確認" }),
  );
  const recovery = within(
    screen.getByRole("dialog", { name: "コミットを準備" }),
  );
  expect(await recovery.findByText(commit)).toBeDefined();
  expect(
    recovery.queryByRole("button", { name: "ローカルにコミット" }),
  ).toBeNull();
  await user.click(
    recovery.getByRole("button", { name: "コミット履歴を開く" }),
  );
  const history = within(
    await screen.findByRole("dialog", { name: "コミット履歴" }),
  );
  expect(await history.findByText(commit)).toBeDefined();
  await user.click(
    within(history.getByRole("banner")).getByRole("button", { name: "閉じる" }),
  );
  await user.click(
    recovery.getByRole("button", { name: "履歴を確認したので一覧を更新" }),
  );
  expect(invoke).toHaveBeenCalledWith(
    "gitStagedCommitAcknowledge",
    "session",
    request,
    "history",
  );
  expect(
    await staged.findByText("ステージ済みの変更はありません。"),
  ).toBeDefined();
});

it("確定結果を受け取っても復旧記録を解除できなければ次の確定を許さない", async () => {
  const readRecovery = vi
    .fn(async (): Promise<unknown> => ({
      request,
      branch,
      head,
      tree,
      result: { status: "committed", commit },
    }))
    .mockResolvedValueOnce(null)
    .mockRejectedValueOnce(Error("SQLite became unavailable"));
  const { invoke, user } = setup(
    undefined,
    undefined,
    vi.fn(async () => {
      throw Error("Acknowledgement response lost");
    }),
    undefined,
    readRecovery,
  );
  const { dialog, staged } = await prepare(user);
  await user.type(dialog.getByRole("textbox", { name: "件名" }), "料金を変更");
  await user.click(dialog.getByRole("button", { name: "コミット内容を確認" }));
  await user.click(
    await dialog.findByRole("button", { name: "ローカルにコミット" }),
  );
  expect(await dialog.findByText(commit)).toBeDefined();
  expect(
    invoke.mock.calls.some(
      ([method]) => method === "gitStagedCommitAcknowledge",
    ),
  ).toBe(false);
  await user.click(dialog.getByRole("button", { name: "差分に戻る" }));
  expect((await dialog.findByRole("alert")).textContent).toContain(
    "復旧記録を解除できたか確認できませんでした",
  );
  expect(dialog.getByText(commit)).toBeDefined();
  expect(invoke).toHaveBeenCalledWith(
    "gitStagedCommitAcknowledge",
    "session",
    request,
    "result",
  );
  await user.click(dialog.getByRole("button", { name: "差分に戻る" }));
  await user.click(
    await staged.findByRole("button", { name: "コミットの結果を確認" }),
  );
  expect(await screen.findByText(commit)).toBeDefined();
  expect(staged.queryByRole("button", { name: "コミットを準備" })).toBeNull();
});

it("Git の処理中も履歴を閲覧でき、処理終了後に読み直すまで復旧情報を解除できない", async () => {
  const recoveryReady = vi
    .fn(async () => false)
    .mockRejectedValueOnce(Error("Git lock check unavailable"))
    .mockResolvedValueOnce(true);
  const { invoke, user } = setup(
    async () => ({ status: "unknown", reason: "unconfirmed" }),
    undefined,
    undefined,
    recoveryReady,
  );
  const { dialog } = await prepare(user);
  await user.type(dialog.getByRole("textbox", { name: "件名" }), "料金を変更");
  await user.click(dialog.getByRole("button", { name: "コミット内容を確認" }));
  await user.click(
    await dialog.findByRole("button", { name: "ローカルにコミット" }),
  );
  await dialog.findByRole("alert");
  const historyButton = dialog.getByRole("button", {
    name: "コミット履歴を開く",
  });
  await user.click(historyButton);
  let history = within(
    await screen.findByRole("dialog", { name: "コミット履歴" }),
  );
  expect(await history.findByText(commit)).toBeDefined();
  await user.click(
    within(history.getByRole("banner")).getByRole("button", { name: "閉じる" }),
  );
  expect(
    dialog.getByText(/Git の処理が終わったことを確認できません/),
  ).toBeDefined();
  expect(
    dialog.queryByRole("button", { name: "履歴を確認したので一覧を更新" }),
  ).toBeNull();

  await user.click(historyButton);
  history = within(await screen.findByRole("dialog", { name: "コミット履歴" }));
  expect(await history.findByText(commit)).toBeDefined();
  await user.click(
    within(history.getByRole("banner")).getByRole("button", { name: "閉じる" }),
  );
  expect(
    dialog.getByRole("button", { name: "履歴を確認したので一覧を更新" }),
  ).toBeDefined();
  expect(
    invoke.mock.calls.filter(([method]) =>
      ["gitStagedCommitRecoveryReady", "gitCommitHistory"].includes(method),
    ),
  ).toEqual([
    ["gitStagedCommitRecoveryReady", "session"],
    ["gitCommitHistory", "session", branch, null, expect.any(String)],
    ["gitStagedCommitRecoveryReady", "session"],
    ["gitCommitHistory", "session", branch, null, expect.any(String)],
  ]);
});

it("main から復旧記録を取得できないときは差分を表示しても確定の準備を許さない", async () => {
  const readRecovery = vi.fn(async () => {
    throw Error("SQLite unavailable");
  });
  const { invoke, user } = setup(
    undefined,
    undefined,
    undefined,
    undefined,
    readRecovery,
  );
  await user.click(screen.getByRole("button", { name: "ステージ済みの差分" }));
  const staged = within(
    screen.getByRole("dialog", { name: "ステージ済みの差分" }),
  );
  expect(await staged.findByText(head)).toBeDefined();
  await user.click(
    await staged.findByRole("button", { name: "コミットの結果を確認" }),
  );
  expect(
    (
      await within(
        screen.getByRole("dialog", { name: "コミットを準備" }),
      ).findByRole("alert")
    ).textContent,
  ).toContain("復旧記録を取得できません");
  expect(staged.queryByRole("button", { name: "コミットを準備" })).toBeNull();
  expect(
    invoke.mock.calls.some(([method]) => method === "gitStagedCommitPreview"),
  ).toBe(false);
});

it("履歴を読み込んだあとに復旧記録の解除を拒否された場合は、履歴の再確認を求める", async () => {
  const { invoke, user } = setup(
    async () => ({ status: "unknown", reason: "unconfirmed" }),
    undefined,
    vi.fn(async () => false),
  );
  const { dialog, staged } = await prepare(user);
  await user.type(dialog.getByRole("textbox", { name: "件名" }), "料金を変更");
  await user.click(dialog.getByRole("button", { name: "コミット内容を確認" }));
  await user.click(
    await dialog.findByRole("button", { name: "ローカルにコミット" }),
  );
  await user.click(
    await dialog.findByRole("button", { name: "コミット履歴を開く" }),
  );
  const history = within(
    await screen.findByRole("dialog", { name: "コミット履歴" }),
  );
  expect(await history.findByText(commit)).toBeDefined();
  await user.click(
    within(history.getByRole("banner")).getByRole("button", { name: "閉じる" }),
  );
  await user.click(
    dialog.getByRole("button", { name: "履歴を確認したので一覧を更新" }),
  );
  expect(
    await dialog.findByText(/Git の処理が終わったことを確認できません/),
  ).toBeDefined();
  expect(
    dialog.queryByRole("button", { name: "履歴を確認したので一覧を更新" }),
  ).toBeNull();
  expect(staged.queryByRole("button", { name: "コミットを準備" })).toBeNull();
  expect(invoke).toHaveBeenCalledWith(
    "gitStagedCommitAcknowledge",
    "session",
    request,
    "history",
  );
  expect(
    invoke.mock.calls.filter(([method]) => method === "gitStagedCommit"),
  ).toHaveLength(1);
});

it.each([true, false])(
  "解除の応答を失った場合は、記録が消えたことと Git の終了を確認してから戻る（終了 %s）",
  async (gitFinished) => {
    const ready = vi.fn(async () => gitFinished).mockResolvedValueOnce(true);
    const { invoke, user } = setup(
      async () => ({ status: "unknown", reason: "unconfirmed" }),
      undefined,
      undefined,
      ready,
    );
    const reply = invoke.getMockImplementation()!;
    invoke.mockImplementation(async (method, ...args) => {
      const response = await reply(method, ...args);
      if (method === "gitStagedCommitAcknowledge" && response === true)
        throw Error("Acknowledgement response lost");
      return response;
    });

    const { dialog, staged } = await prepare(user);
    await user.type(
      dialog.getByRole("textbox", { name: "件名" }),
      "料金を変更",
    );
    await user.click(
      dialog.getByRole("button", { name: "コミット内容を確認" }),
    );
    await user.click(
      await dialog.findByRole("button", { name: "ローカルにコミット" }),
    );
    await user.click(
      await dialog.findByRole("button", { name: "コミット履歴を開く" }),
    );
    const history = within(
      await screen.findByRole("dialog", { name: "コミット履歴" }),
    );
    expect(await history.findByText(commit)).toBeDefined();
    await user.click(
      within(history.getByRole("banner")).getByRole("button", {
        name: "閉じる",
      }),
    );
    await user.click(
      dialog.getByRole("button", { name: "履歴を確認したので一覧を更新" }),
    );

    const next = gitFinished
      ? await staged.findByRole("button", { name: "コミットを準備" })
      : await dialog.findByText(/Git の処理が終わったことを確認できません/);
    expect(next).toBeDefined();
    expect(
      staged.queryByRole("button", { name: "コミットを準備" }) !== null,
    ).toBe(gitFinished);
    expect(
      screen.queryByRole("button", { name: "履歴を確認したので一覧を更新" }),
    ).toBeNull();
    if (gitFinished) await user.click(next);
    const field = screen.queryByRole<HTMLInputElement>("textbox", {
      name: "件名",
    });
    expect(field?.value).toBe(gitFinished ? "料金を変更" : undefined);
    expect(
      invoke.mock.calls.filter(([method]) => method === "gitStagedCommit"),
    ).toHaveLength(1);
  },
);

it("フックが対象ブランチの名前を変えた場合は現在の HEAD の履歴を見て復旧記録を解除できる", async () => {
  const { invoke, user } = setup(
    async () => ({ status: "unknown", reason: "unconfirmed" }),
    undefined,
    undefined,
    undefined,
    undefined,
    ["refs/heads/moved-by-hook"],
  );
  const { dialog, staged } = await prepare(user);
  await user.type(dialog.getByRole("textbox", { name: "件名" }), "料金を変更");
  await user.click(dialog.getByRole("button", { name: "コミット内容を確認" }));
  await user.click(
    await dialog.findByRole("button", { name: "ローカルにコミット" }),
  );
  await user.click(
    await dialog.findByRole("button", { name: "コミット履歴を開く" }),
  );
  const history = within(
    await screen.findByRole("dialog", { name: "コミット履歴" }),
  );
  expect(await history.findByText(commit)).toBeDefined();
  expect(history.getByText(/元のブランチが見つからないため/)).toBeDefined();
  expect(
    history.getByRole<HTMLSelectElement>("combobox", { name: "履歴の起点" })
      .value,
  ).toBe("HEAD");
  expect(invoke).toHaveBeenCalledWith(
    "gitCommitHistory",
    "session",
    "HEAD",
    null,
    expect.any(String),
  );
  await user.click(
    within(history.getByRole("banner")).getByRole("button", { name: "閉じる" }),
  );
  await user.click(
    dialog.getByRole("button", { name: "履歴を確認したので一覧を更新" }),
  );
  expect(invoke).toHaveBeenCalledWith(
    "gitStagedCommitAcknowledge",
    "session",
    request,
    "history",
  );
  expect(
    await staged.findByRole("button", { name: "コミットを準備" }),
  ).toBeDefined();
});

it.each([{ refs: [branch] }, { refs: "unavailable" }] as const)(
  "元ブランチの消失を確認できない場合は、別の履歴を確認しても解除できない（参照 %j）",
  async ({ refs }) => {
    const { invoke, user } = setup(
      async () => ({ status: "unknown", reason: "unconfirmed" }),
      undefined,
      undefined,
      undefined,
      undefined,
      refs === "unavailable" ? refs : [...refs],
    );
    const { dialog } = await prepare(user);
    await user.type(
      dialog.getByRole("textbox", { name: "件名" }),
      "料金を変更",
    );
    await user.click(
      dialog.getByRole("button", { name: "コミット内容を確認" }),
    );
    await user.click(
      await dialog.findByRole("button", { name: "ローカルにコミット" }),
    );
    await user.click(
      await dialog.findByRole("button", { name: "コミット履歴を開く" }),
    );
    const history = within(
      await screen.findByRole("dialog", { name: "コミット履歴" }),
    );
    expect(await history.findByText(commit)).toBeDefined();
    await user.selectOptions(
      history.getByRole("combobox", { name: "履歴の起点" }),
      "HEAD",
    );
    await user.click(history.getByRole("button", { name: "履歴を読み込む" }));
    expect(await history.findByText(commit)).toBeDefined();
    await user.click(
      within(history.getByRole("banner")).getByRole("button", {
        name: "閉じる",
      }),
    );
    expect(
      dialog.queryByRole("button", { name: "履歴を確認したので一覧を更新" }),
    ).toBeNull();
    expect(
      invoke.mock.calls.some(
        ([method]) => method === "gitStagedCommitAcknowledge",
      ),
    ).toBe(false);
  },
);
