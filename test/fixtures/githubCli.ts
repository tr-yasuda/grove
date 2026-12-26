import { chmodSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export const repository = "grove-test/project";
export const pullTitle = "Preserve account settings";
export const pullUrl = `https://github.com/${repository}/pull/12`;
export const reviewComment =
  "Keep the previously saved locale when refreshing.";
export const outdatedComment = "This finding refers to an earlier version.";

export function installGitHubCli(
  scratch: string,
  versions: { base: string; head: string; diff: string },
) {
  const bin = join(scratch, "bin");
  mkdirSync(bin);
  const root = `repos/${repository}`;
  const summary = {
    number: 12,
    title: pullTitle,
    body: "Refresh the settings without losing the current selection.",
    state: "open",
    html_url: pullUrl,
    user: { login: "contributor" },
    draft: false,
  };
  const run = {
    id: 44,
    name: "Build and test",
    status: "completed",
    conclusion: "failure",
    html_url: `https://github.com/${repository}/actions/runs/44`,
    head_sha: versions.head,
    run_attempt: 1,
  };
  const thread = {
    path: "settings.ts",
    line: 1,
    startLine: null,
    startDiffSide: null,
    diffSide: "RIGHT",
    isResolved: false,
  };
  const reviewThreads = [
    { id: "PRRT_current", body: reviewComment, isOutdated: false },
    { id: "PRRT_outdated", body: outdatedComment, isOutdated: true },
  ].map(({ id, body, isOutdated }, index) => ({
    ...thread,
    id,
    isOutdated,
    comments: {
      pageInfo: { hasNextPage: false },
      nodes: [
        {
          fullDatabaseId: String(100 + index),
          body,
          author: { login: "reviewer" },
          url: `${pullUrl}#discussion_r${100 + index}`,
        },
      ],
    },
  }));
  const runs = { total_count: 1, workflow_runs: [run] };
  const routes = {
    user: { id: 12, login: "test-account" },
    [`${root}/pulls/12/reviews`]: {
      id: 321,
      state: "COMMENTED",
      commit_id: versions.head,
    },
    [`${root}/pulls/12/merge`]: { merged: true, sha: versions.head },
    [`${root}/pulls?state=open&per_page=30`]: [summary],
    [`${root}/issues/11`]: {
      ...summary,
      number: 11,
      title: "作成時の題名",
      body: "作成時の本文",
      html_url: `https://github.com/${repository}/issues/11`,
    },
    [`${root}/issues?state=open&per_page=30`]: [],
    [`${root}/actions/runs?per_page=30`]: runs,
    [`${root}/pulls/12`]: {
      ...summary,
      changed_files: 1,
      merged: false,
      mergeable: true,
      base: {
        sha: versions.base,
        ref: "main",
        repo: { full_name: repository },
      },
      head: {
        sha: versions.head,
        ref: "update-settings",
        repo: { full_name: repository },
      },
    },
    [`${root}/actions/runs?head_sha=${versions.head}&per_page=30`]: runs,
    [`${root}/commits/${versions.head}/check-runs?per_page=30`]: {
      total_count: 1,
      check_runs: [
        {
          id: 23,
          name: "Account settings tests",
          status: "completed",
          conclusion: "failure",
          html_url: run.html_url,
        },
      ],
    },
    [`${root}/commits/${versions.head}/status?per_page=30`]: {
      sha: versions.head,
      total_count: 0,
      statuses: [],
    },
    graphql: {
      data: {
        repository: {
          nameWithOwner: repository,
          pullRequest: {
            number: summary.number,
            state: "OPEN",
            isDraft: false,
            isCrossRepository: false,
            baseRefName: "main",
            headRefName: "update-settings",
            commits: {
              nodes: [
                {
                  commit: {
                    oid: versions.head,
                    statusCheckRollup: {
                      contexts: {
                        totalCount: 1,
                        nodes: [{ state: "FAILURE" }],
                      },
                    },
                  },
                },
              ],
            },
            baseRefOid: versions.base,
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
                  commit: { oid: versions.head },
                },
              ],
            },
            headRefOid: versions.head,
            reviewThreads: {
              pageInfo: { hasNextPage: false },
              nodes: reviewThreads,
            },
          },
        },
      },
    },
  };
  const cli = join(bin, "gh");
  writeFileSync(
    cli,
    `#!${process.execPath}
const assert = require("node:assert/strict");
const fs = require("node:fs");
const routes = ${JSON.stringify(routes)};
const args = process.argv.slice(2);
const option = (name) => args[args.indexOf(name) + 1];
const url = new URL(args.at(-1));
const endpoint = url.pathname.slice(1) + url.search;
const accept = args.find((arg) => arg.startsWith("Accept: "));
assert.equal(args[0], "api");
assert.equal(option("--hostname"), "github.com");
assert.equal(url.origin, "https://api.github.com");
assert.ok(!url.username && !url.password);
assert.ok(args.includes("--include"));
assert.ok(Object.hasOwn(routes, endpoint), "Unknown GitHub fixture endpoint");
const review = endpoint.endsWith("/reviews");
const merge = endpoint.endsWith("/merge");
const method = merge ? "PUT" : review || endpoint === "graphql" ? "POST" : "GET";
assert.equal(option("--method"), method);
if (review || merge) {
  const body = JSON.parse(fs.readFileSync(0, "utf8"));
  const expected = review
    ? { event: "COMMENT", commit_id: ${JSON.stringify(versions.head)}, body: "Browser review" }
    : { sha: ${JSON.stringify(versions.head)}, merge_method: "squash" };
  assert.deepEqual(body, expected);
  fs.appendFileSync(${JSON.stringify(join(scratch, "github-posts"))}, endpoint + "\\n");
}
let response = JSON.stringify(routes[endpoint]);
if (endpoint === "graphql") {
  assert.equal(option("--input"), "-");
  const request = JSON.parse(fs.readFileSync(0, "utf8"));
  assert.match(request.query, /^\\s*query\\b/);
  assert.match(request.query, /\\b(reviewThreads|GroveMerge)\\b/);
  if (request.query.includes("GroveMerge") && fs.existsSync(${JSON.stringify(join(scratch, "checks-pass"))})) {
    const { commit } = routes.graphql.data.repository.pullRequest.commits.nodes[0];
    commit.statusCheckRollup.contexts.nodes[0].state = "SUCCESS";
    response = JSON.stringify(routes.graphql);
  }
  assert.deepEqual(request.variables, { owner: "grove-test", name: "project", number: 12 });
} else if (accept === "Accept: application/vnd.github.diff") {
  assert.equal(endpoint, ${JSON.stringify(`${root}/pulls/12`)});
  response = ${JSON.stringify(versions.diff)};
} else {
  assert.equal(accept, "Accept: application/vnd.github+json");
}
process.stdout.write("HTTP/2.0 200 OK\\r\\n\\r\\n" + response);
`,
  );
  chmodSync(cli, 0o700);
  return bin;
}
