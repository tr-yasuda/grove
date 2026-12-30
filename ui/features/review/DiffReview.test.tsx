// @vitest-environment jsdom
import { createHash, webcrypto } from "node:crypto";
import { z } from "zod";
import { evaluateQuint } from "../../../specs/quintCli.ts";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { afterEach, expect, it, vi } from "vitest";
import { deferred } from "../../../test/deferred.ts";
import { DiffReview } from "./DiffReview.tsx";
import { ReviewPractice } from "./ReviewPractice.tsx";

const monaco = vi.hoisted(() => {
  const createModel = vi.fn((text: string, language: string) => ({
    dispose: vi.fn(),
    getLanguageId: () => language,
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
      onDidChangeCursorSelection: vi.fn(() => ({ dispose: vi.fn() })),
      focus: vi.fn(() => focused?.()),
      createDecorationsCollection: vi.fn(() => ({
        set: vi.fn(),
        clear: vi.fn(),
      })),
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
  const diffListeners = new Set<() => void>();
  type Comparison = { original: TextModel; modified: TextModel };
  const view = {
    getOriginalEditor: () => originalPane,
    getModifiedEditor: () => modifiedPane,
    updateOptions: vi.fn(),
    onDidUpdateDiff: vi.fn((listener: () => void) => {
      diffListeners.add(listener);
      return { dispose: vi.fn(() => diffListeners.delete(listener)) };
    }),
    emitDiffUpdate: () => {
      for (const listener of diffListeners) listener();
    },
    createViewModel: vi.fn((comparison: Comparison) => ({
      ...comparison,
      dispose: vi.fn(),
    })),
    setModel: (comparison: Comparison | null) => {
      originalPane.setModel(comparison?.original);
      modifiedPane.setModel(comparison?.modified);
    },
    getLineChanges: vi.fn(
      ():
        | {
            modifiedStartLineNumber: number;
            modifiedEndLineNumber?: number;
          }[]
        | null => null,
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
  language: (path: string) =>
    path.endsWith(".js") ? "javascript" : "plaintext",
  options: {},
}));
vi.mock("../editor/languages.ts", () => ({
  reviewLanguage: (language: string) =>
    language === "javascript" ? "grove-js" : language,
}));
vi.mock("../editor/textMate/highlighting.ts", () => ({
  attachTextMateHighlighting: vi.fn(),
}));
vi.mock("monaco-editor/editor/editor.api.js", () => ({
  KeyMod: { Alt: 1 },
  KeyCode: { KeyC: 2 },
  editor: monaco.editor,
}));
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  monaco.view.getLineChanges.mockReset();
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
  expect(
    modifiedPane.onDidChangeCursorSelection.mock.results[0].value.dispose,
  ).toHaveBeenCalledOnce();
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

const coverageTitle = "追加行のカバレッジ";
const coverageComparison = {
  path: "src/rate.ts",
  session: "billing",
  revisionKey: "billing/working/rate.ts",
  coverageTarget: "working-tree",
  split: true,
  before: "export const oldRate = 0;\n/* unchanged */\n",
  after:
    "export const rate = 10;\r\nexport type Currency = 'JPY';\r\nexport const regional = 8;\r\nexport function quote() { return rate; }\r\n/* unchanged */\r\n",
};
const addedCoverageLines = [
  {
    modifiedStartLineNumber: 1,
    modifiedEndLineNumber: 4,
  },
];
const measuredCoverage = {
  kind: "measured",
  path: coverageComparison.path,
  absolutePath: "/trees/billing/src/rate.ts",
};
const coverageReport = [
  "SF:/trees/billing/src/rate.ts",
  "DA:1,2",
  "DA:3,0",
  "DA:4,1",
  "DA:5,0",
  "end_of_record",
  "SF:unrelated/rate.ts",
  "DA:3,4",
  "end_of_record",
].join("\n");
const coverageResult = { ...measuredCoverage, report: coverageReport };
const coverageLaunch = () =>
  screen.getByRole("button", { name: coverageTitle });
const coveragePanel = () =>
  within(screen.getByRole("region", { name: coverageTitle }));
const measureCoverage = () =>
  coveragePanel().getByRole("button", { name: "Vitest で計測する" });
const stopCoverage = () =>
  coveragePanel().getByRole<HTMLButtonElement>("button", {
    name: "計測を停止",
  });

async function openCoverage(invoke: ReturnType<typeof vi.fn>) {
  monaco.view.getLineChanges.mockReturnValue(addedCoverageLines);
  vi.stubGlobal("grove", { invoke });
  vi.stubGlobal("crypto", webcrypto);
  const user = userEvent.setup();
  const view = render(<DiffReview {...coverageComparison} />);
  await user.click(coverageLaunch());
  return { user, view };
}

it("計測できる作業ツリーの追加行があると分かった時だけボタンを表示する", () => {
  const { rerender } = render(<DiffReview {...coverageComparison} />);
  expect(screen.queryByRole("button", { name: coverageTitle })).toBeNull();
  monaco.view.getLineChanges.mockReturnValue(addedCoverageLines);
  act(() => monaco.view.emitDiffUpdate());
  expect(coverageLaunch().getAttribute("aria-expanded")).toBe("false");
  expect(coverageLaunch().hasAttribute("aria-controls")).toBe(false);
  rerender(<DiffReview {...coverageComparison} path="src/rate.properties" />);
  expect(screen.queryByRole("button", { name: coverageTitle })).toBeNull();
  rerender(<DiffReview {...coverageComparison} coverageTarget={undefined} />);
  expect(screen.queryByRole("button", { name: coverageTitle })).toBeNull();
  monaco.view.getLineChanges.mockReturnValue([
    { modifiedStartLineNumber: 1, modifiedEndLineNumber: 0 },
  ]);
  rerender(<DiffReview {...coverageComparison} after="" />);
  expect(screen.queryByRole("button", { name: coverageTitle })).toBeNull();
});

it("表示した本文の版で一度だけ計測し、差分の追加行だけを実行済み・未実行・未記録に分類する", async () => {
  const pending = deferred<typeof coverageResult>();
  const invoke = vi.fn().mockReturnValueOnce(pending.promise);
  const { user } = await openCoverage(invoke);
  const panel = screen.getByRole("region", { name: coverageTitle });
  expect(coverageLaunch().getAttribute("aria-expanded")).toBe("true");
  expect(coverageLaunch().getAttribute("aria-controls")).toBe(panel.id);
  const run = measureCoverage();
  await user.click(run);
  expect(run.getAttribute("aria-disabled")).toBe("true");
  expect(coveragePanel().getByText("計測中…")).toBeTruthy();
  await user.click(run);
  await waitFor(() => expect(invoke).toHaveBeenCalledOnce());
  const checksum = createHash("sha256")
    .update(coverageComparison.after.split("\r").join(""))
    .digest("hex");
  expect(invoke).toHaveBeenCalledExactlyOnceWith(
    "measureReviewCoverage",
    "billing",
    "src/rate.ts",
    "working-tree",
    checksum,
    expect.stringMatching(/^[0-9a-f-]{36}$/),
  );

  monaco.view.getLineChanges.mockReturnValue(null);
  await act(async () => pending.resolve(coverageResult));
  expect(coveragePanel().queryByRole("list")).toBeNull();
  monaco.view.getLineChanges.mockReturnValue(addedCoverageLines);
  act(() => monaco.view.emitDiffUpdate());
  const results = coveragePanel().getByRole("list", {
    name: "追加行の計測結果",
  });
  expect(
    within(results)
      .getAllByRole("listitem")
      .map((entry) => entry.textContent),
  ).toEqual(["実行済みの追加行 1, 4", "未実行の追加行 3", "未記録の追加行 2"]);
  expect(run.getAttribute("aria-disabled")).toBe("false");
  const decorations =
    monaco.modifiedPane.createDecorationsCollection.mock.results[0].value;
  expect(decorations.set).toHaveBeenCalledExactlyOnceWith(
    [
      [1, "covered", "実行済みの追加行"],
      [4, "covered", "実行済みの追加行"],
      [3, "uncovered", "未実行の追加行"],
      [2, "unrecorded", "未記録の追加行"],
    ].map(([line, status, tooltip]) => ({
      range: {
        startLineNumber: line,
        endLineNumber: line,
        startColumn: 1,
        endColumn: 1,
      },
      options: {
        isWholeLine: true,
        linesDecorationsClassName: `grove-coverage-${status}`,
        linesDecorationsTooltip: tooltip,
      },
    })),
  );
  await user.click(coverageLaunch());
  expect(screen.queryByRole("region", { name: coverageTitle })).toBeNull();
  expect(decorations.clear).toHaveBeenCalledOnce();
  expect(invoke).toHaveBeenCalledOnce();
});

it.for([
  {
    result: { kind: "busy" },
    message: "このセッションで実行中の処理を停止してから計測してください。",
  },
  { result: { kind: "unsupportedVersion" }, message: /Vitest 4\.1 以降/ },
  {
    result: { kind: "reportMissing" },
    message: /今回の LCOV レポートを読み込めませんでした/,
  },
  {
    result: { ...coverageResult, path: "src/alternate.ts" },
    message: /表示中の版と作業ツリーの一致を確認できません/,
  },
  {
    result: {
      ...coverageResult,
      report: "SF:src/rate.ts\nDA:wrong\nend_of_record",
    },
    message: /今回の LCOV レポートを読み込めませんでした/,
  },
  {
    result: { ...coverageResult, report: "# comment\n".repeat(250_001) },
    message: /LCOV レポートが読み込み上限を超えています/,
  },
])(
  "失敗時に結果を出さず原因を表示する（$message）",
  async ({ result, message }) => {
    const invoke = vi.fn().mockResolvedValueOnce(result);
    const { user } = await openCoverage(invoke);
    await user.click(measureCoverage());
    expect((await coveragePanel().findByRole("alert")).textContent).toMatch(
      message,
    );
    expect(coveragePanel().queryByRole("list")).toBeNull();
    expect(
      monaco.modifiedPane.createDecorationsCollection,
    ).not.toHaveBeenCalled();
    expect(measureCoverage().getAttribute("aria-disabled")).toBe("false");
  },
);

it("再計測の開始で以前の塗り分けを消し、通信が失敗しても古い結果を復元しない", async () => {
  const unrecorded = {
    ...coverageResult,
    report: "SF:other.ts\nDA:1,8\nend_of_record",
  };
  const failure = deferred<void>();
  const invoke = vi
    .fn()
    .mockResolvedValueOnce(unrecorded)
    .mockImplementationOnce(async () => {
      await failure.promise;
      throw Error("IPC unavailable");
    });
  const { user } = await openCoverage(invoke);
  await user.click(measureCoverage());
  expect(await coveragePanel().findByText("未記録の追加行 1–4")).toBeTruthy();
  expect(coveragePanel().getAllByRole("listitem")).toHaveLength(1);
  const decoration =
    monaco.modifiedPane.createDecorationsCollection.mock.results[0].value;
  await user.click(measureCoverage());
  expect(coveragePanel().queryByRole("list")).toBeNull();
  expect(decoration.clear).toHaveBeenCalledOnce();
  await act(async () => failure.resolve());
  expect(coveragePanel().getByRole("alert").textContent).toContain(
    "Vitest の実行に失敗しました",
  );
  expect(coveragePanel().queryByRole("list")).toBeNull();
});

it("停止要求に失敗したら同じ計測を停止し直せ、停止中に計測結果が届いても表示しない", async () => {
  const pending = deferred<typeof coverageResult>();
  const invoke = vi
    .fn()
    .mockReturnValueOnce(pending.promise)
    .mockRejectedValueOnce(Error("transport"))
    .mockResolvedValueOnce(undefined);
  const { user } = await openCoverage(invoke);
  await user.click(measureCoverage());
  await waitFor(() => expect(invoke).toHaveBeenCalledOnce());
  await user.click(stopCoverage());
  expect((await coveragePanel().findByRole("alert")).textContent).toBe(
    "停止を要求できませんでした。",
  );
  expect(stopCoverage().disabled).toBe(false);
  await user.click(stopCoverage());
  expect(coveragePanel().getByText("停止中…")).toBeTruthy();
  expect(stopCoverage().disabled).toBe(true);
  const nonce: unknown = invoke.mock.calls[0][5];
  expect(invoke.mock.calls.slice(1)).toEqual([
    ["cancelReviewCoverage", "billing", nonce],
    ["cancelReviewCoverage", "billing", nonce],
  ]);
  await act(async () => pending.resolve(coverageResult));
  expect(coveragePanel().getByRole("alert").textContent).toBe(
    "計測を中断しました。",
  );
  expect(coveragePanel().queryByRole("list")).toBeNull();
  expect(measureCoverage().getAttribute("aria-disabled")).toBe("false");
});

it("表示している本文の識別子を求めている途中でも停止でき、Vitest の起動を要求しない", async () => {
  const hashing = deferred<ArrayBuffer>();
  const invoke = vi.fn().mockResolvedValue(undefined);
  const { user } = await openCoverage(invoke);
  vi.stubGlobal("crypto", {
    randomUUID: () => webcrypto.randomUUID(),
    subtle: { digest: () => hashing.promise },
  });
  await user.click(measureCoverage());
  expect(invoke).not.toHaveBeenCalled();
  await user.click(stopCoverage());
  expect(invoke).toHaveBeenCalledExactlyOnceWith(
    "cancelReviewCoverage",
    "billing",
    expect.any(String),
  );
  await act(async () => hashing.resolve(new ArrayBuffer(32)));
  expect(coveragePanel().getByRole("alert").textContent).toBe(
    "計測を中断しました。",
  );
  expect(coveragePanel().queryByRole("list")).toBeNull();
  expect(invoke).toHaveBeenCalledOnce();
});

it.for(["変更前", "変更後", "別セッション"] as const)(
  "%sへ表示が切り替わると古い計測を止め、前の結果を次の表示に持ち込まない",
  async (changed) => {
    const pending = deferred<typeof coverageResult>();
    const invoke = vi
      .fn()
      .mockReturnValueOnce(pending.promise)
      .mockResolvedValue(undefined);
    const { user, view } = await openCoverage(invoke);
    await user.click(measureCoverage());
    await waitFor(() => expect(invoke).toHaveBeenCalledOnce());
    const nextComparison = {
      ...coverageComparison,
      ...(changed === "変更前" ? { before: "changed base\n" } : {}),
      ...(changed === "変更後" ? { after: "changed target\n" } : {}),
      ...(changed === "別セッション"
        ? { session: "shipping", revisionKey: "shipping/current/rate.ts" }
        : {}),
    };
    view.rerender(<DiffReview {...nextComparison} />);
    expect(screen.queryByRole("region", { name: coverageTitle })).toBeNull();
    expect(invoke).toHaveBeenLastCalledWith(
      "cancelReviewCoverage",
      "billing",
      invoke.mock.calls[0][5],
    );
    await user.click(coverageLaunch());
    await act(async () => pending.resolve(coverageResult));
    expect(coveragePanel().queryByRole("list")).toBeNull();
    expect(coveragePanel().queryByRole("alert")).toBeNull();
    expect(invoke).toHaveBeenCalledTimes(2);
  },
);

it("識別子の計算中にパネルを閉じたら、その後に計算が完了しても計測を起動しない", async () => {
  const hashing = deferred<ArrayBuffer>();
  const invoke = vi.fn().mockRejectedValueOnce(Error("already closed"));
  const { user } = await openCoverage(invoke);
  vi.stubGlobal("crypto", {
    randomUUID: () => webcrypto.randomUUID(),
    subtle: { digest: () => hashing.promise },
  });
  await user.click(measureCoverage());
  await user.click(coverageLaunch());
  expect(invoke).toHaveBeenCalledExactlyOnceWith(
    "cancelReviewCoverage",
    "billing",
    expect.any(String),
  );
  await user.click(coverageLaunch());
  await act(async () => hashing.resolve(new ArrayBuffer(32)));
  expect(coveragePanel().queryByRole("alert")).toBeNull();
  expect(coveragePanel().queryByRole("list")).toBeNull();
  expect(invoke).toHaveBeenCalledOnce();
});

it("終了した計測の停止応答が遅れて失敗しても、やり直した計測を止めない", async () => {
  const oldRun = deferred<typeof coverageResult>();
  const delayedStop = deferred<void>();
  const newRun = deferred<typeof coverageResult>();
  const invoke = vi
    .fn()
    .mockReturnValueOnce(oldRun.promise)
    .mockImplementationOnce(async () => {
      await delayedStop.promise;
      throw Error("old stop failed");
    })
    .mockReturnValueOnce(newRun.promise);
  const { user } = await openCoverage(invoke);
  await user.click(measureCoverage());
  await waitFor(() => expect(invoke).toHaveBeenCalledOnce());
  await user.click(stopCoverage());
  await act(async () => oldRun.resolve(coverageResult));
  expect(coveragePanel().getByRole("alert").textContent).toBe(
    "計測を中断しました。",
  );
  await user.click(measureCoverage());
  await waitFor(() => expect(invoke).toHaveBeenCalledTimes(3));
  expect(invoke.mock.calls[2][5]).not.toBe(invoke.mock.calls[0][5]);
  await act(async () => delayedStop.resolve());
  expect(coveragePanel().getByText("計測中…")).toBeTruthy();
  expect(coveragePanel().queryByRole("alert")).toBeNull();
  await act(async () => newRun.resolve(coverageResult));
  expect(coveragePanel().getByText("実行済みの追加行 1, 4")).toBeTruthy();
});

it("パネルを閉じた後に計測が失敗しても、開き直したパネルには前のエラーを出さない", async () => {
  const pending = deferred<void>();
  const invoke = vi
    .fn()
    .mockImplementationOnce(async () => {
      await pending.promise;
      throw Error("failed before reopened");
    })
    .mockResolvedValueOnce(undefined);
  const { user } = await openCoverage(invoke);
  await user.click(measureCoverage());
  await waitFor(() => expect(invoke).toHaveBeenCalledOnce());
  await user.click(coverageLaunch());
  await user.click(coverageLaunch());
  await act(async () => pending.resolve());
  expect(coveragePanel().queryByRole("alert")).toBeNull();
  expect(coveragePanel().queryByRole("list")).toBeNull();
  expect(measureCoverage().getAttribute("aria-disabled")).toBe("false");
});

it("拡張子を変更した差分では変更前と変更後にそれぞれ元の言語を使う", () => {
  for (const [oldPath, path, originalLanguage, modifiedLanguage] of [
    ["sample.mll", "sample.js", "plaintext", "grove-js"],
    ["sample.js", "sample.mll", "grove-js", "plaintext"],
  ] as const) {
    const rendered = render(
      <DiffReview
        path={path}
        split
        revisionKey={path}
        before="before"
        after="after"
        oldPath={oldPath}
      />,
    );
    expect(monaco.editor.createModel).toHaveBeenCalledWith(
      "before",
      originalLanguage,
    );
    expect(monaco.editor.createModel).toHaveBeenCalledWith(
      "after",
      modifiedLanguage,
    );
    rendered.unmount();
    monaco.editor.createModel.mockClear();
  }
});

it("練習の入力と取消・登録は同じ比較キーの保存済み下書きに触れない", async () => {
  const user = userEvent.setup();
  const flushDraftStorage = vi.fn();
  vi.stubGlobal("grove", { flushDraftStorage });
  const onComment = vi.fn();
  const props = {
    path: "retry.js",
    before: "3",
    after: "1",
    revisionKey: "practice",
    split: true,
    onComment,
  };
  const draftKey = "grove.note.practice";
  const saved = JSON.stringify({
    anchor: { side: "old", start: 1, end: 1, code: "3" },
    text: "普段のレビュー",
  });
  localStorage.setItem(draftKey, saved);
  const practice = render(
    <DiffReview {...props} commentDraftStorage="memory" />,
  );
  expect(screen.queryByRole("textbox")).toBeNull();
  act(() => monaco.modifiedPane.comment());
  const field = screen.getByRole<HTMLTextAreaElement>("textbox", {
    name: /変更後/,
  });
  expect(field.value).toBe("");
  await user.type(field, "取消する練習");
  act(() => {
    monaco.originalPane.focus();
    monaco.originalPane.comment();
  });
  expect(screen.getByRole("textbox", { name: /変更後/ })).toBe(field);
  expect(field.value).toBe("取消する練習");
  act(() => monaco.modifiedPane.focus());
  expect(localStorage.getItem(draftKey)).toBe(saved);
  await user.keyboard("{Escape}");
  expect(screen.queryByRole("textbox")).toBeNull();
  expect(localStorage.getItem(draftKey)).toBe(saved);
  act(() => monaco.modifiedPane.comment());
  await user.type(screen.getByRole("textbox"), "練習のみ");
  await user.click(screen.getByRole("button", { name: "コメントを追加" }));
  expect(onComment).toHaveBeenCalledExactlyOnceWith(
    "new",
    1,
    1,
    "1",
    "練習のみ",
  );
  expect(flushDraftStorage).not.toHaveBeenCalled();
  expect(localStorage.getItem(draftKey)).toBe(saved);
  practice.unmount();
  render(<DiffReview {...props} />);
  expect(screen.getByDisplayValue("普段のレビュー")).toBe(
    screen.getByRole("textbox", { name: /変更前/ }),
  );
});

it("練習は対象行だけを受け付け、保存拒否後も他の記録を消さず完了を再保存できる", async () => {
  const user = userEvent.setup();
  const close = vi.fn();
  const key = "grove.practice.review.v1";
  localStorage.setItem("grove.note.review-practice", "他の記録");
  const practice = render(<ReviewPractice close={close} />);
  await screen.findByRole("button", { name: /コメント Alt/ });
  for (const [start, end] of [
    [1, 2],
    [2, 3],
  ]) {
    act(() => {
      monaco.modifiedPane.setSelection({
        startLineNumber: start,
        endLineNumber: end,
        startColumn: 1,
        endColumn: 2,
      });
      monaco.modifiedPane.comment();
    });
    expect(screen.getByRole("alert").textContent).toContain("2 行目");
    expect(screen.queryByRole("textbox")).toBeNull();
  }
  act(() => {
    monaco.modifiedPane.setSelection({
      startLineNumber: 2,
      endLineNumber: 2,
      startColumn: 1,
      endColumn: 2,
    });
    monaco.modifiedPane.comment();
  });
  await user.type(screen.getByRole("textbox"), "再試行は必要です");
  const writing = vi
    .spyOn(Storage.prototype, "setItem")
    .mockImplementationOnce(() => {
      throw new DOMException("full", "QuotaExceededError");
    });
  try {
    await user.click(screen.getByRole("button", { name: "コメントを追加" }));
    await screen.findByText("練習完了");
    expect(screen.getByRole("alert").textContent).toContain("保存できません");
    expect(localStorage.getItem(key)).toBeNull();
    await user.click(
      screen.getByRole("button", { name: "完了の保存を再試行" }),
    );
    expect(screen.queryByRole("alert")).toBeNull();
    expect(localStorage.getItem(key)).toBe("complete");
    expect(localStorage.getItem("grove.note.review-practice")).toBe("他の記録");
  } finally {
    writing.mockRestore();
  }
  practice.unmount();
  render(<ReviewPractice close={close} />);
  await user.click(screen.getByRole("button", { name: "もう一度練習" }));
  await screen.findByRole("button", { name: /コメント Alt/ });
  await user.click(screen.getByRole("button", { name: "練習を閉じる" }));
  expect(close).toHaveBeenCalledOnce();
  expect(localStorage.getItem(key)).toBe("complete");
});

it("練習の完了記録を読み取れなくても教材を開き、練習する前に完了とみなさない", async () => {
  const reading = vi
    .spyOn(Storage.prototype, "getItem")
    .mockImplementationOnce(() => {
      throw new DOMException("denied", "SecurityError");
    });
  try {
    render(<ReviewPractice close={vi.fn()} />);
    expect(screen.getByRole("alert").textContent).toContain("読み込めません");
    expect(screen.queryByText("練習完了")).toBeNull();
    await screen.findByRole("button", { name: /コメント Alt/ });
  } finally {
    reading.mockRestore();
  }
});

it("練習の前後の変更箇所には差分の比較が終わってから移動できる", async () => {
  const user = userEvent.setup();
  render(<ReviewPractice close={vi.fn()} />);
  const next = await screen.findByRole<HTMLButtonElement>("button", {
    name: "次の変更箇所",
  });
  const previous = screen.getByRole<HTMLButtonElement>("button", {
    name: "前の変更箇所",
  });
  expect(screen.getByText("比較中…")).toBeTruthy();
  expect(next.disabled).toBe(true);
  expect(previous.disabled).toBe(true);
  await user.click(next);
  expect(monaco.view.goToDiff).not.toHaveBeenCalled();

  monaco.view.getLineChanges.mockReturnValue([
    { modifiedStartLineNumber: 2, modifiedEndLineNumber: 2 },
  ]);
  act(() => monaco.view.emitDiffUpdate());
  expect(screen.getByText("変更 1 か所")).toBeTruthy();
  expect(next.disabled).toBe(false);
  expect(previous.disabled).toBe(false);
  await user.click(next);
  expect(monaco.view.goToDiff).toHaveBeenCalledExactlyOnceWith("next");
});
