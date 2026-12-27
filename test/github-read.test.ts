import { errorWithMessage } from "./errorWithMessage.ts";
import { pullSummary as summarizeLink } from "../src/modules/github/links.ts";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  afterEach,
  beforeEach,
  expect,
  test,
  vi,
  type TestContext,
} from "vitest";
import { issue, logs, overview, pull } from "../src/modules/github/read.ts";
import { Service } from "../src/service.ts";

const repo = "grove-test/project";
const repository = `repos/${repo}`;
const repoUrl = `https://github.com/${repo}`;
const headSha = "c".repeat(40);
const pullSummary = {
  number: 12,
  title: "差分を確認する",
  body: null,
  state: "open",
  html_url: `${repoUrl}/pull/12`,
  user: { login: "reviewer" },
  draft: false,
};
const issueSummary = {
  number: 3,
  title: "表示を確認する",
  body: "詳細",
  state: "open",
  html_url: `${repoUrl}/issues/3`,
  user: { login: "reporter" },
};
const workflowRun = {
  id: 345,
  name: "CI",
  status: "completed",
  conclusion: "failure",
  html_url: `${repoUrl}/actions/runs/345`,
  head_sha: headSha,
  run_attempt: 2,
};

type GitHubFixture = {
  value: unknown;
  status?: number;
  method?: string;
  accept?: string;
  body?: unknown;
  variables?: unknown;
  byAccept?: Record<string, GitHubFixture>;
  nextValue?: unknown;
};

let testDir: string;
let binDir: string;

beforeEach(async () => {
  testDir = await mkdtemp(join(tmpdir(), "grove-github-read-"));
  binDir = join(testDir, "bin");
  await mkdir(binDir);
  vi.stubEnv("PATH", `${binDir}:${process.env.PATH ?? ""}`);
});

afterEach(async () => {
  vi.unstubAllEnvs();
  await rm(testDir, { force: true, recursive: true });
});

async function fakeGitHub(fixtures: Record<string, GitHubFixture>) {
  await writeFile(
    join(binDir, "gh"),
    `#!${process.execPath}
const fs = require("node:fs");
const fixtures = ${JSON.stringify(fixtures)};
const args = process.argv.slice(2);
const url = args.at(-1);
const apiOrigin = "https://api.github.com/";
const route = url?.startsWith(apiOrigin) ? fixtures[url.slice(apiOrigin.length)] : undefined;
const acceptHeader = args.find((arg) => arg.startsWith("Accept: "));
const fixture = route?.byAccept?.[acceptHeader?.slice(8)] ?? route;
const option = (name) => args[args.indexOf(name) + 1];
if (process.env.GH_DEBUG || process.env.GH_HOST || !fixture || args[0] !== "api" || option("--hostname") !== "github.com" ||
    option("--method") !== (fixture.method ?? "GET") ||
    (fixture.accept && !args.includes("Accept: " + fixture.accept))) {
  process.exit(2);
}
if (fixture.body !== undefined || fixture.variables !== undefined) {
  const assert = require("node:assert/strict");
  assert.equal(option("--input"), "-");
  const body = JSON.parse(fs.readFileSync(0, "utf8"));
  if (fixture.variables !== undefined) assert.deepEqual(body.variables, fixture.variables);
  else assert.deepEqual(body, fixture.body);
}
const status = fixture.status ?? 200;
process.stdout.write("HTTP/2.0 " + status + "\\nContent-Type: application/json\\n\\r\\n");
let value = fixture.value;
if (fixture.nextValue !== undefined) {
  const marker = __filename + ".seen";
  if (fs.existsSync(marker)) value = fixture.nextValue;
  else fs.writeFileSync(marker, "");
}
process.stdout.write(typeof value === "string" ? value : JSON.stringify(value));
process.exitCode = status >= 400 ? 1 : 0;
`,
    { mode: 0o700 },
  );
}

function desktopService(context: TestContext) {
  const service = new Service(":memory:", () => {});
  context.onTestFinished(() => service.store.db.close());
  return service.api;
}

