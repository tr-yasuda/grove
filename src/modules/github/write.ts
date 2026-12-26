import { branch, mergeMethod } from "./policy.ts";
import { z } from "zod";
import { gh, repositoryPath, GitHubRequestError } from "./client.ts";
import { GitHubWritePreflightError } from "./preflight.ts";
import { matchesReviewAnchor } from "./review-anchor.ts";

const sha = z.string().regex(/^[0-9a-f]{40}$/);
const id = z.int().positive();
const nonblank = z.string().refine((text) => text.trim().length > 0);
const pullVersion = { number: id, headSha: sha, baseSha: sha };
const pullBranches = { baseRef: branch, headRef: branch };
const side = z.enum(["LEFT", "RIGHT"]);
const lineComment = z
  .strictObject({
    path: z.string().min(1),
    line: id,
    side,
    startLine: id.optional(),
    startSide: side.optional(),
    body: nonblank,
    excerpt: z.string(),
  })
  .refine(
    (comment) =>
      comment.startLine === undefined
        ? comment.startSide === undefined
        : comment.startLine < comment.line &&
          comment.startSide === comment.side,
    "行範囲は同じ側の開始行と終了行を指定してください",
  );
export const writeSchema = z.discriminatedUnion("kind", [
  z
    .strictObject({
      kind: z.literal("review"),
      ...pullVersion,
      event: z.enum(["COMMENT", "APPROVE", "REQUEST_CHANGES"]),
      body: z.string(),
      comments: z.array(lineComment).optional(),
    })
    .refine(
      (action) => action.event === "APPROVE" || action.body.trim().length > 0,
      {
        path: ["body"],
        message: "レビュー本文を入力してください",
      },
    ),
  z.strictObject({
    kind: z.literal("reply"),
    ...pullVersion,
    commentId: id,
    body: nonblank,
  }),
  z.strictObject({
    kind: z.literal("resolve"),
    ...pullVersion,
    threadId: nonblank,
  }),
  z.strictObject({
    kind: z.literal("rereview"),
    ...pullVersion,
    reviewers: z.array(z.string().regex(/^[a-z\d-]+(?:\[bot\])?$/i)).min(1),
  }),
  z.strictObject({ kind: z.literal("ready"), ...pullVersion, ...pullBranches }),
  z.strictObject({
    kind: z.literal("merge"),
    ...pullVersion,
    ...pullBranches,
    method: mergeMethod,
  }),
  z.strictObject({
    kind: z.literal("rerun"),
    runId: id,
    headSha: sha,
    attempt: id,
  }),
  z.strictObject({
    kind: z.literal("createPull"),
    draft: z.boolean(),
    base: branch,
    head: branch,
    baseSha: sha,
    headSha: sha,
    title: nonblank,
    body: z.string(),
  }),
]);
export type WriteAction = z.infer<typeof writeSchema>;

async function readResponse<Schema extends z.ZodType>(
  endpoint: string,
  schema: Schema,
  query?: { query: string; variables: Record<string, string> },
): Promise<z.output<Schema>> {
  try {
    const response = query
      ? await gh(endpoint, "POST", query)
      : await gh(endpoint, "GET");
    return schema.parse(JSON.parse(response));
  } catch (cause) {
    throw new GitHubWritePreflightError(
      "GitHub の対象を再確認できませんでした。",
      { cause },
    );
  }
}

function graphQLData<Schema extends z.ZodType>(data: Schema) {
  return z.object({ data, errors: z.array(z.unknown()).length(0).optional() });
}

function confirmResponse<Schema extends z.ZodType>(
  response: string,
  schema: Schema,
): z.output<Schema> {
  try {
    return schema.parse(JSON.parse(response));
  } catch {
    throw new Error("GitHub の応答から送信結果を確認できませんでした。");
  }
}

const pullSchema = z.object({
  mergeable: z.boolean().nullable().optional(),
  number: id,
  node_id: nonblank.optional(),
  base: z.object({
    sha,
    ref: z.string().optional(),
    repo: z.object({ full_name: z.string() }),
  }),
  head: z.object({ sha, ref: z.string().optional() }),
  state: z.enum(["open", "closed"]),
  draft: z.boolean(),
});

