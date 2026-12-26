import { stripVTControlCharacters } from "node:util";
import { z } from "zod";
import { gh, GitHubRequestError, repositoryPath } from "./client.ts";
import { repository } from "./links.ts";

const pageSize = 30;
const commentsPerThread = 20;
const maxFailedJobLogs = 5;
const maxJobLogCharacters = 65_536;
const positiveId = z.number().int().positive();
const sha = z.string().regex(/^[a-f\d]{40}$/);
const gitHubUrl = z.string().refine((value) => {
  const url = URL.parse(value);
  return url?.origin === "https://github.com" && !url.username && !url.password;
});
const actor = z.object({ login: z.string() }).nullable();
const issueSchema = z.object({
  number: positiveId,
  title: z.string(),
  body: z.string().nullable(),
  state: z.string(),
  html_url: gitHubUrl,
  user: actor,
  pull_request: z.object({}).optional(),
});
const pullSummarySchema = issueSchema.extend({ draft: z.boolean() });
const runSchema = z.object({
  id: positiveId,
  name: z.string().nullable(),
  status: z.string(),
  conclusion: z.string().nullable(),
  html_url: gitHubUrl,
  head_sha: sha,
  run_attempt: positiveId,
});
const runsSchema = z.object({
  total_count: z.number().int().nonnegative(),
  workflow_runs: z.array(runSchema).max(pageSize),
});

function summarizeIssue(issue: z.infer<typeof issueSchema>) {
  return {
    number: issue.number,
    title: issue.title,
    body: issue.body ?? "",
    state: issue.state,
    url: issue.html_url,
    author: issue.user?.login ?? "",
  };
}

function summarizePull(pull: z.infer<typeof pullSummarySchema>) {
  return { ...summarizeIssue(pull), draft: pull.draft };
}

function summarizeRun(run: z.infer<typeof runSchema>) {
  return {
    id: run.id,
    name: run.name ?? "",
    status: run.status,
    conclusion: run.conclusion,
    url: run.html_url,
    headSha: run.head_sha,
    attempt: run.run_attempt,
  };
}

async function fetchJson<T>(
  endpoint: string,
  schema: z.ZodType<T>,
  graphql?: { query: string; variables: Record<string, unknown> },
): Promise<T> {
  const raw = await gh(endpoint, graphql ? "POST" : "GET", graphql);
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    throw new Error("GitHub の応答を読み取れませんでした");
  }
  const parsed = schema.safeParse(value);
  if (!parsed.success)
    throw new Error("GitHub の応答形式を確認できませんでした");
  return parsed.data;
}

async function fetchOptional<T>(
  endpoint: string,
  schema: z.ZodType<T>,
): Promise<T | null> {
  try {
    return await fetchJson(endpoint, schema);
  } catch (error) {
    if (
      error instanceof GitHubRequestError &&
      (error.status === 403 || error.status === 404)
    ) {
      return null;
    }
    throw error;
  }
}

export type GitHubIssueSummary = ReturnType<typeof summarizeIssue>;
export type GitHubPullSummary = ReturnType<typeof summarizePull>;
export type GitHubRun = ReturnType<typeof summarizeRun>;

// Bound sequential requests even when every open item is a pull request.
const maxIssuePages = 5;
async function openIssues(path: string) {
  const issues: GitHubIssueSummary[] = [];
  for (let page = 1; page <= maxIssuePages; page++) {
    const rows = await fetchOptional(
      page === 1 ? path : path + "&page=" + page,
      z.array(issueSchema).max(pageSize),
    );
    if (!rows) return { issues, incomplete: true, available: page > 1 };
    for (const row of rows)
      if (!row.pull_request) issues.push(summarizeIssue(row));
    if (issues.length >= pageSize || rows.length < pageSize)
      return {
        issues: issues.slice(0, pageSize),
        incomplete: issues.length > pageSize || rows.length === pageSize,
        available: true,
      };
  }
  return { issues, incomplete: true, available: true };
}
export async function overview(repo: string) {
  const root = repositoryPath(repo);
  const open = `state=open&per_page=${pageSize}`;
  const [pulls, issues, runs] = await Promise.all([
    fetchOptional(
      `${root}/pulls?${open}`,
      z.array(pullSummarySchema).max(pageSize),
    ),
    openIssues(`${root}/issues?${open}`),
    fetchOptional(`${root}/actions/runs?per_page=${pageSize}`, runsSchema),
  ]);
  if (!pulls && !issues.available && !runs)
    throw Error("GitHub のリポジトリと閲覧権限を確認してください。");
  return {
    pulls: pulls?.map(summarizePull) ?? [],
    issues: issues.issues,
    runs: runs?.workflow_runs.map(summarizeRun) ?? [],
    incomplete:
      pulls === null ||
      issues.incomplete ||
      pulls.length === pageSize ||
      runs === null ||
      runs.total_count > runs.workflow_runs.length,
  };
}