test("GitHub から PR と Issue と Actions を取得し、PR は Issue に重複させない", async (context) => {
  vi.stubEnv("GH_DEBUG", "api");
  vi.stubEnv("GH_HOST", "other.invalid");
  await fakeGitHub({
    [`${repository}/pulls?state=open&per_page=30`]: { value: [pullSummary] },
    [`${repository}/issues?state=open&per_page=30`]: {
      value: [issueSummary, { ...pullSummary, pull_request: {} }],
    },
    [`${repository}/actions/runs?per_page=30`]: {
      value: { total_count: 1, workflow_runs: [workflowRun] },
    },
  });
  await expect(desktopService(context).githubOverview(repo)).resolves.toEqual({
    pulls: [
      {
        number: 12,
        title: "差分を確認する",
        body: "",
        state: "open",
        url: `${repoUrl}/pull/12`,
        author: "reviewer",
        draft: false,
      },
    ],
    issues: [
      {
        number: 3,
        title: "表示を確認する",
        body: "詳細",
        state: "open",
        url: `${repoUrl}/issues/3`,
        author: "reporter",
      },
    ],
    runs: [
      {
        id: 345,
        name: "CI",
        status: "completed",
        conclusion: "failure",
        url: `${repoUrl}/actions/runs/345`,
        headSha,
        attempt: 2,
      },
    ],
    incomplete: false,
  });
});

const baseSha = "b".repeat(40);
const diff =
  "diff --git a/readme b/readme\n--- a/readme\n+++ b/readme\n@@ -1 +1 @@\n-before\n+after\n";
const details = {
  ...pullSummary,
  changed_files: 1,
  merged: false,
  base: { sha: baseSha, ref: "main", repo: { full_name: repo } },
  head: {
    sha: headSha,
    ref: "change",
    repo: { full_name: "fork-owner/project" },
  },
};
async function fakePull({
  ciDenied,
  moved,
  diffStatus,
  line = 1,
}: {
  line?: number | null;
  ciDenied?: boolean;
  moved?: boolean;
  diffStatus?: number;
} = {}) {
  await fakeGitHub({
    [`${repository}/pulls/12`]: {
      value: details,
      byAccept: {
        "application/vnd.github.diff": { value: diff, status: diffStatus },
      },
      nextValue: moved
        ? { ...details, head: { ...details.head, sha: "d".repeat(40) } }
        : undefined,
    },
    graphql: {
      method: "POST",
      variables: { owner: "grove-test", name: "project", number: 12 },
      value: {
        data: {
          repository: {
            nameWithOwner: repo,
            pullRequest: {
              number: 12,
              baseRefOid: baseSha,
              reviewDecision: "APPROVED",
              mergeable: "MERGEABLE",
              reviews: {
                pageInfo: { hasPreviousPage: false },
                nodes: [
                  {
                    author: { login: "reviewer" },
                    state: "APPROVED",
                    body: "確認しました",
                    submittedAt: "2026-01-01T00:00:00Z",
                    commit: { oid: headSha },
                  },
                ],
              },
              headRefOid: headSha,
              reviewThreads: {
                pageInfo: { hasNextPage: false },
                nodes: [
                  {
                    id: "PRRT_review",
                    path: "readme",
                    line,
                    diffSide: "LEFT",
                    startLine: null,
                    startDiffSide: null,
                    isResolved: false,
                    isOutdated: false,
                    comments: {
                      pageInfo: { hasNextPage: false },
                      nodes: [
                        {
                          fullDatabaseId: "3000000000",
                          body: "この行の確認",
                          author: { login: "reviewer" },
                          url: `${repoUrl}/pull/12#discussion_r3000000000`,
                        },
                      ],
                    },
                  },
                ],
              },
            },
          },
        },
      },
    },
    [`${repository}/commits/${headSha}/check-runs?per_page=30`]: {
      status: ciDenied ? 403 : 200,
      value: {
        total_count: 1,
        check_runs: [
          {
            id: 23,
            name: "tests",
            status: "completed",
            conclusion: "failure",
            html_url: "https://ci.example.invalid/check/23",
          },
        ],
      },
    },
    [`${repository}/commits/${headSha}/status?per_page=30`]: {
      status: ciDenied ? 403 : 200,
      value: {
        sha: headSha,
        total_count: 1,
        statuses: [{ id: 21, context: "preflight", state: "success" }],
      },
    },
    [`${repository}/actions/runs?head_sha=${headSha}&per_page=30`]: {
      status: ciDenied ? 404 : 200,
      value: { total_count: 1, workflow_runs: [workflowRun] },
    },
  });
}

