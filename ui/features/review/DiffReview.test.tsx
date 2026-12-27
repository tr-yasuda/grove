// @vitest-environment jsdom
import { z } from "zod";
import { evaluateQuint } from "../../../specs/quintCli.ts";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { afterEach, expect, it, vi } from "vitest";
import { deferred } from "../../../test/deferred.ts";
import { DiffReview } from "./DiffReview.tsx";

const monaco = vi.hoisted(() => {
  const createModel = vi.fn((text: string) => ({
    dispose: vi.fn(),
    getValueLength: () => text.length,
    getLineMaxColumn: () => text.length + 1,
    getValueInRange: () => text,
  }));
  type TextModel = ReturnType<typeof createModel>;
  function makePane() {
    const initialSelection = {
      startLineNumber: 1,
      endLineNumber: 1,
      endColumn: 2,
    };
    let selection = initialSelection;
    let model: TextModel | undefined;
    let comment: (() => void) | undefined;
    return {
      getModel: () => model,
      setModel: (next?: TextModel) => {
        model = next;
        selection = initialSelection;
      },
      getSelection: () => selection,
      setSelection: (range: typeof selection) => {
        selection = range;
      },
      revealLineInCenter: vi.fn(),
      onDidFocusEditorText: vi.fn(() => ({ dispose: vi.fn() })),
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

it("読み込み中は比較を切り離し、完成して内容が変わらないモデルだけを再利用する", () => {
  const { view, editor, modifiedPane } = monaco;
  view.getLineChanges.mockReturnValueOnce([{ modifiedStartLineNumber: 3 }]);
  const { rerender, unmount } = render(
    <DiffReview {...largeReview} onComment={vi.fn()} />,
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
  rerender(<DiffReview {...largeReview} onComment={vi.fn()} split={false} />);
  expect(editor.createDiffEditor).toHaveBeenCalledOnce();
  expect(view.createViewModel).toHaveBeenCalledTimes(2);
  expect(modifiedPane.getModel()).toBe(comparison.modified);
  expect(modifiedPane.revealLineInCenter).toHaveBeenCalledTimes(2);
  act(() => modifiedPane.comment());
  expect(screen.getByRole("textbox", { name: /変更後/ })).toBeTruthy();
  unmount();
  expect(comparison.dispose).toHaveBeenCalledOnce();
  expect(comparison.modified.dispose).toHaveBeenCalledOnce();
  expect(comparison.original.dispose).toHaveBeenCalledOnce();
});

it("別セッションの比較、本文が変わった比較、処理中の比較は再利用しない", () => {
  const { view } = monaco;
  const { rerender, unmount } = render(<DiffReview {...largeReview} />);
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
  unmount();
  expect(replacement.dispose).toHaveBeenCalledOnce();
});

it("ほかの画面に移るときに容量上限を超える比較を保持しない", () => {
  monaco.view.getLineChanges.mockReturnValueOnce([
    { modifiedStartLineNumber: 3 },
  ]);
  const { rerender } = render(
    <DiffReview {...largeReview} before={"x".repeat(5_000_000)} />,
  );
  rerender(<DiffReview loading session="alpha" />);
  expect(
    monaco.view.createViewModel.mock.results[0].value.dispose,
  ).toHaveBeenCalledOnce();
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

  rerender(<DiffReview {...props} onComment={vi.fn()} />);
  fireEvent.pointerDown(deletedLine);
  expect(screen.getByRole("alert").textContent).toContain(
    "左右表示に切り替えて",
  );
});
