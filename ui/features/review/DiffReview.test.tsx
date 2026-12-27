// @vitest-environment jsdom
import { z } from "zod";
import { evaluateQuint } from "../../../specs/quintCli.ts";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { afterEach, expect, it, vi } from "vitest";
import { deferred } from "../../../test/deferred.ts";
import { DiffReview } from "./DiffReview.tsx";

const monaco = vi.hoisted(() => {
  const createModel = vi.fn((text: string) => ({
    dispose: vi.fn(),
    getValue: () => text,
    getValueLength: () => text.length,
    getLineMaxColumn: () => text.length + 1,
    getValueInRange: () => text,
  }));
  type TextModel = ReturnType<typeof createModel>;
  function makePane() {
    const initialSelection = {
      startLineNumber: 1,
      startColumn: 1,
      endLineNumber: 1,
      endColumn: 2,
    };
    let selection: typeof initialSelection | null = initialSelection;
    let model: TextModel | undefined;
    let comment: (() => void) | undefined;
    let focused: (() => void) | undefined;
    return {
      getModel: () => model,
      setModel: (next?: TextModel) => {
        model = next;
        selection = initialSelection;
      },
      getSelection: () => selection,
      setSelection: (range: typeof initialSelection | null) => {
        selection = range;
      },
      revealLineInCenter: vi.fn(),
      onDidFocusEditorText: vi.fn((onFocus: () => void) => {
        focused = onFocus;
        return {
          dispose: vi.fn(() => {
            focused = undefined;
          }),
        };
      }),
      focus: vi.fn(() => focused?.()),
      addAction: vi.fn(({ run }: { run: () => void }) => {
        comment = run;
        return {
          dispose: vi.fn(() => {
            comment = undefined;
          }),
        };
      }),
      comment: () => comment?.(),
    };
  }
  const originalPane = makePane(),
    modifiedPane = makePane();
  type Comparison = { original: TextModel; modified: TextModel };
  const view = {
    getOriginalEditor: () => originalPane,
    getModifiedEditor: () => modifiedPane,
    updateOptions: vi.fn(),
    onDidUpdateDiff: vi.fn(() => ({ dispose: vi.fn() })),
    createViewModel: vi.fn((comparison: Comparison) => ({
      ...comparison,
      dispose: vi.fn(),
    })),
    setModel: (comparison: Comparison | null) => {
      originalPane.setModel(comparison?.original);
      modifiedPane.setModel(comparison?.modified);
    },
    getLineChanges: vi.fn(
      (): { modifiedStartLineNumber: number }[] | null => null,
    ),
    goToDiff: vi.fn(),
    dispose: vi.fn(),
  };
  return {
    view,
    originalPane,
    modifiedPane,
    editor: { createDiffEditor: vi.fn(() => view), createModel },
  };
});
vi.mock("../editor/monaco.ts", () => ({
  language: () => "plaintext",
  options: {},
}));
vi.mock("../editor/languages.ts", () => ({
  reviewLanguage: () => "plaintext",
}));
vi.mock("monaco-editor/editor/editor.api.js", () => ({
  KeyMod: { Alt: 1 },
  KeyCode: { KeyC: 2 },
  editor: monaco.editor,
}));
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
  localStorage.clear();
});
it("表示した変更前の行をクリックし直さずに次のコメントを追加できる", async () => {
  const user = userEvent.setup();
  const onComment = vi.fn();
  render(
    <DiffReview
      path="foo.ts"
      revisionKey="a"
      split
      before="removed"
      after="added"
      anchor={{ side: "old", start: 5, end: 7 }}
      onComment={onComment}
    />,
  );
  act(() => {
    monaco.originalPane.comment();
  });
  const field = screen.getByRole("textbox", { name: /変更前 · L5–7 removed/ });
  await user.type(field, "残してください");
  await user.click(screen.getByRole("button", { name: "コメントを追加" }));
  expect(onComment).toHaveBeenCalledWith(
    "old",
    5,
    7,
    "removed",
    "残してください",
  );
});