export type GitHubOverview = Awaited<ReturnType<typeof overview>>;

const refSchema = z.object({ sha, ref: z.string().min(1) });
const pullSchema = pullSummarySchema.extend({
  base: refSchema.extend({ repo: z.object({ full_name: z.string() }) }),
  head: refSchema.extend({
    repo: z.object({ full_name: repository }).nullish(),
  }),
  merged: z.boolean(),
  changed_files: z.number().int().nonnegative(),
});
const side = z.enum(["LEFT", "RIGHT"]);
const pageInfo = z.object({ hasNextPage: z.boolean() });
const reviewCommentSchema = z.object({
  fullDatabaseId: z.union([
    positiveId,
    z
      .string()
      .regex(/^[1-9]\d*$/)
      .transform(Number)
      .pipe(positiveId),
  ]),
  body: z.string(),
  author: actor,
  url: gitHubUrl,
});
const reviewThreadSchema = z.object({
  id: z.string().min(1),
  path: z.string().min(1),
  line: positiveId.nullable(),
  diffSide: side,
  startLine: positiveId.nullable(),
  startDiffSide: side.nullable(),
  isResolved: z.boolean(),
  isOutdated: z.boolean(),
  comments: z.object({
    pageInfo,
    nodes: z.array(reviewCommentSchema).max(commentsPerThread),
  }),
});
const threadResponseSchema = z.object({
  data: z.object({
    repository: z.object({
      nameWithOwner: z.string(),
      pullRequest: z.object({
        number: positiveId,
        baseRefOid: sha,
        headRefOid: sha,
        reviewDecision: z.string().nullable(),
        mergeable: z.string(),
        reviews: z.object({
          pageInfo: z.object({ hasPreviousPage: z.boolean() }),
          nodes: z
            .array(
              z.object({
                author: actor,
                state: z.string(),
                body: z.string(),
                submittedAt: z.string().nullable(),
                commit: z.object({ oid: sha }).nullable(),
              }),
            )
            .max(pageSize),
        }),
        reviewThreads: z.object({
          pageInfo,
          nodes: z.array(reviewThreadSchema).max(pageSize),
        }),
      }),
    }),
  }),
});

const reviewThreadQuery = `
  query GroveReviewThreads($owner: String!, $name: String!, $number: Int!) {
    repository(owner: $owner, name: $name) {
      nameWithOwner
      pullRequest(number: $number) {
        number baseRefOid headRefOid reviewDecision mergeable
        reviews(last: ${pageSize}) { pageInfo { hasPreviousPage } nodes { author { login } state body submittedAt commit { oid } } }
        reviewThreads(first: ${pageSize}) {
          pageInfo { hasNextPage }
          nodes {
            id path line diffSide startLine startDiffSide isResolved isOutdated
            comments(first: ${commentsPerThread}) {
              pageInfo { hasNextPage }
              nodes { fullDatabaseId body author { login } url }
            }
          }
        }
      }
    }
  }
`;

const checksSchema = z.object({
  total_count: z.number().int().nonnegative(),
  check_runs: z
    .array(
      z.object({
        id: positiveId,
        name: z.string(),
        status: z.string(),
        conclusion: z.string().nullable(),
        html_url: z.string().nullable(),
      }),
    )
    .max(pageSize),
});
const commitStatusSchema = z.object({
  sha,
  total_count: z.number().int().nonnegative(),
  statuses: z
    .array(
      z.object({
        id: positiveId,
        context: z.string(),
        state: z.string(),
      }),
    )
    .max(pageSize),
});

function summarizeThread(thread: z.infer<typeof reviewThreadSchema>) {
  return {
    id: thread.id,
    path: thread.path,
    line: thread.line,
    side: thread.diffSide,
    startLine: thread.startLine,
    startSide: thread.startDiffSide,
    isResolved: thread.isResolved,
    isOutdated: thread.isOutdated,
    comments: thread.comments.nodes.map((comment) => ({
      id: comment.fullDatabaseId,
      body: comment.body,
      author: comment.author?.login ?? "",
      url: comment.url,
    })),
  };
}

export type GitHubReviewThread = ReturnType<typeof summarizeThread>;
export type GitHubCheck = {
  id: number;
  name: string;
  status: string;
  conclusion: string | null;
  url: string | null;
};

function verifyPull(
  metadata: z.infer<typeof pullSchema>,
  repo: string,
  number: number,
) {
  if (
    metadata.number !== number ||
    metadata.base.repo.full_name.toLowerCase() !== repo.toLowerCase()
  ) {
    throw new Error("要求した GitHub リポジトリと PR を確認できませんでした");
  }
}