async function requirePullVersion(
  repo: string,
  pullPath: string,
  action: Extract<
    WriteAction,
    { kind: "merge" | "review" | "reply" | "rereview" | "ready" }
  >,
) {
  const pull = await readResponse(pullPath, pullSchema);
  if (
    pull.number !== action.number ||
    (action.kind === "merge" && pull.mergeable !== true) ||
    pull.base.repo.full_name.toLowerCase() !== repo.toLowerCase() ||
    pull.base.sha !== action.baseSha ||
    pull.head.sha !== action.headSha ||
    ((action.kind === "merge" || action.kind === "ready") &&
      (pull.base.ref !== action.baseRef || pull.head.ref !== action.headRef)) ||
    (pull.state !== "open" && action.kind !== "reply") ||
    (pull.draft && (action.kind === "merge" || action.kind === "rereview"))
  ) {
    throw new GitHubWritePreflightError(
      "PR の版または状態が変わりました。GitHub の情報を更新して確認してください。",
    );
  }
  return pull;
}

const reviewState = {
  APPROVE: "APPROVED",
  COMMENT: "COMMENTED",
  REQUEST_CHANGES: "CHANGES_REQUESTED",
} as const;

type LineComment = z.infer<typeof lineComment>;
const filesSchema = z.array(
  z.object({ filename: z.string(), patch: z.string().optional() }),
);
const filesPerPage = 100;
const pullFileLimit = 3000;

async function requireReviewLines(pullPath: string, comments: LineComment[]) {
  const patches = new Map<string, string | undefined>();
  const pendingPaths = new Set(comments.map((comment) => comment.path));
  for (
    let page = 1;
    page <= pullFileLimit / filesPerPage && pendingPaths.size;
    page++
  ) {
    const files = await readResponse(
      `${pullPath}/files?per_page=${filesPerPage}&page=${page}`,
      filesSchema,
    );
    for (const file of files) {
      if (pendingPaths.delete(file.filename))
        patches.set(file.filename, file.patch);
    }
    if (files.length < filesPerPage) break;
  }
  for (const comment of comments) {
    const patch = patches.get(comment.path);
    if (patch === undefined || !matchesReviewAnchor(patch, comment)) {
      throw new GitHubWritePreflightError(
        "GitHub の差分で選んだ行を確認できませんでした。",
      );
    }
  }
}

const reviewThreadQuery = `query GroveReviewThread($threadId: ID!) {
  node(id: $threadId) {
    ... on PullRequestReviewThread {
      id isResolved viewerCanResolve
      pullRequest { number baseRefOid headRefOid repository { nameWithOwner } }
    }
  }
}`;
const resolveThreadMutation = `mutation GroveResolveThread($threadId: ID!) {
  resolveReviewThread(input: {threadId: $threadId}) { thread { id isResolved } }
}`;
const readyMutation = `mutation GroveMarkPullReady($pullRequestId: ID!) {
  markPullRequestReadyForReview(input: {pullRequestId: $pullRequestId}) { pullRequest { id isDraft } }
}`;
const reviewThreadSchema = graphQLData(
  z.object({
    node: z.object({
      id: z.string(),
      isResolved: z.boolean(),
      viewerCanResolve: z.boolean(),
      pullRequest: z.object({
        number: id,
        baseRefOid: sha,
        headRefOid: sha,
        repository: z.object({ nameWithOwner: z.string() }),
      }),
    }),
  }),
);

async function resolveThread(
  send: typeof gh,
  repo: string,
  action: Extract<WriteAction, { kind: "resolve" }>,
) {
  const variables = { threadId: action.threadId };
  const {
    data: { node: thread },
  } = await readResponse("graphql", reviewThreadSchema, {
    query: reviewThreadQuery,
    variables,
  });
  const pull = thread.pullRequest;
  if (
    thread.id !== action.threadId ||
    thread.isResolved ||
    !thread.viewerCanResolve ||
    pull.number !== action.number ||
    pull.repository.nameWithOwner.toLowerCase() !== repo.toLowerCase() ||
    pull.baseRefOid !== action.baseSha ||
    pull.headRefOid !== action.headSha
  ) {
    throw new GitHubWritePreflightError(
      "PR の版またはスレッドの状態が変わりました。GitHub の情報を更新してください。",
    );
  }
  const resultSchema = graphQLData(
    z.object({
      resolveReviewThread: z.object({
        thread: z.object({
          id: z.literal(action.threadId),
          isResolved: z.literal(true),
        }),
      }),
    }),
  );
  confirmResponse(
    await send("graphql", "POST", { query: resolveThreadMutation, variables }),
    resultSchema,
  );
  return `#${action.number} のスレッドを解決しました`;
}