it("セッション間でMonacoを再利用しても選択範囲、送信待ちのコメント、コールバックは共有しない", async () => {
  const user = userEvent.setup();
  const firstSubmission = deferred<void>();
  const firstComment = vi.fn(() => firstSubmission.promise);
  const secondComment = vi.fn();
  const latestComment = vi.fn();
  const common = { path: "foo.ts", before: "removed", split: true };
  const { rerender, unmount } = render(
    <DiffReview
      {...common}
      after="one"
      revisionKey="first"
      anchor={{ side: "old", start: 5, end: 7 }}
      onComment={firstComment}
    />,
  );
  act(() => monaco.originalPane.comment());
  await user.type(screen.getByRole("textbox"), "first comment");
  await user.click(screen.getByRole("button", { name: "コメントを追加" }));
  expect(firstComment).toHaveBeenCalledWith(
    "old",
    5,
    7,
    "removed",
    "first comment",
  );
  rerender(
    <DiffReview
      {...common}
      after="two"
      revisionKey="second"
      onComment={secondComment}
    />,
  );
  expect(screen.queryByRole("textbox")).toBeNull();
  const { view, editor, originalPane, modifiedPane } = monaco;
  const firstComparison = view.createViewModel.mock.results[0].value;
  expect(firstComparison.dispose).toHaveBeenCalledOnce();
  expect(firstComparison.original.dispose).toHaveBeenCalledOnce();
  expect(firstComparison.modified.dispose).toHaveBeenCalledOnce();
  for (const pane of [originalPane, modifiedPane]) {
    expect(
      pane.onDidFocusEditorText.mock.results[0].value.dispose,
    ).toHaveBeenCalledOnce();
    expect(pane.addAction).toHaveBeenCalledOnce();
  }
  for (const listener of view.onDidUpdateDiff.mock.results.slice(0, 2)) {
    expect(listener.value.dispose).toHaveBeenCalledOnce();
  }
  rerender(
    <DiffReview
      {...common}
      after="two"
      revisionKey="second"
      onComment={latestComment}
    />,
  );
  act(() => modifiedPane.comment());
  const secondDraft = screen.getByRole("textbox", { name: /変更後 · L1 two/ });
  await user.type(secondDraft, "second comment");
  await act(async () => {
    firstSubmission.resolve();
    await firstSubmission.promise;
  });
  expect(screen.getByRole("textbox")).toBe(secondDraft);
  await user.click(screen.getByRole("button", { name: "コメントを追加" }));
  expect(secondComment).not.toHaveBeenCalled();
  expect(latestComment).toHaveBeenCalledWith(
    "new",
    1,
    1,
    "two",
    "second comment",
  );
  expect(editor.createDiffEditor).toHaveBeenCalledOnce();
  expect(view.createViewModel).toHaveBeenCalledTimes(2);
  expect(view.dispose).not.toHaveBeenCalled();
  unmount();
  for (const pane of [originalPane, modifiedPane]) {
    expect(pane.addAction.mock.results[0].value.dispose).toHaveBeenCalledOnce();
  }
  expect(view.dispose).toHaveBeenCalledOnce();
  for (const model of editor.createModel.mock.results)
    expect(model.value.dispose).toHaveBeenCalledOnce();
  for (const comparison of view.createViewModel.mock.results)
    expect(comparison.value.dispose).toHaveBeenCalledOnce();
});

it("差分が同一でも元のセッションに戻ったときだけ下書きを復元する", async () => {
  const user = userEvent.setup();
  const identical = {
    path: "same.ts",
    before: "one",
    after: "two",
    split: true,
    onComment: vi.fn(),
  };
  const { rerender } = render(<DiffReview {...identical} revisionKey="a" />);
  act(() => monaco.modifiedPane.comment());
  await user.type(screen.getByRole("textbox"), "my draft");
  rerender(<DiffReview {...identical} revisionKey="b" />);
  expect(screen.queryByRole("textbox")).toBeNull();
  rerender(<DiffReview {...identical} revisionKey="a" />);
  expect(screen.getByDisplayValue("my draft")).toBe(
    screen.getByRole("textbox"),
  );
  expect(monaco.editor.createDiffEditor).toHaveBeenCalledOnce();
  expect(monaco.view.createViewModel).toHaveBeenCalledTimes(3);
});

