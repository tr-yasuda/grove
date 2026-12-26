import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export const gitLabProject = "grove-fixture/review/settings";
export const gitLabMr = `https://gitlab.com/${gitLabProject}/-/merge_requests/7`;
export const gitLabEndpoint = "/api/v4/projects/29/merge_requests/7";
const mrByPath = `/api/v4/projects/${encodeURIComponent(gitLabProject)}/merge_requests/7`;
export const gitLabRefs = {
  base_sha: "a".repeat(40),
  start_sha: "b".repeat(40),
  head_sha: "c".repeat(40),
};
export const gitLabTitle = "設定ファイルの名前と既定値を変更";
export const gitLabComment = "読み込み側で新しい設定名を使ってください。";
export const gitLabReply = "旧ファイル名の参照が一箇所残っています。";
export const gitLabOutdated = "旧版に対するコメントです。";
export const gitLabDeleted = "削除した分岐はテストで確認してください。";
export const gitLabResolved = "文言を修正してください。";
export const gitLabOldPath = "src/legacy-settings.ts";
export const gitLabNewPath = "src/settings.ts";
const files = [
  {
    old_path: gitLabOldPath,
    new_path: gitLabNewPath,
    diff: '@@ -4,3 +4,3 @@\n export const prefix = "grove";\n-export const locale = "ja";\n+export const defaultLocale = "ja";\n export const suffix = ".";\n',
    renamed_file: true,
    new_file: false,
    deleted_file: false,
    collapsed: false,
    too_large: false,
  },
  {
    old_path: "src/obsolete.ts",
    new_path: "src/obsolete.ts",
    diff: "@@ -1 +0,0 @@\n-export const readLegacySettings = false;\n",
    renamed_file: false,
    new_file: false,
    deleted_file: true,
    collapsed: false,
    too_large: false,
  },
];
const graphRefs = {
  baseSha: gitLabRefs.base_sha,
  startSha: gitLabRefs.start_sha,
  headSha: gitLabRefs.head_sha,
};
const mr = {
  id: 105,
  iid: 7,
  project_id: 29,
  target_project_id: 29,
  title: gitLabTitle,
  web_url: gitLabMr,
  diff_refs: gitLabRefs,
  sha: gitLabRefs.head_sha,
  changes_count: String(files.length),
  updated_at: "2026-01-01T10:00:00.000Z",
};
type Position = {
  diffRefs: typeof graphRefs;
  positionType: string;
  oldPath: string;
  newPath: string;
  oldLine: number | null;
  newLine: number | null;
};
const note = {
  id: "gid://gitlab/DiffNote/24",
  body: gitLabComment,
  author: { username: "sample-reviewer" },
  system: false,
  position: {
    diffRefs: graphRefs,
    positionType: "text",
    oldPath: gitLabOldPath,
    newPath: gitLabNewPath,
    oldLine: null,
    newLine: 5,
  } satisfies Position as Position,
};
const reply = {
  id: "gid://gitlab/Note/25",
  body: gitLabReply,
  author: { username: "sample-contributor" },
  system: false,
  position: null,
};
function thread(
  suffix: string,
  resolved: boolean,
  nodes: (typeof note | typeof reply)[],
  next: string | null = null,
) {
  return {
    id: `gid://gitlab/Discussion/${suffix}`,
    resolved,
    notes: { pageInfo: { hasNextPage: next !== null, endCursor: next }, nodes },
  };
}
const pageOne = [
  thread("aaa", false, [note], "reply-2"),
  thread("bbb", false, [
    {
      ...note,
      id: "gid://gitlab/LegacyDiffNote/26",
      body: gitLabOutdated,
      position: {
        ...note.position,
        diffRefs: { ...graphRefs, startSha: "d".repeat(40) },
      },
    },
  ]),
];
const pageTwo = [
  thread("ccc", false, [
    {
      ...note,
      id: "gid://gitlab/DiffNote/27",
      body: gitLabDeleted,
      position: {
        ...note.position,
        oldPath: "src/obsolete.ts",
        newPath: "src/obsolete.ts",
        oldLine: 1,
        newLine: null,
      },
    },
  ]),
  thread("ddd", true, [
    { ...note, id: "gid://gitlab/DiffNote/28", body: gitLabResolved },
  ]),
];

