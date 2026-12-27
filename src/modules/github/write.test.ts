import { errorWithMessage } from "../../../test/errorWithMessage.ts";
import { GitHubRequestError } from "./client.ts";
import { beforeEach, expect, test, vi } from "vitest";
import { GitHubWritePreflightError } from "./preflight.ts";
import { write as writeAction } from "./write.ts";

const { gh } = vi.hoisted(() => ({ gh: vi.fn() }));
vi.mock("./client.ts", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./client.ts")>()),
  gh,
  repositoryPath: (repo: string) => `repos/${repo}`,
}));

const repository = "octo/project";
const pullPath = `repos/${repository}/pulls/7`;
const baseSha = "a".repeat(40);
const headSha = "b".repeat(40);
const mergeSha = "c".repeat(40);
const version = { number: 7, baseSha, headSha };
const branches = { baseRef: "main", headRef: "feature" };
const pull = {
  number: 7,
  state: "open",
  draft: false,
  mergeable: true,
  head: { sha: headSha, ref: branches.headRef },
  base: {
    sha: baseSha,
    ref: branches.baseRef,
    repo: { full_name: repository },
  },
};

const write = writeAction.bind(null, gh);
beforeEach(() => gh.mockReset());

test("確認した版の PR を HEAD SHA 付きで squash マージし結果を返す", async () => {
  gh.mockResolvedValueOnce(JSON.stringify(pull)).mockResolvedValueOnce(
    JSON.stringify({ merged: true, sha: mergeSha }),
  );

  await expect(
    write(repository, {
      kind: "merge",
      ...version,
      ...branches,
      method: "squash",
    }),
  ).resolves.toContain(mergeSha);
  expect(gh.mock.calls).toEqual([
    [pullPath, "GET"],
    [`${pullPath}/merge`, "PUT", { sha: headSha, merge_method: "squash" }],
  ]);
});

test.each([false, null, undefined])(
  "REST で競合なしと確定しなければマージしない（%s）",
  async (mergeable) => {
    gh.mockResolvedValueOnce(JSON.stringify({ ...pull, mergeable }));
    await expect(
      write(repository, {
        kind: "merge",
        ...version,
        ...branches,
        method: "squash",
      }),
    ).rejects.toBeInstanceOf(GitHubWritePreflightError);
    expect(gh.mock.calls).toEqual([[pullPath, "GET"]]);
  },
);

test("PR の BASE が変わっていればマージを送らず種類を区別して返す", async () => {
  gh.mockResolvedValueOnce(
    JSON.stringify({ ...pull, base: { ...pull.base, sha: mergeSha } }),
  );

  await expect(
    write(repository, {
      kind: "merge",
      ...version,
      ...branches,
      method: "squash",
    }),
  ).rejects.toBeInstanceOf(GitHubWritePreflightError);
  expect(gh.mock.calls).toEqual([[pullPath, "GET"]]);
});

test("レビューを確認した HEAD に一回で投稿する", async () => {
  gh.mockResolvedValueOnce(JSON.stringify(pull)).mockResolvedValueOnce(
    JSON.stringify({ id: 12, state: "CHANGES_REQUESTED", commit_id: headSha }),
  );

  await expect(
    write(repository, {
      kind: "review",
      ...version,
      event: "REQUEST_CHANGES",
      body: "修正の確認をお願いします",
    }),
  ).resolves.toContain("12");
  expect(gh.mock.calls).toEqual([
    [pullPath, "GET"],
    [
      `${pullPath}/reviews`,
      "POST",
      {
        event: "REQUEST_CHANGES",
        commit_id: headSha,
        body: "修正の確認をお願いします",
      },
    ],
  ]);
});

const comment = {
  path: "renamed.ts",
  line: 41,
  side: "RIGHT" as const,
  startLine: 40,
  startSide: "RIGHT" as const,
  body: "ここを揃えてください",
  excerpt: "更新後\n文脈",
};
const changedPatch = [
  {
    filename: "renamed.ts",
    previous_filename: "original.ts",
    patch: "@@ -19,2 +40,2 @@\n-更新前\n+更新後\n 文脈",
  },
];
const filesPath = `${pullPath}/files?per_page=100&page=1`;