const flag = z.boolean();
const registrations = z
  .array(z.tuple([flag, flag, flag, flag, flag]))
  .length(6)
  .parse(
    JSON.parse(
      evaluateQuint("specs/Submission.qnt::Submission", [
        "commentCases(false)",
      ]),
    ),
  );
it.each(registrations)(
  "登録中の再送と受領後の下書きを検査する（比較の往復=%s、再編集=%s、成功=%s）",
  async (returned, edited, success, duplicate, clear) => {
    const user = userEvent.setup();
    const submission = deferred<void>();
    const onComment = vi.fn(async () => {
      await submission.promise;
      if (!success) throw Error("登録失敗");
    });
    const props = {
      path: "file.ts",
      before: "one",
      after: "two",
      split: true,
      onComment,
    };
    const first = <DiffReview {...props} revisionKey="first" />;
    const { rerender } = render(first);
    act(() => monaco.modifiedPane.comment());
    await user.type(screen.getByRole("textbox"), "確認");
    const submit = () =>
      screen.getByRole<HTMLButtonElement>("button", { name: "コメントを追加" });
    await user.click(submit());
    if (returned) {
      rerender(<DiffReview {...props} revisionKey="second" />);
      rerender(first);
    }
    if (edited) {
      await user.clear(screen.getByRole("textbox"));
      await user.type(screen.getByRole("textbox"), "確認");
    }
    await user.click(submit());
    await user.keyboard("{Control>}{Enter}{/Control}");
    await act(async () => submission.resolve());
    expect(duplicate).toBe(false);
    expect(onComment).toHaveBeenCalledOnce();
    const field = screen.queryByRole<HTMLTextAreaElement>("textbox");
    const button = screen.queryByRole<HTMLButtonElement>("button", {
      name: "コメントを追加",
    });
    expect(field?.value).toBe(clear ? undefined : "確認");
    expect(button?.disabled).toBe(clear ? undefined : false);
    expect(localStorage.getItem("grove.note.first") === null).toBe(clear);
    expect(screen.queryByRole("alert")?.textContent).toBe(
      success ? undefined : "Error: 登録失敗",
    );
  },
);

it("元のセッションに戻ってから以前の送信が完了しても新しい下書きを残す", async () => {
  const user = userEvent.setup();
  const submission = deferred<void>();
  const props = {
    path: "same.ts",
    before: "one",
    after: "two",
    split: true,
    onComment: () => submission.promise,
  };
  const first = <DiffReview {...props} revisionKey="first" />;
  const second = <DiffReview {...props} revisionKey="second" />;
  const { rerender } = render(first);
  act(() => monaco.modifiedPane.comment());
  await user.type(screen.getByRole("textbox"), "earlier");
  await user.click(screen.getByRole("button", { name: "コメントを追加" }));
  rerender(second);
  rerender(first);
  const draft = screen.getByRole("textbox");
  await user.clear(draft);
  await user.type(draft, "updated");
  await act(async () => {
    submission.resolve();
    await submission.promise;
  });
  rerender(second);
  rerender(first);
  expect(screen.getByDisplayValue("updated")).toBe(screen.getByRole("textbox"));
});

const largeReview = {
  session: "alpha",
  path: "generated.ts",
  revisionKey: "alpha/base/target/generated.ts",
  before: "const answer = 0;\n".repeat(60_000),
  after: "const answer = 1;",
  split: true,
};

