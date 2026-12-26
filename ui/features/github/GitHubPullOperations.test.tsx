// @vitest-environment jsdom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { GitHubPull } from "../../../src/modules/github/read.ts";
import { GitHubPullOperations } from "./GitHubPullOperations.tsx";

const pull: GitHubPull = {
  number: 42,
  title: "更新",
  body: "",
  state: "open",
  author: "octocat",
  url: "https://github.com/owner/repo/pull/42",
  draft: false,
  baseSha: "a".repeat(40),
  headSha: "b".repeat(40),
  baseRef: "main",
  headRef: "feature",
  diff: "",
  threads: [],
  reviews: [],
  reviewDecision: "APPROVED",
  mergeable: "MERGEABLE",
  checks: [],
  runs: [],
  incomplete: false,
  ciIncomplete: false,
  threadsIncomplete: false,
  headRepo: "owner/repo",
};
const selection = {
  path: "settings.ts",
  side: "RIGHT" as const,
  line: 5,
  startSide: "RIGHT" as const,
  startLine: 4,
  excerpt: "old = false\nnew = true",
};

afterEach(() => {
  cleanup();
  localStorage.clear();
});

it("レビュー本文と複数の行コメントをまとめて確認する", () => {
  const confirm = vi.fn();
  const props = { pull, confirm, disabled: false, sessionId: "test-session" };
  const { rerender } = render(
    <GitHubPullOperations {...props} selection={selection} />,
  );
  fireEvent.change(screen.getByRole("textbox", { name: "レビュー本文" }), {
    target: { value: "設定の差分を確認しました" },
  });
  fireEvent.change(screen.getByRole("textbox", { name: "行コメント" }), {
    target: { value: "既定値を維持してください" },
  });
  fireEvent.click(
    screen.getByRole("button", { name: "行コメントを下書きに追加" }),
  );
  const second = {
    path: "other.ts",
    side: "LEFT" as const,
    line: 9,
    excerpt: "replaced",
  };
  rerender(<GitHubPullOperations {...props} selection={second} />);
  fireEvent.change(screen.getByRole("textbox", { name: "行コメント" }), {
    target: { value: "このコードは参照されています" },
  });
  fireEvent.click(
    screen.getByRole("button", { name: "行コメントを下書きに追加" }),
  );
  fireEvent.click(screen.getByRole("button", { name: "レビューを確認" }));
  expect(confirm).toHaveBeenCalledExactlyOnceWith({
    title: expect.any(String),
    details: expect.stringContaining("既定値を維持してください"),
    action: {
      kind: "review",
      number: 42,
      baseSha: pull.baseSha,
      headSha: pull.headSha,
      event: "COMMENT",
      body: "設定の差分を確認しました",
      comments: [
        { ...selection, body: "既定値を維持してください" },
        { ...second, body: "このコードは参照されています" },
      ],
    },
    draftVersion: expect.any(String),
    onSuccess: expect.any(Function),
  });
  expect(confirm.mock.calls[0]?.[0].details).toContain("settings.ts:4–5");
  expect(confirm.mock.calls[0]?.[0].details).toContain("other.ts:9");
  cleanup();
  render(<GitHubPullOperations {...props} selection={undefined} />);
  expect(
    (
      screen.getByRole("textbox", {
        name: "レビュー本文",
      }) as HTMLTextAreaElement
    ).value,
  ).toBe("設定の差分を確認しました");
  expect(screen.getByText("既定値を維持してください")).toBeTruthy();
});

it("レビュー再依頼でユーザー名と対象の版を確認する", () => {
  const confirm = vi.fn();
  render(
    <GitHubPullOperations
      pull={pull}
      confirm={confirm}
      disabled={false}
      selection={undefined}
    />,
  );
  fireEvent.change(
    screen.getByRole("textbox", { name: "レビュアーのユーザー名" }),
    {
      target: { value: "@octocat, hubot" },
    },
  );
  fireEvent.click(screen.getByRole("button", { name: "レビュー再依頼を確認" }));
  expect(confirm).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({
      details: expect.stringContaining("@octocat"),
      action: {
        kind: "rereview",
        number: 42,
        baseSha: pull.baseSha,
        headSha: pull.headSha,
        reviewers: ["octocat", "hubot"],
      },
    }),
  );
});

it("マージの方式と対象ブランチを確認し、Draft PR はマージできない", () => {
  const confirm = vi.fn();
  const props = { pull, confirm, disabled: false, selection: undefined };
  const { rerender } = render(<GitHubPullOperations {...props} />);
  const button = screen.getByRole<HTMLButtonElement>("button", {
    name: "マージを確認",
  });
  expect(button.disabled).toBe(true);
  fireEvent.change(screen.getByRole("combobox", { name: "マージ方式" }), {
    target: { value: "squash" },
  });
  fireEvent.click(button);
  expect(confirm).toHaveBeenCalledExactlyOnceWith({
    title: expect.any(String),
    details: expect.stringContaining("feature → main"),
    action: {
      kind: "merge",
      number: 42,
      baseSha: pull.baseSha,
      headSha: pull.headSha,
      baseRef: pull.baseRef,
      headRef: pull.headRef,
      method: "squash",
    },
  });
  rerender(<GitHubPullOperations {...props} pull={{ ...pull, draft: true }} />);
  expect(
    screen.getByRole<HTMLButtonElement>("button", { name: "マージを確認" })
      .disabled,
  ).toBe(true);
});