test("改名後のパスと差分中の範囲を照合してレビューにまとめて投稿する", async () => {
  gh.mockResolvedValueOnce(JSON.stringify(pull))
    .mockResolvedValueOnce(JSON.stringify(changedPatch))
    .mockResolvedValueOnce(JSON.stringify(pull))
    .mockResolvedValueOnce(
      JSON.stringify({ id: 12, state: "COMMENTED", commit_id: headSha }),
    );

  await expect(
    write(repository, {
      kind: "review",
      ...version,
      event: "COMMENT",
      body: "確認結果",
      comments: [comment],
    }),
  ).resolves.toContain("12");
  expect(gh.mock.calls).toEqual([
    [pullPath, "GET"],
    [filesPath, "GET"],
    [pullPath, "GET"],
    [
      `${pullPath}/reviews`,
      "POST",
      {
        event: "COMMENT",
        commit_id: headSha,
        body: "確認結果",
        comments: [
          {
            path: "renamed.ts",
            line: 41,
            side: "RIGHT",
            start_line: 40,
            start_side: "RIGHT",
            body: comment.body,
          },
        ],
      },
    ],
  ]);
});

test("別の行に同じ抜粋があっても投稿できない", async () => {
  gh.mockResolvedValueOnce(JSON.stringify(pull)).mockResolvedValueOnce(
    JSON.stringify([
      {
        ...changedPatch[0],
        patch: "@@ -19,3 +40,3 @@\n-更新前\n+別のテキスト\n 更新後\n 文脈",
      },
    ]),
  );

  await expect(
    write(repository, {
      kind: "review",
      ...version,
      event: "COMMENT",
      body: "確認結果",
      comments: [comment],
    }),
  ).rejects.toBeInstanceOf(GitHubWritePreflightError);
  expect(gh.mock.calls).toEqual([
    [pullPath, "GET"],
    [filesPath, "GET"],
  ]);
});

test("指定した PR のルートコメントにだけ返信する", async () => {
  gh.mockResolvedValueOnce(
    JSON.stringify({
      id: 55,
      pull_request_url: `https://api.github.com/${pullPath}`,
    }),
  )
    .mockResolvedValueOnce(JSON.stringify(pull))
    .mockResolvedValueOnce(
      JSON.stringify({
        id: 56,
        in_reply_to_id: 55,
      }),
    );

  await expect(
    write(repository, {
      kind: "reply",
      ...version,
      commentId: 55,
      body: "修正しました",
    }),
  ).resolves.toContain("56");
  expect(gh.mock.calls).toEqual([
    [`repos/${repository}/pulls/comments/55`, "GET"],
    [pullPath, "GET"],
    [`${pullPath}/comments/55/replies`, "POST", { body: "修正しました" }],
  ]);
});

test.each([
  {
    id: 55,
    pull_request_url: `https://api.github.com/repos/${repository}/pulls/8`,
  },
  {
    id: 55,
    pull_request_url: `https://api.github.com/${pullPath}`,
    in_reply_to_id: 54,
  },
])("別 PR のコメントや返信への返信を送信前に拒否する", async (rootComment) => {
  gh.mockResolvedValueOnce(JSON.stringify(rootComment));

  await expect(
    write(repository, {
      kind: "reply",
      ...version,
      commentId: 55,
      body: "修正しました",
    }),
  ).rejects.toBeInstanceOf(GitHubWritePreflightError);
  expect(gh.mock.calls).toEqual([
    [`repos/${repository}/pulls/comments/55`, "GET"],
  ]);
});

const threadId = "PRRT_example";
const thread = {
  id: threadId,
  isResolved: false,
  viewerCanResolve: true,
  pullRequest: {
    number: 7,
    baseRefOid: baseSha,
    headRefOid: headSha,
    repository: { nameWithOwner: repository },
  },
};