it("読み込み中は比較を切り離し、完成して内容が変わらないモデルだけを再利用する", async () => {
  const user = userEvent.setup();
  const firstComment = vi.fn();
  const reopenedComment = vi.fn();
  const { view, editor, originalPane, modifiedPane } = monaco;
  view.getLineChanges.mockReturnValueOnce([{ modifiedStartLineNumber: 3 }]);
  const { rerender, unmount } = render(
    <DiffReview {...largeReview} onComment={firstComment} />,
  );
  const comparison = view.createViewModel.mock.results[0].value;
  rerender(<DiffReview session="alpha" loading />);
  expect(screen.getByRole("status")).toBeTruthy();
  expect(modifiedPane.getModel()).toBeUndefined();
  act(() => modifiedPane.comment());
  expect(screen.queryByRole("textbox")).toBeNull();
  expect(comparison.dispose).not.toHaveBeenCalled();
  rerender(
    <DiffReview
      session="alpha"
      path="index.ts"
      before="a"
      after="b"
      revisionKey="other"
      split
    />,
  );
  rerender(<DiffReview session="alpha" loading />);
  view.getLineChanges.mockReturnValueOnce([{ modifiedStartLineNumber: 3 }]);
  rerender(
    <DiffReview {...largeReview} onComment={reopenedComment} split={false} />,
  );
  expect(editor.createDiffEditor).toHaveBeenCalledOnce();
  expect(view.createViewModel).toHaveBeenCalledTimes(2);
  expect(modifiedPane.getModel()).toBe(comparison.modified);
  expect(originalPane.getModel()?.getValue()).toBe(largeReview.before);
  expect(modifiedPane.getModel()?.getValue()).toBe(largeReview.after);
  expect(modifiedPane.revealLineInCenter).toHaveBeenCalledTimes(2);
  act(() => modifiedPane.comment());
  await user.type(
    screen.getByRole("textbox", { name: /変更後 · L1 const answer = 1/ }),
    "統合表示で確認",
  );
  await user.click(screen.getByRole("button", { name: "コメントを追加" }));
  expect(reopenedComment).toHaveBeenCalledExactlyOnceWith(
    "new",
    1,
    1,
    largeReview.after,
    "統合表示で確認",
  );
  expect(firstComment).not.toHaveBeenCalled();
  unmount();
  expect(comparison.dispose).toHaveBeenCalledOnce();
  expect(comparison.modified.dispose).toHaveBeenCalledOnce();
  expect(comparison.original.dispose).toHaveBeenCalledOnce();
});

it("別セッションの比較、本文が変わった比較、処理中の比較は再利用しない", async () => {
  const user = userEvent.setup();
  const originalComment = vi.fn();
  const latestComment = vi.fn();
  const { view, originalPane, modifiedPane } = monaco;
  const { rerender, unmount } = render(
    <DiffReview {...largeReview} onComment={originalComment} />,
  );
  const first = view.createViewModel.mock.results[0].value;
  rerender(<DiffReview loading session="alpha" />);
  expect(first.dispose).toHaveBeenCalledOnce();
  view.getLineChanges.mockReturnValueOnce([{ modifiedStartLineNumber: 3 }]);
  rerender(<DiffReview {...largeReview} />);
  const second = view.createViewModel.mock.results[1].value;
  rerender(<DiffReview loading session="alpha" />);
  expect(second.dispose).not.toHaveBeenCalled();
  view.getLineChanges.mockReturnValueOnce([{ modifiedStartLineNumber: 8 }]);
  rerender(<DiffReview {...largeReview} after="replaced" />);
  expect(view.createViewModel).toHaveBeenCalledTimes(3);
  rerender(<DiffReview loading session="bravo" />);
  expect(second.dispose).toHaveBeenCalledOnce();
  const replacement = view.createViewModel.mock.results[2].value;
  expect(replacement.dispose).toHaveBeenCalledOnce();
  const latest = {
    ...largeReview,
    session: "bravo",
    before: "bravo base",
    after: "bravo change",
  };
  rerender(<DiffReview {...latest} onComment={latestComment} />);
  expect(originalPane.getModel()?.getValue()).toBe(latest.before);
  expect(modifiedPane.getModel()?.getValue()).toBe(latest.after);
  act(() => {
    originalPane.focus();
    originalPane.comment();
  });
  await user.type(
    screen.getByRole("textbox", { name: /変更前 · L1 bravo base/ }),
    "変更前を確認",
  );
  await user.click(screen.getByRole("button", { name: "コメントを追加" }));
  act(() => {
    modifiedPane.focus();
    modifiedPane.comment();
  });
  await user.type(
    screen.getByRole("textbox", { name: /変更後 · L1 bravo change/ }),
    "変更後を確認",
  );
  await user.click(screen.getByRole("button", { name: "コメントを追加" }));
  expect(latestComment.mock.calls).toEqual([
    ["old", 1, 1, latest.before, "変更前を確認"],
    ["new", 1, 1, latest.after, "変更後を確認"],
  ]);
  expect(originalComment).not.toHaveBeenCalled();
  unmount();
  expect(replacement.dispose).toHaveBeenCalledOnce();
});