async function fetchPullDiff(pullPath: string): Promise<string | null> {
  try {
    return await gh(
      pullPath,
      "GET",
      undefined,
      "application/vnd.github.diff",
      true,
    );
  } catch (error) {
    if (
      error instanceof GitHubRequestError &&
      (error.kind === "size" || error.status === 406)
    ) {
      return null;
    }
    throw error;
  }
}

async function pullMetadata(repo: string, number: number) {
  const metadata = await fetchJson(
    `${repositoryPath(repo)}/pulls/${positiveId.parse(number)}`,
    pullSchema,
  );
  verifyPull(metadata, repo, number);
  return metadata;
}
function summarizeTarget(last: z.infer<typeof pullSchema>) {
  return {
    ...summarizePull(last),
    state: last.merged ? "merged" : last.state,
    baseSha: last.base.sha,
    headSha: last.head.sha,
    baseRef: last.base.ref,
    headRef: last.head.ref,
    headRepo: last.head.repo?.full_name ?? null,
  };
}
export async function pullTarget(repo: string, number: number) {
  return summarizeTarget(await pullMetadata(repo, number));
}

export async function pull(repo: string, number: number) {
  const root = repositoryPath(repo);
  const pullPath = `${root}/pulls/${positiveId.parse(number)}`;
  const first = await pullMetadata(repo, number);
  const [owner, name] = repo.split("/");
  const [diff, threadResult, checks, commitStatus, runs] = await Promise.all([
    fetchPullDiff(pullPath),
    fetchJson("graphql", threadResponseSchema, {
      query: reviewThreadQuery,
      variables: { owner, name, number },
    }),
    fetchOptional(
      `${root}/commits/${first.head.sha}/check-runs?per_page=${pageSize}`,
      checksSchema,
    ),
    fetchOptional(
      `${root}/commits/${first.head.sha}/status?per_page=${pageSize}`,
      commitStatusSchema,
    ),
    fetchOptional(
      `${root}/actions/runs?head_sha=${first.head.sha}&per_page=${pageSize}`,
      runsSchema,
    ),
  ]);
  const last = await pullMetadata(repo, number);
  const graphRepository = threadResult.data.repository;
  const graphPull = graphRepository.pullRequest;
  if (
    graphRepository.nameWithOwner.toLowerCase() !== repo.toLowerCase() ||
    graphPull.number !== number ||
    graphPull.baseRefOid !== first.base.sha ||
    graphPull.headRefOid !== first.head.sha ||
    last.base.sha !== first.base.sha ||
    last.head.sha !== first.head.sha ||
    last.base.ref !== first.base.ref ||
    last.head.ref !== first.head.ref ||
    last.head.repo?.full_name.toLowerCase() !==
      first.head.repo?.full_name.toLowerCase() ||
    last.changed_files !== first.changed_files ||
    (commitStatus !== null && commitStatus.sha !== first.head.sha) ||
    runs?.workflow_runs.some((run) => run.head_sha !== first.head.sha)
  ) {
    throw new Error(
      "PR の版が変わりました。GitHub の情報を更新して確認してください",
    );
  }

  const diffFileCount = diff?.match(/(?:^|\n)diff --git /g)?.length ?? 0;
  const diffIncomplete =
    diff === null ||
    diffFileCount !== last.changed_files ||
    (diff !== "" && !diff.startsWith("diff --git "));
  const reviewThreads = graphPull.reviewThreads;
  const pullChecks: GitHubCheck[] = (checks?.check_runs ?? []).map((check) => ({
    id: check.id,
    name: check.name,
    status: check.status,
    conclusion: check.conclusion,
    url: gitHubUrl.safeParse(check.html_url).data ?? null,
  }));
  pullChecks.push(
    ...(commitStatus?.statuses ?? []).map((status) => ({
      id: status.id,
      name: status.context,
      status: status.state === "pending" ? "in_progress" : "completed",
      conclusion: status.state === "pending" ? null : status.state,
      url: null,
    })),
  );
  const ciIncomplete =
    checks === null ||
    checks.total_count > checks.check_runs.length ||
    commitStatus === null ||
    commitStatus.total_count > commitStatus.statuses.length ||
    runs === null ||
    runs.total_count > runs.workflow_runs.length;
  return {
    ...summarizeTarget(last),
    diff: diffIncomplete ? "" : (diff ?? ""),
    reviews: graphPull.reviews.nodes,
    reviewDecision: graphPull.reviewDecision,
    mergeable: graphPull.mergeable,
    threads: reviewThreads.nodes.map(summarizeThread),
    checks: pullChecks,
    runs: runs?.workflow_runs.map(summarizeRun) ?? [],
    incomplete:
      graphPull.reviews.pageInfo.hasPreviousPage ||
      diffIncomplete ||
      reviewThreads.pageInfo.hasNextPage ||
      reviewThreads.nodes.some(
        (thread) => thread.comments.pageInfo.hasNextPage,
      ) ||
      ciIncomplete,
    ciIncomplete,
    threadsIncomplete: reviewThreads.pageInfo.hasNextPage,
  };
}