test.each([
  {
    scenario: "表示した版から差分、行スレッド、CI を取得する",
    ciDenied: false,
  },
  {
    scenario: "CI 閲覧権限がないときも差分と行スレッドを取得する",
    ciDenied: true,
  },
])("PR 詳細の $scenario", async ({ ciDenied }) => {
  await fakePull({ ciDenied });
  await expect(pull(repo, 12)).resolves.toMatchObject({
    number: 12,
    baseSha,
    headSha,
    baseRef: "main",
    headRef: "change",
    headRepo: "fork-owner/project",
    diff,
    reviews: [
      { state: "APPROVED", body: "確認しました", commit: { oid: headSha } },
    ],
    threads: [
      {
        id: "PRRT_review",
        path: "readme",
        line: 1,
        side: "LEFT",
        startLine: null,
        startSide: null,
        isResolved: false,
        isOutdated: false,
        comments: [
          {
            id: 3000000000,
            body: "この行の確認",
            author: "reviewer",
            url: `${repoUrl}/pull/12#discussion_r3000000000`,
          },
        ],
      },
    ],
    runs: ciDenied ? [] : [{ id: 345, attempt: 2, headSha }],
    checks: ciDenied
      ? []
      : [
          {
            id: 23,
            name: "tests",
            status: "completed",
            conclusion: "failure",
            url: null,
          },
          {
            id: 21,
            name: "preflight",
            status: "completed",
            conclusion: "success",
            url: null,
          },
        ],
    incomplete: ciDenied,
  });
});

test("取得中に PR のヘッドが変わったときは詳細を表示しない", async () => {
  await fakePull({ moved: true });
  await expect(pull(repo, 12)).rejects.toThrow(
    errorWithMessage("PR の版が変わりました"),
  );
});

test("Issue を番号で開くと本文と GitHub で確認するリンクを返す", async (context) => {
  await fakeGitHub({ [`${repository}/issues/3`]: { value: issueSummary } });
  await expect(desktopService(context).githubIssue(repo, 3)).resolves.toEqual({
    number: 3,
    title: "表示を確認する",
    body: "詳細",
    state: "open",
    url: `${repoUrl}/issues/3`,
    author: "reporter",
  });
});

test.each([
  ["別の番号", { number: 4 }],
  ["PR を返す", { pull_request: {} }],
  [
    "別リポジトリの URL",
    { html_url: "https://github.com/other/project/issues/3" },
  ],
])("Issue の照会に対する %s を採用しない", async (_reason, override) => {
  await fakeGitHub({
    [`${repository}/issues/3`]: { value: { ...issueSummary, ...override } },
  });
  await expect(issue(repo, 3)).rejects.toThrow(
    errorWithMessage(
      "要求した GitHub リポジトリと Issue を確認できませんでした",
    ),
  );
});

test.each([
  ["中断した JSON", "{", "GitHub の応答を読み取れませんでした"],
  [
    "本文の型が違う応答",
    { ...issueSummary, body: 7 },
    "GitHub の応答形式を確認できませんでした",
  ],
  ["サーバーエラー", {}, "GitHub が要求を完了できませんでした (HTTP 500)"],
])(
  "Issue の照会で %s が起きても本文を補わない",
  async (_reason, value, message) => {
    await fakeGitHub({
      [`${repository}/issues/3`]: {
        value,
        status: message.includes("HTTP 500") ? 500 : 200,
      },
    });
    await expect(issue(repo, 3)).rejects.toThrow(errorWithMessage(message));
  },
);