it("容量上限を超える比較に戻ると両側の本文を新しいモデルに表示する", () => {
  const { view, originalPane, modifiedPane } = monaco;
  view.getLineChanges.mockReturnValueOnce([{ modifiedStartLineNumber: 3 }]);
  const oversized = { ...largeReview, before: "x".repeat(5_000_000) };
  const { rerender } = render(<DiffReview {...oversized} />);
  rerender(<DiffReview loading session="alpha" />);
  const initial = view.createViewModel.mock.results[0].value;
  expect(initial.dispose).toHaveBeenCalledOnce();
  rerender(<DiffReview {...oversized} />);
  expect(view.createViewModel).toHaveBeenCalledTimes(2);
  expect(originalPane.getModel()).not.toBe(initial.original);
  expect(modifiedPane.getModel()).not.toBe(initial.modified);
  expect(originalPane.getModel()?.getValue()).toBe(oversized.before);
  expect(modifiedPane.getModel()?.getValue()).toBe(oversized.after);
});

it("閲覧専用の差分では削除行を選んでもレビュー操作の案内を表示しない", () => {
  const props = {
    path: "rules.txt",
    revisionKey: "saved",
    split: false,
    before: "base rule",
    after: "saved rule",
  };
  const { container, rerender } = render(<DiffReview {...props} />);
  const deletedLine = document.createElement("div");
  deletedLine.className = "line-delete";
  container.querySelector(".gc-host")!.append(deletedLine);

  fireEvent.pointerDown(deletedLine);
  expect(screen.queryByRole("alert")).toBeNull();
  act(() => monaco.modifiedPane.comment());
  expect(screen.queryByRole("textbox")).toBeNull();

  rerender(<DiffReview {...props} onComment={vi.fn()} />);
  fireEvent.pointerDown(deletedLine);
  expect(screen.getByRole("alert").textContent).toContain(
    "左右表示に切り替えて",
  );
});

const originComparison = {
  path: "current.ts",
  revisionKey: "current",
  session: "review",
  split: true,
  before: "original",
  after: "replacement",
  originContext: {
    oldPath: "original.ts",
    base: "base",
    target: "target",
    head: "head",
  },
};