export type GitHubPull = Awaited<ReturnType<typeof pull>>;

export async function issue(
  repo: string,
  number: number,
): Promise<GitHubIssueSummary> {
  const root = repositoryPath(repo);
  const details = await fetchJson(
    `${root}/issues/${positiveId.parse(number)}`,
    issueSchema,
  );
  const expectedUrl = `https://github.com/${repo}/issues/${number}`;
  if (
    details.number !== number ||
    details.pull_request ||
    details.html_url.toLowerCase() !== expectedUrl.toLowerCase()
  ) {
    throw new Error(
      "要求した GitHub リポジトリと Issue を確認できませんでした",
    );
  }
  return summarizeIssue(details);
}

const jobsSchema = z.object({
  total_count: z.number().int().nonnegative(),
  jobs: z
    .array(
      z.object({
        id: positiveId,
        run_id: positiveId,
        name: z.string(),
        html_url: gitHubUrl,
        conclusion: z.string().nullable(),
      }),
    )
    .max(pageSize),
});

function cleanActionsLog(raw: string): string {
  let text = stripVTControlCharacters(raw)
    .replaceAll("\r\n", "\n")
    .replaceAll("\r", "\n");
  for (const token of [process.env.GH_TOKEN, process.env.GITHUB_TOKEN]) {
    if (token) text = text.replaceAll(token, "***");
  }
  return text
    .replace(
      /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/g,
      "***",
    )
    .replace(/\b(?:gh[pours]_[a-z\d]{12,}|github_pat_[a-z\d_]{12,})\b/gi, "***")
    .replace(/\b(?:AKIA|ASIA)[A-Z\d]{16}\b/g, "***")
    .replace(/\beyJ[a-z\d_-]{8,}\.[a-z\d_-]+\.[a-z\d_-]+\b/gi, "***")
    .replace(/\b(https?:\/\/)[^\s/@]+@/gi, "$1***@")
    .replace(
      /\b(authorization|password|passwd|api[_-]?key|client[_-]?secret|access[_-]?token)[ \t]*([:=])[^\n]*/gi,
      "$1$2 ***",
    )
    .replace(/\b[a-z\d._%+-]{1,64}@[a-z\d.-]{1,253}\.[a-z]{2,63}\b/gi, "***");
}

export async function logs(repo: string, runId: number, attempt: number) {
  const root = repositoryPath(repo);
  const jobs = await fetchJson(
    `${root}/actions/runs/${positiveId.parse(runId)}/attempts/${positiveId.parse(attempt)}/jobs?per_page=${pageSize}`,
    jobsSchema,
  );
  if (jobs.jobs.some((job) => job.run_id !== runId)) {
    throw new Error("要求した GitHub Actions のジョブを確認できませんでした");
  }
  const failureConclusions = [
    "failure",
    "timed_out",
    "startup_failure",
    "action_required",
  ];
  const failures = jobs.jobs.filter(
    (job) => job.conclusion && failureConclusions.includes(job.conclusion),
  );
  const downloads = await Promise.allSettled(
    failures.slice(0, maxFailedJobLogs).map(async (job) => {
      const text = cleanActionsLog(
        await gh(
          `${root}/actions/jobs/${job.id}/logs`,
          "GET",
          undefined,
          undefined,
          true,
        ),
      );
      const start = Math.max(0, text.length - maxJobLogCharacters);
      const first = text.charCodeAt(start);
      const log = text.slice(
        first >= 0xdc00 && first <= 0xdfff ? start + 1 : start,
      );
      return {
        id: job.id,
        name: cleanActionsLog(job.name),
        url: job.html_url,
        log,
        incomplete: start !== 0,
      };
    }),
  );
  return {
    jobs: downloads.flatMap((download) => {
      if (download.status === "rejected") return [];
      const { incomplete: _incomplete, ...job } = download.value;
      return [job];
    }),
    incomplete:
      jobs.total_count > jobs.jobs.length ||
      failures.length > maxFailedJobLogs ||
      downloads.some(
        (download) =>
          download.status === "rejected" || download.value.incomplete,
      ),
  };
}

export type GitHubLogs = Awaited<ReturnType<typeof logs>>;