test("Actions の失敗ログを開くと選択した試行の失敗ジョブだけを取得する", async (context) => {
  const url = `${repoUrl}/actions/runs/345/job/79`;
  await fakeGitHub({
    [`${repository}/actions/runs/345/attempts/2/jobs?per_page=30`]: {
      value: {
        total_count: 2,
        jobs: [
          {
            id: 78,
            run_id: 345,
            name: "準備",
            html_url: `${repoUrl}/actions/runs/345/job/78`,
            conclusion: "success",
          },
          {
            id: 79,
            run_id: 345,
            name: "実行",
            html_url: url,
            conclusion: "failure",
          },
        ],
      },
    },
    [`${repository}/actions/jobs/79/logs`]: { value: "workflow failed\n" },
  });
  await expect(
    desktopService(context).githubLogs(repo, 345, 2),
  ).resolves.toEqual({
    jobs: [{ id: 79, name: "実行", url, log: "workflow failed\n" }],
    incomplete: false,
  });
});

test("異なる実行のジョブが混ざっていれば Actions のログを取得しない", async () => {
  const url = `${repoUrl}/actions/runs/346/job/79`;
  await fakeGitHub({
    [`${repository}/actions/runs/345/attempts/2/jobs?per_page=30`]: {
      value: {
        total_count: 1,
        jobs: [
          {
            id: 79,
            run_id: 346,
            name: "別の実行",
            html_url: url,
            conclusion: "failure",
          },
        ],
      },
    },
  });
  await expect(logs(repo, 345, 2)).rejects.toThrow(
    errorWithMessage("要求した GitHub Actions のジョブを確認できませんでした"),
  );
});

test("一部のログしか取得できない場合も末尾の絵文字を途中から表示しない", async () => {
  const url = `${repoUrl}/actions/runs/345/job/79`;
  const tail = "処".repeat(65_535);
  await fakeGitHub({
    [`${repository}/actions/runs/345/attempts/2/jobs?per_page=30`]: {
      value: {
        total_count: 1,
        jobs: [
          {
            id: 79,
            run_id: 345,
            name: "実行",
            html_url: url,
            conclusion: "failure",
          },
        ],
      },
    },
    [`${repository}/actions/jobs/79/logs`]: { value: "🟩" + tail },
  });
  await expect(logs(repo, 345, 2)).resolves.toEqual({
    jobs: [{ id: 79, name: "実行", url, log: tail }],
    incomplete: true,
  });
});

test("失敗ログの既知の認証情報と端末制御文字を表示しない", async () => {
  const fakeToken = "test-grove-local-token";
  const fakeGitHubToken = "ghp_0123456789abcdef0123456789abcdef0123";
  vi.stubEnv("GH_TOKEN", fakeToken);
  const url = `${repoUrl}/actions/runs/345/job/79`;
  await fakeGitHub({
    [`${repository}/actions/runs/345/attempts/2/jobs?per_page=30`]: {
      value: {
        total_count: 1,
        jobs: [
          {
            id: 79,
            run_id: 345,
            name: "実行",
            html_url: url,
            conclusion: "failure",
          },
        ],
      },
    },
    [`${repository}/actions/jobs/79/logs`]: {
      value: `\x1b[31m起動失敗\x1b[0m\r\n${fakeToken}\n${fakeGitHubToken}\nAuthorization: Basic sample\nteam@example.invalid\n`,
    },
  });
  await expect(logs(repo, 345, 2)).resolves.toEqual({
    jobs: [
      {
        id: 79,
        name: "実行",
        url,
        log: "起動失敗\n***\n***\nAuthorization: ***\n***\n",
      },
    ],
    incomplete: false,
  });
});

test("Actions の一部ログが期限切れでも取得できたログを上限内で表示する", async () => {
  const url = `${repoUrl}/actions/runs/345/job/79`;
  const job = {
    id: 79,
    run_id: 345,
    name: "実行",
    html_url: url,
    conclusion: "failure",
  };
  await fakeGitHub({
    [`${repository}/actions/runs/345/attempts/2/jobs?per_page=30`]: {
      value: {
        total_count: 2,
        jobs: [
          job,
          { ...job, id: 80, html_url: `${repoUrl}/actions/runs/345/job/80` },
        ],
      },
    },
    [`${repository}/actions/jobs/79/logs`]: {
      value: "a".repeat(65_536) + "failure at the end\n",
    },
    [`${repository}/actions/jobs/80/logs`]: {
      value: { message: "fixture private error" },
      status: 410,
    },
  });
  const result = await logs(repo, 345, 2);
  expect(result.jobs).toHaveLength(1);
  expect(result.jobs[0]?.log).toHaveLength(65_536);
  expect(result.jobs[0]?.log.endsWith("failure at the end\n")).toBe(true);
  expect(result.incomplete).toBe(true);
});

