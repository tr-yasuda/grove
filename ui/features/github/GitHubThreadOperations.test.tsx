// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type {
  GitHubPull,
  GitHubReviewThread,
} from "../../../src/modules/github/read.ts";
import { GitHubThreadOperations } from "./GitHubThreadOperations.tsx";

const pull: GitHubPull = {
  number: 42,
  title: "更新",
  body: "",
  state: "open",
  author: "author",
  url: "https://github.com/owner/repo/pull/42",
  draft: false,
  baseSha: "a".repeat(40),
  headSha: "b".repeat(40),
  baseRef: "main",
  headRef: "feature",
  diff: "",
  checks: [],
  threads: [],
  reviews: [],
  reviewDecision: "APPROVED",
  mergeable: "MERGEABLE",
  runs: [],
  incomplete: false,
  ciIncomplete: false,
  threadsIncomplete: false,
  headRepo: "owner/repo",
};
const thread: GitHubReviewThread = {
  id: "PRRT_12345",
  path: "settings.ts",
  side: "LEFT",
  line: 4,
  startLine: 2,
  startSide: "LEFT",
  comments: [
    { id: 123, body: "元のコメント", author: "reviewer", url: pull.url },
    { id: 999, body: "以前の返信", author: "author", url: pull.url },
  ],
  isResolved: false,
  isOutdated: true,
};

afterEach(() => {
  cleanup();
  localStorage.clear();
});

it("古い差分のスレッドでも最初のコメントを返信先として確認し、下書きを保持する", () => {
  const confirm = vi.fn();
  const props = {
    pull,
    thread,
    confirm,
    disabled: false,
    sessionId: "session-a",
  };
  render(<GitHubThreadOperations {...props} />);
  fireEvent.change(screen.getByRole("textbox", { name: "返信本文" }), {
    target: { value: "手元で確認しました" },
  });
  fireEvent.click(screen.getByRole("button", { name: "返信を確認" }));
  expect(confirm).toHaveBeenCalledExactlyOnceWith({
    title: expect.any(String),
    details: expect.stringContaining("元のコメント"),
    action: {
      kind: "reply",
      number: 42,
      baseSha: pull.baseSha,
      headSha: pull.headSha,
      commentId: 123,
      body: "手元で確認しました",
    },
    draftVersion: expect.any(String),
    onSuccess: expect.any(Function),
  });
  expect(confirm.mock.calls[0]?.[0].details).toContain("settings.ts:2–4");
  cleanup();
  render(<GitHubThreadOperations {...props} />);
  expect(
    screen.getByRole<HTMLTextAreaElement>("textbox", { name: "返信本文" })
      .value,
  ).toBe("手元で確認しました");
});

it("指定した未解決スレッドだけの解決を確認する", () => {
  const confirm = vi.fn();
  const props = { pull, thread, confirm, disabled: false };
  const { rerender } = render(<GitHubThreadOperations {...props} />);
  fireEvent.click(screen.getByRole("button", { name: "スレッドの解決を確認" }));
  expect(confirm).toHaveBeenCalledExactlyOnceWith({
    title: expect.any(String),
    details: expect.stringContaining("元のコメント"),
    action: {
      kind: "resolve",
      number: 42,
      baseSha: pull.baseSha,
      headSha: pull.headSha,
      threadId: thread.id,
    },
  });
  rerender(
    <GitHubThreadOperations
      {...props}
      thread={{ ...thread, isResolved: true }}
    />,
  );
  expect(
    screen.queryByRole("button", { name: "スレッドの解決を確認" }),
  ).toBeNull();
});

it("保存できない返信もパネルを開き直すと最新の入力を表示する", () => {
  const props = {
    pull,
    thread,
    confirm: vi.fn(),
    disabled: false,
    sessionId: "quota",
  };
  const panel = render(<GitHubThreadOperations {...props} />);
  const field = () =>
    screen.getByRole<HTMLTextAreaElement>("textbox", { name: "返信本文" });
  fireEvent.change(field(), { target: { value: "旧版" } });
  vi.spyOn(window, "alert").mockImplementation(() => {});
  vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
    throw Error("quota");
  });
  try {
    fireEvent.change(field(), { target: { value: "最新版" } });
  } finally {
    vi.restoreAllMocks();
  }
  panel.unmount();
  render(<GitHubThreadOperations {...props} />);
  expect(field().value).toBe("最新版");
});