it("選んだ改名前の行からコミットへたどり、失敗した差分は再試行でき、閉じたら変更前ペインへ戻る", async () => {
  const user = userEvent.setup();
  const pendingOrigin = deferred<unknown>();
  const pendingPatch = deferred<unknown>();
  const invoke = vi
    .fn()
    .mockReturnValueOnce(pendingOrigin.promise)
    .mockRejectedValueOnce(Error("Failed to read patch"))
    .mockReturnValueOnce(pendingPatch.promise);
  vi.stubGlobal("grove", { invoke });
  render(<DiffReview {...originComparison} />);
  act(() => monaco.originalPane.focus());
  await user.click(screen.getByRole("button", { name: "行の由来" }));
  const origin = within(screen.getByRole("region", { name: "行の由来" }));
  expect(origin.getByText("original.ts:1")).toBeTruthy();
  expect(origin.getByText("履歴を調べています…")).toBeTruthy();
  expect(invoke).toHaveBeenCalledExactlyOnceWith("lineOrigin", "review", {
    ...originComparison.originContext,
    path: "current.ts",
    side: "old",
    line: 1,
    code: "original",
  });
  await act(async () =>
    pendingOrigin.resolve({
      kind: "commit",
      commit: "historical-commit",
      subject: "設定を追加",
      path: "older.ts",
      line: 5,
      author: "Author",
      authoredAt: Date.UTC(2026, 11, 26, 3),
    }),
  );
  expect(origin.getByText("設定を追加")).toBeTruthy();
  expect(origin.getByText("older.ts:5")).toBeTruthy();
  expect(origin.getByText("Author")).toBeTruthy();
  expect(origin.getByRole("time").getAttribute("datetime")).toBe(
    "2026-12-26T03:00:00.000Z",
  );
  const show = () =>
    origin.getByRole("button", { name: "コミットの差分を表示" });
  const hide = () =>
    origin.getByRole("button", { name: "コミットの差分を隠す" });
  await user.click(show());
  expect((await origin.findByRole("alert")).textContent).toBe(
    "コミットの差分を読み込めませんでした。",
  );
  await user.click(hide());
  await user.click(show());
  expect(origin.getByText("差分を読み込んでいます…")).toBeTruthy();
  expect(invoke).toHaveBeenLastCalledWith(
    "commitOriginPatch",
    "review",
    "historical-commit",
  );
  await act(async () =>
    pendingPatch.resolve({
      parent: "first-parent",
      truncated: true,
      text: "+hello",
    }),
  );
  expect(origin.getByText("first-parent")).toBeTruthy();
  expect(
    origin.getByText("大きい差分のため先頭だけを表示しています。"),
  ).toBeTruthy();
  expect(origin.getByLabelText("コミットの差分").textContent).toBe("+hello");
  await user.click(hide());
  expect(origin.queryByLabelText("コミットの差分")).toBeNull();
  await user.click(show());
  expect(origin.getByLabelText("コミットの差分").textContent).toBe("+hello");
  expect(invoke).toHaveBeenCalledTimes(3);

  await user.click(origin.getByRole("button", { name: "閉じる" }));
  expect(screen.queryByRole("region", { name: "行の由来" })).toBeNull();
  expect(monaco.originalPane.focus).toHaveBeenCalledTimes(2);
  expect(monaco.modifiedPane.focus).not.toHaveBeenCalled();
});

it("変更箇所の移動後に変更後の行を照会し、HEAD 更新後は古い応答を表示しない", async () => {
  const user = userEvent.setup();
  const previousOrigin = deferred<unknown>();
  const invoke = vi
    .fn()
    .mockReturnValueOnce(previousOrigin.promise)
    .mockRejectedValueOnce(Error("Git history disappeared"))
    .mockResolvedValueOnce({
      kind: "commit",
      commit: "current-tip",
      subject: "",
      path: "current.ts",
      line: 1,
      author: "",
    })
    .mockResolvedValueOnce({ text: "", truncated: false });
  vi.stubGlobal("grove", { invoke });
  const { rerender } = render(<DiffReview {...originComparison} />);
  await user.click(screen.getByRole("button", { name: "前の変更箇所" }));
  await user.click(screen.getByRole("button", { name: "次の変更箇所" }));
  expect(monaco.view.goToDiff.mock.calls).toEqual([["previous"], ["next"]]);
  const inspect = () =>
    user.click(screen.getByRole("button", { name: "行の由来" }));
  await inspect();
  expect(invoke).toHaveBeenLastCalledWith("lineOrigin", "review", {
    ...originComparison.originContext,
    path: "current.ts",
    side: "new",
    line: 1,
    code: "replacement",
  });
  rerender(
    <DiffReview
      {...originComparison}
      originContext={{ ...originComparison.originContext, head: "new-head" }}
    />,
  );
  expect(screen.queryByRole("region", { name: "行の由来" })).toBeNull();
  await act(async () =>
    previousOrigin.resolve({
      kind: "commit",
      commit: "stale-tip",
      subject: "古いコミット",
    }),
  );
  expect(screen.queryByText("古いコミット")).toBeNull();

  await inspect();
  expect((await screen.findByRole("alert")).textContent).toBe(
    "行の由来を読み込めませんでした。",
  );
  await inspect();
  expect(await screen.findByText("件名なし")).toBeTruthy();
  expect(screen.queryByRole("time")).toBeNull();
  await user.click(
    screen.getByRole("button", { name: "コミットの差分を表示" }),
  );
  expect(await screen.findByText("コミットに差分がありません。")).toBeTruthy();
  await user.click(screen.getByRole("button", { name: "閉じる" }));
  expect(monaco.modifiedPane.focus).toHaveBeenCalledTimes(3);
});