const branchQuery = `query GroveBranch($owner: String!, $name: String!, $ref: String!) {
  repository(owner: $owner, name: $name) {
    nameWithOwner
    ref(qualifiedName: $ref) { name prefix target { oid } }
  }
}`;
const branchSchema = graphQLData(
  z.object({
    repository: z.object({
      nameWithOwner: z.string(),
      ref: z.object({
        name: z.string(),
        prefix: z.literal("refs/heads/"),
        target: z.object({ oid: sha }),
      }),
    }),
  }),
);

export async function branchSha(repo: string, branch: string): Promise<string> {
  const [, owner, name] = repositoryPath(repo).split("/");
  const {
    data: { repository },
  } = await readResponse("graphql", branchSchema, {
    query: branchQuery,
    variables: { owner, name, ref: `refs/heads/${branch}` },
  });
  if (
    repository.nameWithOwner.toLowerCase() !== repo.toLowerCase() ||
    repository.ref.name !== branch
  ) {
    throw new GitHubWritePreflightError(
      "GitHub のブランチを確認できませんでした。",
    );
  }
  return repository.ref.target.oid;
}

async function createPull(
  send: typeof gh,
  repo: string,
  repoPath: string,
  action: Extract<WriteAction, { kind: "createPull" }>,
) {
  const [baseSha, headSha] = await Promise.all([
    branchSha(repo, action.base),
    branchSha(repo, action.head),
  ]);
  if (baseSha !== action.baseSha || headSha !== action.headSha) {
    throw new GitHubWritePreflightError(
      "公開ブランチの版が変わりました。現在の版を確認してください。",
    );
  }

  const createdRef = z.object({
    ref: z.string(),
    sha,
    repo: z.object({ full_name: z.string() }),
  });
  const result = confirmResponse(
    await send(`${repoPath}/pulls`, "POST", {
      base: action.base,
      head: action.head,
      title: action.title,
      body: action.body,
      draft: action.draft,
    }),
    z.object({
      number: id,
      draft: z.literal(action.draft),
      base: createdRef,
      head: createdRef,
    }),
  );
  if (
    result.base.repo.full_name.toLowerCase() !== repo.toLowerCase() ||
    result.head.repo.full_name.toLowerCase() !== repo.toLowerCase() ||
    result.base.ref !== action.base ||
    result.head.ref !== action.head ||
    result.base.sha !== action.baseSha ||
    result.head.sha !== action.headSha
  ) {
    throw new Error(
      "GitHub が返した PR の作業先または版が確認内容と異なります。",
    );
  }
  return `https://github.com/${repo}/pull/${result.number}`;
}

const runSchema = z.object({
  id,
  head_sha: sha,
  run_attempt: id,
  status: z.string(),
  repository: z.object({ full_name: z.string() }),
});

async function rerunWorkflow(
  send: typeof gh,
  repo: string,
  repoPath: string,
  action: Extract<WriteAction, { kind: "rerun" }>,
) {
  const runPath = `${repoPath}/actions/runs/${action.runId}`;
  const run = await readResponse(runPath, runSchema);
  if (
    run.id !== action.runId ||
    run.repository.full_name.toLowerCase() !== repo.toLowerCase() ||
    run.head_sha !== action.headSha ||
    run.run_attempt !== action.attempt ||
    run.status !== "completed"
  ) {
    throw new GitHubWritePreflightError(
      "Actions の実行状態が変わりました。GitHub の情報を更新してください。",
    );
  }

  await send(`${runPath}/rerun`, "POST");
  return `GitHub が実行 ${action.runId} の再実行を受け付けました`;
}