test("スレッドの PR と版を確認して GitHub GraphQL で解決する", async () => {
  gh.mockResolvedValueOnce(
    JSON.stringify({ data: { node: thread } }),
  ).mockResolvedValueOnce(
    JSON.stringify({
      data: {
        resolveReviewThread: { thread: { id: threadId, isResolved: true } },
      },
    }),
  );

  await expect(
    write(repository, { kind: "resolve", ...version, threadId }),
  ).resolves.toContain("解決");
  expect(gh.mock.calls).toEqual([
    [
      "graphql",
      "POST",
      {
        query: expect.stringContaining("node(id: $threadId)"),
        variables: { threadId },
      },
    ],
    [
      "graphql",
      "POST",
      {
        query: expect.stringContaining(
          "resolveReviewThread(input: {threadId: $threadId})",
        ),
        variables: { threadId },
      },
    ],
  ]);
});

test("他の PR に属するスレッドは解決しない", async () => {
  gh.mockResolvedValueOnce(
    JSON.stringify({
      data: {
        node: { ...thread, pullRequest: { ...thread.pullRequest, number: 8 } },
      },
    }),
  );

  await expect(
    write(repository, { kind: "resolve", ...version, threadId }),
  ).rejects.toBeInstanceOf(GitHubWritePreflightError);
  expect(gh).toHaveBeenCalledTimes(1);
});

const draftAction = {
  kind: "createPull" as const,
  draft: true,
  base: "main",
  head: "feature/日本語",
  baseSha,
  headSha,
  title: "追加の変更",
  body: "変更の説明",
};
function branch(name: string, oid: string) {
  return JSON.stringify({
    data: {
      repository: {
        nameWithOwner: repository,
        ref: { name, prefix: "refs/heads/", target: { oid } },
      },
    },
  });
}

test.each([true, false])(
  "公開ブランチの SHA を照合して PR を作り URL を返す（Draft %s）",
  async (draft) => {
    gh.mockResolvedValueOnce(branch(draftAction.base, baseSha))
      .mockResolvedValueOnce(branch(draftAction.head, headSha))
      .mockResolvedValueOnce(
        JSON.stringify({
          number: 12,
          draft,
          base: {
            ref: draftAction.base,
            sha: baseSha,
            repo: { full_name: repository },
          },
          head: {
            ref: draftAction.head,
            sha: headSha,
            repo: { full_name: repository },
          },
        }),
      );

    await expect(write(repository, { ...draftAction, draft })).resolves.toBe(
      `https://github.com/${repository}/pull/12`,
    );
    expect(gh.mock.calls).toEqual([
      [
        "graphql",
        "POST",
        {
          query: expect.stringContaining("ref(qualifiedName: $ref)"),
          variables: { owner: "octo", name: "project", ref: "refs/heads/main" },
        },
      ],
      [
        "graphql",
        "POST",
        {
          query: expect.stringContaining("ref(qualifiedName: $ref)"),
          variables: {
            owner: "octo",
            name: "project",
            ref: "refs/heads/feature/日本語",
          },
        },
      ],
      [
        `repos/${repository}/pulls`,
        "POST",
        {
          base: draftAction.base,
          head: draftAction.head,
          title: draftAction.title,
          body: draftAction.body,
          draft,
        },
      ],
    ]);
  },
);

test("ブランチの SHA が確認時から変わったら Draft PR を作らない", async () => {
  gh.mockResolvedValueOnce(
    branch(draftAction.base, baseSha),
  ).mockResolvedValueOnce(branch(draftAction.head, mergeSha));

  await expect(write(repository, draftAction)).rejects.toBeInstanceOf(
    GitHubWritePreflightError,
  );
  expect(gh).toHaveBeenCalledTimes(2);
});

const runPath = `repos/${repository}/actions/runs/35`;
const workflowRun = {
  id: 35,
  head_sha: headSha,
  run_attempt: 2,
  status: "completed",
  repository: { full_name: repository },
};
const rerunAction = { kind: "rerun" as const, runId: 35, headSha, attempt: 2 };

test("指定した完了済みの実行を再実行し受理を通知する", async () => {
  gh.mockResolvedValueOnce(JSON.stringify(workflowRun)).mockResolvedValueOnce(
    "",
  );

  await expect(write(repository, rerunAction)).resolves.toContain("受け付け");
  expect(gh.mock.calls).toEqual([
    [runPath, "GET"],
    [`${runPath}/rerun`, "POST"],
  ]);
});