export const gitLabDiffPath = gitLabEndpoint + "/diffs?page=1&per_page=30";
export const gitLabGraphSecondPage = "graphql-discussions-2";
export const gitLabGraphReplies = "graphql-replies";

export type GitLabFixtureReply = (
  path: string,
  data: unknown,
  headers: Headers,
) => Response | void;

export function gitLabFixture(override?: GitLabFixtureReply) {
  const paths: string[] = [];
  const fetch = async (input: URL | RequestInfo, init?: RequestInit) => {
    assert.ok(input instanceof URL);
    assert.equal(input.origin, "https://gitlab.com");
    assert.equal(input.username, "");
    assert.equal(input.password, "");
    assert.equal(init?.method, "GET");
    assert.equal(init.redirect, "error");
    assert.equal(init.credentials, "omit");
    assert.equal(init.body, undefined);
    assert.deepEqual(Object.fromEntries(new Headers(init.headers)), {
      accept: "application/json",
    });
    let path = input.pathname + input.search;
    let data: unknown;
    const headers = new Headers();
    if (input.pathname === "/api/graphql") {
      const query = input.searchParams.get("query");
      const variables = JSON.parse(input.searchParams.get("variables") ?? "{}");
      if (query?.startsWith("query GroveDiscussionReplies")) {
        assert.deepEqual(variables, { note: note.id, cursor: "reply-2" });
        path = gitLabGraphReplies;
        data = {
          data: { note: { discussion: thread("aaa", false, [reply]) } },
        };
      } else {
        assert.ok(query?.startsWith("query GroveMrDiscussions"));
        assert.equal(variables.project, gitLabProject);
        assert.equal(variables.iid, "7");
        const first = variables.cursor === null;
        if (!first) assert.equal(variables.cursor, "discussion-2");
        path = first ? "graphql-discussions-1" : gitLabGraphSecondPage;
        data = {
          data: {
            project: {
              mergeRequest: {
                id: "gid://gitlab/MergeRequest/105",
                diffRefs: graphRefs,
                discussions: {
                  pageInfo: {
                    hasNextPage: first,
                    endCursor: first ? "discussion-2" : null,
                  },
                  nodes: first ? pageOne : pageTwo,
                },
              },
            },
          },
        };
      }
    } else {
      switch (path) {
        case mrByPath:
        case gitLabEndpoint:
          data = mr;
          break;
        case gitLabDiffPath:
          data = files;
          headers.set("x-page", "1");
          headers.set("x-per-page", "30");
          headers.set("x-next-page", "");
          headers.set("x-total", "2");
          break;
        default:
          assert.fail("想定外の GitLab API パスを呼び出した");
      }
    }
    paths.push(path);
    return (
      override?.(path, structuredClone(data), headers) ??
      Response.json(data, { headers })
    );
  };
  return { fetch, paths };
}

export function gitLabFixtureRepo(scratch: string) {
  const repo = join(scratch, "settings");
  mkdirSync(repo);
  const git = (...args: string[]) =>
    execFileSync("git", args, {
      cwd: repo,
      env: {
        ...process.env,
        GIT_CONFIG_GLOBAL: join(scratch, "gitconfig"),
        GIT_CONFIG_NOSYSTEM: "1",
      },
      encoding: "utf8",
    });
  git("init", "-q", "-b", "main", "--template=");
  git("config", "core.hooksPath", "/dev/null");
  git("config", "commit.gpgSign", "false");
  git("config", "user.name", "Grove Test");
  git("config", "user.email", "grove@example.org");
  git("remote", "add", "origin", `https://gitlab.com/${gitLabProject}.git`);
  writeFileSync(join(repo, "README.md"), "# 設定\n");
  git("add", "README.md");
  git("commit", "-qm", "初期版");
  return { repo, git };
}