test("Actions の閲覧権限がないときも概要に PR と Issue を表示する", async () => {
  await fakeGitHub({
    [`${repository}/pulls?state=open&per_page=30`]: { value: [pullSummary] },
    [`${repository}/issues?state=open&per_page=30`]: { value: [issueSummary] },
    [`${repository}/actions/runs?per_page=30`]: {
      value: { message: "denied" },
      status: 403,
    },
  });
  await expect(overview(repo)).resolves.toMatchObject({
    pulls: [{ number: 12 }],
    issues: [{ number: 3 }],
    runs: [],
    incomplete: true,
  });
});

test("GitHub の差分取得上限を超えても行スレッドと CI を開ける", async () => {
  await fakePull({ diffStatus: 406 });
  await expect(pull(repo, 12)).resolves.toMatchObject({
    diff: "",
    threads: [{ id: "PRRT_review" }],
    checks: [{ id: 23 }, { id: 21 }],
    incomplete: true,
  });
});

test("CI の閲覧権限がなくても取得済みの未解決件数を保つ", async () => {
  await fakePull({ ciDenied: true });
  expect(summarizeLink(repo, await pull(repo, 12))).toMatchObject({
    unresolved: 1,
    ci: "—",
  });
});

test("Issues の閲覧権限がなくても PR と Actions を表示する", async () => {
  await fakeGitHub({
    [`${repository}/pulls?state=open&per_page=30`]: { value: [pullSummary] },
    [`${repository}/issues?state=open&per_page=30`]: {
      value: { message: "denied" },
      status: 403,
    },
    [`${repository}/actions/runs?per_page=30`]: {
      value: { total_count: 1, workflow_runs: [workflowRun] },
    },
  });
  await expect(overview(repo)).resolves.toMatchObject({
    pulls: [{ number: 12 }],
    issues: [],
    runs: [{ id: 345 }],
    incomplete: true,
  });
});

test("先頭30件が PR でも次のページの Issue を表示する", async () => {
  const path = repository + "/issues?state=open&per_page=30";
  await fakeGitHub({
    [repository + "/pulls?state=open&per_page=30"]: { value: [] },
    [path]: {
      value: Array.from({ length: 30 }, (_, index) => ({
        ...pullSummary,
        number: index + 100,
        pull_request: {},
      })),
    },
    [path + "&page=2"]: { value: [issueSummary] },
    [repository + "/actions/runs?per_page=30"]: {
      value: { total_count: 0, workflow_runs: [] },
    },
  });
  expect((await overview(repo)).issues.map((item) => item.number)).toEqual([3]);
});

test("送信先の確認には PR 本体だけを取得し、リポジトリの違いを拒否する", async () => {
  const { pullTarget } = await import("../src/modules/github/read.ts");
  const metadata = {
    ...pullSummary,
    base: { repo: { full_name: repo }, sha: headSha, ref: "main" },
    head: { repo: { full_name: repo }, sha: headSha, ref: "fix" },
    merged: false,
    changed_files: 1,
  };
  await fakeGitHub({
    [repository + "/pulls/12"]: {
      value: metadata,
      nextValue: {
        ...metadata,
        base: { ...metadata.base, repo: { full_name: "other/repo" } },
      },
    },
  });
  expect(await pullTarget(repo, 12)).toMatchObject({
    headSha,
    headRef: "fix",
    headRepo: repo,
  });
  await expect(pullTarget(repo, 12)).rejects.toThrow(
    errorWithMessage("リポジトリ"),
  );
});

test("行番号がないレビュースレッドも PR の差分と一緒に取得できる", async () => {
  await fakePull({ line: null });
  await expect(pull(repo, 12)).resolves.toMatchObject({
    diff,
    threads: [
      {
        id: "PRRT_review",
        path: "readme",
        line: null,
        comments: [{ id: 3000000000 }],
      },
    ],
  });
});