test("確認後に GitHub で再実行された Actions は重ねて再実行しない", async () => {
  gh.mockResolvedValueOnce(JSON.stringify({ ...workflowRun, run_attempt: 3 }));

  await expect(write(repository, rerunAction)).rejects.toBeInstanceOf(
    GitHubWritePreflightError,
  );
  expect(gh.mock.calls).toEqual([[runPath, "GET"]]);
});

test("確認した PR に指定ユーザーのレビューを依頼する", async () => {
  gh.mockResolvedValueOnce(JSON.stringify(pull)).mockResolvedValueOnce(
    JSON.stringify({
      number: 7,
      requested_reviewers: [{ login: "Reviewer" }],
    }),
  );

  await expect(
    write(repository, {
      kind: "rereview",
      ...version,
      reviewers: ["reviewer"],
    }),
  ).resolves.toContain("1 人");
  expect(gh.mock.calls).toEqual([
    [pullPath, "GET"],
    [`${pullPath}/requested_reviewers`, "POST", { reviewers: ["reviewer"] }],
  ]);
});

test("送信後の不正な応答は応答本文を表示せず結果不明として扱う", async () => {
  gh.mockResolvedValueOnce(JSON.stringify(pull)).mockResolvedValueOnce(
    'invalid response "example"',
  );

  await expect(
    write(repository, {
      kind: "review",
      ...version,
      event: "APPROVE",
      body: "",
    }),
  ).rejects.toThrow(
    errorWithMessage("GitHub の応答から送信結果を確認できませんでした。"),
  );
  expect(gh).toHaveBeenCalledTimes(2);
});

test("確認した版の Draft PR をレビュー可能にする", async () => {
  const pullRequestId = "PR_example";
  gh.mockResolvedValueOnce(
    JSON.stringify({ ...pull, draft: true, node_id: pullRequestId }),
  ).mockResolvedValueOnce(
    JSON.stringify({
      data: {
        markPullRequestReadyForReview: {
          pullRequest: { id: pullRequestId, isDraft: false },
        },
      },
    }),
  );

  await expect(
    write(repository, { kind: "ready", ...version, ...branches }),
  ).resolves.toContain("レビュー可能");
  expect(gh.mock.calls).toEqual([
    [pullPath, "GET"],
    [
      "graphql",
      "POST",
      {
        query: expect.stringContaining(
          "markPullRequestReadyForReview(input: {pullRequestId: $pullRequestId})",
        ),
        variables: { pullRequestId },
      },
    ],
  ]);
});

test("すでに公開された Draft PR に Ready for review を送らない", async () => {
  gh.mockResolvedValueOnce(JSON.stringify({ ...pull, node_id: "PR_example" }));
  await expect(
    write(repository, { kind: "ready", ...version, ...branches }),
  ).rejects.toBeInstanceOf(GitHubWritePreflightError);
  expect(gh.mock.calls).toEqual([[pullPath, "GET"]]);
});

test("比較先ブランチが同じ SHA の別ブランチに変わってもマージしない", async () => {
  gh.mockResolvedValueOnce(
    JSON.stringify({ ...pull, base: { ...pull.base, ref: "release" } }),
  );
  await expect(
    write(repository, {
      kind: "merge",
      ...version,
      ...branches,
      method: "merge",
    }),
  ).rejects.toBeInstanceOf(GitHubWritePreflightError);
  expect(gh.mock.calls).toEqual([[pullPath, "GET"]]);
});

test.each([405, 409])(
  "マージの拒否 HTTP %i を送達不明と区別する",
  async (status) => {
    gh.mockResolvedValueOnce(JSON.stringify(pull)).mockRejectedValueOnce(
      new GitHubRequestError("http", status, "rejected"),
    );
    await expect(
      write(repository, {
        kind: "merge",
        ...version,
        ...branches,
        method: "merge",
      }),
    ).rejects.toBeInstanceOf(GitHubWritePreflightError);
  },
);