it("PR が更新されても以前の版の下書きを保持して送信を止める", () => {
  const confirm = vi.fn();
  const props = { pull, confirm, disabled: false, selection };
  const { rerender } = render(<GitHubPullOperations {...props} />);
  fireEvent.change(screen.getByRole("textbox", { name: "レビュー本文" }), {
    target: { value: "以前の版のレビュー" },
  });
  fireEvent.change(screen.getByRole("textbox", { name: "行コメント" }), {
    target: { value: "この版の変更について" },
  });
  fireEvent.click(
    screen.getByRole("button", { name: "行コメントを下書きに追加" }),
  );
  rerender(
    <GitHubPullOperations
      {...props}
      pull={{ ...pull, headSha: "c".repeat(40) }}
    />,
  );
  expect(screen.getByRole("status").textContent).toContain(
    "前の版の行コメント",
  );
  expect(screen.getByText("この版の変更について")).toBeTruthy();
  const reviewButton = screen.getByRole<HTMLButtonElement>("button", {
    name: "レビューを確認",
  });
  expect(reviewButton.disabled).toBe(true);
  fireEvent.click(reviewButton);
  expect(confirm).not.toHaveBeenCalled();
});

it("復元したレビュー下書きは送信成功後に削除する", () => {
  const confirm = vi.fn();
  const props = { pull, confirm, disabled: false, selection };
  const saved = render(<GitHubPullOperations {...props} />);
  fireEvent.change(screen.getByRole("textbox", { name: "レビュー本文" }), {
    target: { value: "  本文のインデントを保つ" },
  });
  fireEvent.change(screen.getByRole("textbox", { name: "行コメント" }), {
    target: { value: "行コメント" },
  });
  fireEvent.click(
    screen.getByRole("button", { name: "行コメントを下書きに追加" }),
  );
  saved.unmount();
  const reopened = render(<GitHubPullOperations {...props} />);
  fireEvent.click(screen.getByRole("button", { name: "レビューを確認" }));
  expect(confirm.mock.calls[0]?.[0].action.body).toBe(
    "  本文のインデントを保つ",
  );
  reopened.unmount();
  const pending = render(<GitHubPullOperations {...props} />);
  act(() => confirm.mock.calls[0]?.[0].onSuccess());
  expect(
    screen.getByRole<HTMLTextAreaElement>("textbox", { name: "レビュー本文" })
      .value,
  ).toBe("");
  pending.unmount();
  render(<GitHubPullOperations {...props} />);
  expect(
    screen.getByRole<HTMLTextAreaElement>("textbox", { name: "レビュー本文" })
      .value,
  ).toBe("");
  expect(
    screen.getByRole<HTMLTextAreaElement>("textbox", { name: "行コメント" })
      .value,
  ).toBe("");
});

it("開いている Draft PR をレビュー可能にする操作を確認する", () => {
  const confirm = vi.fn();
  const props = { confirm, disabled: false, selection: undefined };
  const { rerender } = render(
    <GitHubPullOperations {...props} pull={{ ...pull, draft: true }} />,
  );
  fireEvent.change(
    screen.getByRole("textbox", { name: "レビュアーのユーザー名" }),
    { target: { value: "reviewer" } },
  );
  expect(
    screen.getByRole<HTMLButtonElement>("button", {
      name: "レビュー再依頼を確認",
    }).disabled,
  ).toBe(true);
  fireEvent.click(screen.getByRole("button", { name: "レビュー可能にする" }));
  expect(confirm).toHaveBeenCalledExactlyOnceWith({
    title: expect.any(String),
    details: expect.stringContaining("Draft"),
    action: {
      kind: "ready",
      number: 42,
      baseSha: pull.baseSha,
      headSha: pull.headSha,
      baseRef: pull.baseRef,
      headRef: pull.headRef,
    },
  });
  rerender(<GitHubPullOperations {...props} pull={pull} />);
  expect(
    screen.queryByRole("button", { name: "レビュー可能にする" }),
  ).toBeNull();
  rerender(
    <GitHubPullOperations
      {...props}
      pull={{ ...pull, draft: true, state: "closed" }}
    />,
  );
  expect(
    screen.queryByRole("button", { name: "レビュー可能にする" }),
  ).toBeNull();
});

it.each(["headSha", "baseSha"])(
  "%s が更新されたら承認だけの下書きも再確認するまで送れない",
  (field) => {
    const confirm = vi.fn();
    const props = { pull, confirm, disabled: false, selection: undefined };
    const panel = render(<GitHubPullOperations {...props} />);
    fireEvent.change(screen.getByRole("combobox", { name: "レビュー種別" }), {
      target: { value: "APPROVE" },
    });
    panel.unmount();
    const updated = { ...pull, [field]: "c".repeat(40) };
    render(<GitHubPullOperations {...props} pull={updated} />);
    const review = screen.getByRole<HTMLButtonElement>("button", {
      name: "レビューを確認",
    });
    expect(review.disabled).toBe(true);
    fireEvent.click(
      screen.getByRole("button", {
        name: "新しい差分を確認し、この版に下書きを適用",
      }),
    );
    fireEvent.click(review);
    expect(confirm.mock.calls[0][0].action).toMatchObject({
      event: "APPROVE",
      [field]: "c".repeat(40),
    });
  },
);