export async function write(
  send: typeof gh,
  repo: string,
  action: WriteAction,
): Promise<string> {
  const repoPath = repositoryPath(repo);
  if (action.kind === "createPull")
    return createPull(send, repo, repoPath, action);
  if (action.kind === "resolve") return resolveThread(send, repo, action);
  if (action.kind === "rerun")
    return rerunWorkflow(send, repo, repoPath, action);
  const pullPath = `${repoPath}/pulls/${action.number}`;
  if (action.kind === "reply") {
    const comment = await readResponse(
      `${repoPath}/pulls/comments/${action.commentId}`,
      z.object({
        id,
        pull_request_url: z.string(),
        in_reply_to_id: id.nullish(),
      }),
    );
    if (
      comment.id !== action.commentId ||
      comment.pull_request_url.toLowerCase() !==
        `https://api.github.com/${pullPath}`.toLowerCase() ||
      (comment.in_reply_to_id !== null && comment.in_reply_to_id !== undefined)
    ) {
      throw new GitHubWritePreflightError(
        "この PR のスレッドの最初のコメントを確認できませんでした。",
      );
    }

    await requirePullVersion(repo, pullPath, action);
    const result = confirmResponse(
      await send(`${pullPath}/comments/${action.commentId}/replies`, "POST", {
        body: action.body,
      }),
      z.object({ id, in_reply_to_id: z.literal(action.commentId) }),
    );
    return `#${action.number} のコメントに返信しました (${result.id})`;
  }
  const pull = await requirePullVersion(repo, pullPath, action);
  if (action.kind === "ready") {
    if (!pull.draft || pull.node_id === undefined) {
      throw new GitHubWritePreflightError(
        "対象の Draft PR を確認できませんでした。GitHub の情報を更新してください。",
      );
    }
    const pullRequestId = pull.node_id;
    confirmResponse(
      await send("graphql", "POST", {
        query: readyMutation,
        variables: { pullRequestId },
      }),
      graphQLData(
        z.object({
          markPullRequestReadyForReview: z.object({
            pullRequest: z.object({
              id: z.literal(pullRequestId),
              isDraft: z.literal(false),
            }),
          }),
        }),
      ),
    );
    return `#${action.number} をレビュー可能にしました`;
  }
  if (action.kind === "rereview") {
    const reviewers = [
      ...new Set(action.reviewers.map((reviewer) => reviewer.toLowerCase())),
    ];
    const result = confirmResponse(
      await send(`${pullPath}/requested_reviewers`, "POST", { reviewers }),
      z.object({
        number: z.literal(action.number),
        requested_reviewers: z.array(z.object({ login: z.string() })),
      }),
    );
    const requested = new Set(
      result.requested_reviewers.map((reviewer) =>
        reviewer.login.toLowerCase(),
      ),
    );
    if (reviewers.some((reviewer) => !requested.has(reviewer))) {
      throw new Error(
        "GitHub の応答で指定した全員へのレビュー依頼を確認できませんでした。",
      );
    }
    return `#${action.number} のレビューを ${reviewers.length} 人に依頼しました`;
  }
  if (action.kind === "review") {
    if (action.comments?.length) {
      await requireReviewLines(pullPath, action.comments);
      await requirePullVersion(repo, pullPath, action);
    }
    const comments = action.comments?.map((comment) => ({
      path: comment.path,
      line: comment.line,
      side: comment.side,
      start_line: comment.startLine,
      start_side: comment.startSide,
      body: comment.body,
    }));
    const result = confirmResponse(
      await send(`${pullPath}/reviews`, "POST", {
        event: action.event,
        commit_id: action.headSha,
        body: action.body,
        ...(comments?.length ? { comments } : {}),
      }),
      z.object({
        id,
        state: z.literal(reviewState[action.event]),
        commit_id: z.literal(action.headSha),
      }),
    );
    return `#${action.number} にレビューを投稿しました (${result.id})`;
  }
  const result = confirmResponse(
    await send(`${pullPath}/merge`, "PUT", {
      sha: action.headSha,
      merge_method: action.method,
    }).catch((error: unknown) => {
      if (
        error instanceof GitHubRequestError &&
        error.kind === "http" &&
        (error.status === 405 || error.status === 409)
      ) {
        throw new GitHubWritePreflightError(
          `GitHub がマージを拒否しました (HTTP ${error.status})。PR を更新して版とマージ条件を確認してください。`,
        );
      }
      throw error;
    }),
    z.object({ merged: z.literal(true), sha }),
  );
  return `#${action.number} をマージしました (${result.sha})`;
}