it("選択なしと複数行、統合表示の削除行からは履歴を照会しない", async () => {
  const user = userEvent.setup();
  const invoke = vi.fn().mockResolvedValue({ kind: "uncommitted" });
  vi.stubGlobal("grove", { invoke });
  const { container, rerender } = render(<DiffReview {...originComparison} />);
  const inspect = () =>
    user.click(screen.getByRole("button", { name: "行の由来" }));
  act(() => monaco.modifiedPane.setSelection(null));
  await inspect();
  expect(screen.getByRole("alert").textContent).toBe(
    "内容がある側の行を選択してください。",
  );
  act(() =>
    monaco.modifiedPane.setSelection({
      startLineNumber: 1,
      endLineNumber: 2,
      startColumn: 1,
      endColumn: 2,
    }),
  );
  await inspect();
  expect(screen.getByRole("alert").textContent).toBe(
    "由来を調べる行を1行選んでください。",
  );
  rerender(<DiffReview {...originComparison} split={false} />);
  expect(screen.queryByRole("alert")).toBeNull();
  const deletedLine = document.createElement("div");
  deletedLine.className = "line-delete";
  container.querySelector(".gc-host")!.append(deletedLine);
  fireEvent.pointerDown(deletedLine);
  const deletedLineNotice = screen.getByRole("alert");
  expect(deletedLineNotice.textContent).toBe(
    "削除した行は左右表示に切り替えて、変更前のペインから選択してください。",
  );
  await inspect();
  expect(screen.getByRole("alert")).toBe(deletedLineNotice);
  expect(invoke).not.toHaveBeenCalled();

  rerender(<DiffReview {...originComparison} split />);
  act(() =>
    monaco.modifiedPane.setSelection({
      startLineNumber: 1,
      endLineNumber: 2,
      startColumn: 1,
      endColumn: 1,
    }),
  );
  await inspect();
  expect(
    await screen.findByText("この行には未コミットの変更が含まれています。"),
  ).toBeTruthy();
  expect(invoke).toHaveBeenCalledExactlyOnceWith("lineOrigin", "review", {
    ...originComparison.originContext,
    side: "new",
    path: "current.ts",
    code: "replacement",
    line: 1,
  });
});

it("削除ファイルでは末尾改行がないことを表示し、変更前の本文をコメントの対象にする", async () => {
  const user = userEvent.setup();
  const onComment = vi.fn();
  render(
    <DiffReview
      {...originComparison}
      before="old rule"
      after=""
      onComment={onComment}
    />,
  );
  expect(screen.getByText("末尾改行なし · 変更前")).toBeTruthy();
  await user.click(screen.getByRole("button", { name: /コメント Alt/ }));
  await user.type(
    screen.getByRole("textbox", { name: /変更前 · L1 old rule/ }),
    "削除の理由を確認",
  );
  await user.click(screen.getByRole("button", { name: "コメントを追加" }));
  expect(onComment).toHaveBeenCalledExactlyOnceWith(
    "old",
    1,
    1,
    "old rule",
    "削除の理由を確認",
  );
});

it("本文に差がなくてもファイルモードの変更だけを表示する", () => {
  const text = "echo ready\n";
  monaco.view.getLineChanges.mockReturnValueOnce([]);
  render(
    <DiffReview
      {...originComparison}
      before={text}
      after={text}
      modeChange={{ before: "100644", after: "100755" }}
    />,
  );
  expect(screen.getByText("モード 100644 → 100755")).toBeTruthy();
  expect(screen.getByText("変更 0 か所")).toBeTruthy();
  expect(screen.queryByText(/末尾改行なし/)).toBeNull();
});
