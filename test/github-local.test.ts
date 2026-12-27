import { errorWithMessage } from "./errorWithMessage.ts";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test, vi, type TestContext } from "vitest";
import { withWorktreeLock } from "../src/modules/git/serialize.ts";
import { localInfo, push, pushToPull } from "../src/modules/github/local.ts";
import { Service } from "../src/service.ts";
import { deferred } from "./deferred.ts";
import {
  installGitHubCli,
  pullTitle,
  repository,
} from "./fixtures/githubCli.ts";

function git(cwd: string, ...args: string[]) {
  return execFileSync("git", args, { cwd, encoding: "utf8" }).trimEnd();
}

async function fixture(context: TestContext) {
  const directory = mkdtempSync(join(tmpdir(), "grove github local "));
  const previous = process.env.ADE_WORKTREES;
  process.env.ADE_WORKTREES = join(directory, "worktrees");
  const service = new Service(":memory:", () => {});
  context.onTestFinished(() => {
    service.store.db.close();
    if (previous === undefined) delete process.env.ADE_WORKTREES;
    else process.env.ADE_WORKTREES = previous;
    rmSync(directory, { recursive: true, force: true });
  });
  const repo = join(directory, "repo");
  git(directory, "init", "-qb", "main", repo);
  git(repo, "config", "user.name", "Test");
  git(repo, "config", "user.email", "test@example.org");
  git(repo, "config", "commit.gpgSign", "false");
  writeFileSync(join(repo, "work.txt"), "base\n");
  git(repo, "add", "work.txt");
  git(repo, "commit", "-qm", "base");
  const session = await service.create(repo, "PR fixes");
  return { directory, repo, service, session, cwd: session.cwd };
}

function pushFixture(directory: string, repo: string, beforeReceive = "") {
  const remote = join(directory, "remote.git");
  git(directory, "init", "-q", "--bare", remote);
  const ssh = join(directory, "ssh.sh");
  const quote = (value: string) => `'${value.replaceAll("'", "'\\''")}'`;
  writeFileSync(
    ssh,
    `#!/bin/sh
[ "$1" = git@github.com ] || exit 77
case "$2" in
  "git-receive-pack 'write/project.git'")
    cd ${quote(remote)} || exit 77
    ${beforeReceive}
    exec git-receive-pack ${quote(remote)} ;;
  "git-upload-pack 'write/project.git'") exec git-upload-pack ${quote(remote)} ;;
  *) exit 77 ;;
esac
`,
    { mode: 0o700 },
  );
  git(repo, "config", "ssh.variant", "simple");
  git(repo, "config", "core.sshCommand", quote(ssh));
  git(repo, "remote", "add", "origin", "https://github.com/read/project.git");
  git(
    repo,
    "remote",
    "set-url",
    "--push",
    "origin",
    "git@github.com:write/project.git",
  );
  git(repo, "config", "remote.origin.mirror", "true");
  git(repo, "config", "push.followTags", "true");
  return remote;
}

test("確認した GitHub の送信先にセッションの HEAD だけを push する", async (context) => {
  const { directory, repo, service, session, cwd } = await fixture(context);
  const remote = pushFixture(directory, repo);
  git(cwd, "switch", "-qc", "review/fix");
  git(
    repo,
    "remote",
    "set-url",
    "--add",
    "origin",
    "https://github.com/ignored/second.git",
  );
  git(
    repo,
    "remote",
    "set-url",
    "--add",
    "--push",
    "origin",
    "https://github.com/other/target.git",
  );
  git(repo, "tag", "extra-tag");
  writeFileSync(join(cwd, "work.txt"), "not for push\n");
  git(cwd, "add", "work.txt");

  const preview = await localInfo(session);
  assert.deepEqual(preview.repositories, [
    "read/project",
    "write/project",
    "other/target",
  ]);
  assert.deepEqual(preview.pushRepositories, ["write/project", "other/target"]);
  const pushed = await service.api.githubExecute(session.id, "write/project", {
    kind: "push",
    head: preview.head,
    branch: "review/fix",
  });
  expect(pushed.result).toBe(`write/project · review/fix · ${preview.head}`);
  expect((await service.api.githubLocal(session.id)).uncertain).toBe(
    pushed.receipt,
  );
  service.api.githubAcknowledge(session.id, pushed.receipt);

  assert.equal(
    git(remote, "for-each-ref", "--format=%(objectname) %(refname)"),
    `${session.base} refs/heads/review/fix`,
  );
  assert.equal(git(remote, "show", "refs/heads/review/fix:work.txt"), "base");
  assert.equal(git(cwd, "show", ":work.txt"), "not for push");
});

test("同じ HEAD の別ブランチへ切り替えたら確認済みの push を拒否する", async (context) => {
  const { directory, repo, session, cwd } = await fixture(context);
  const remote = pushFixture(directory, repo);
  git(cwd, "switch", "-qc", "review/fix");
  const preview = await localInfo(session);
  git(cwd, "switch", "-qc", "review/other");

  await assert.rejects(
    push(session, "write/project", preview.head, "review/fix"),
    /ブランチ/,
  );
  assert.equal(git(remote, "for-each-ref"), "");
});

test("GitHub のブランチが進んだ後に以前の HEAD を push しても先端が巻き戻らない", async (context) => {
  const { directory, repo, session, cwd } = await fixture(context);
  const remote = pushFixture(directory, repo);
  git(cwd, "switch", "-qc", "review/fix");
  git(cwd, "commit", "--allow-empty", "-qm", "another writer");
  const advanced = git(cwd, "rev-parse", "HEAD");
  git(cwd, "push", "-q", remote, "HEAD:refs/heads/review/fix");
  git(cwd, "reset", "--soft", session.base);

  await assert.rejects(
    push(session, "write/project", session.base, "review/fix"),
    /push/,
  );
  assert.equal(git(remote, "rev-parse", "refs/heads/review/fix"), advanced);
  assert.equal(git(cwd, "rev-parse", "HEAD"), session.base);
});

test("PR の元ブランチに専用 worktree のコミットを早送りで送信する", async (context) => {
  const { directory, repo, session, cwd } = await fixture(context);
  const remote = pushFixture(directory, repo);
  git(cwd, "push", "-q", remote, "HEAD:refs/heads/review/fix");
  git(cwd, "commit", "--allow-empty", "-qm", "review fix");
  const preview = await localInfo(session);
  assert(preview.branch);

  await pushToPull(
    session,
    "write/project",
    preview.head,
    preview.branch,
    "review/fix",
    session.base,
  );

  assert.equal(
    git(remote, "for-each-ref", "--format=%(objectname) %(refname)"),
    `${preview.head} refs/heads/review/fix`,
  );
  assert.equal(git(cwd, "branch", "--show-current"), preview.branch);
});

test("PR の送信先が削除されていたら元ブランチを作り直さない", async (context) => {
  const { directory, repo, session, cwd } = await fixture(context);
  const remote = pushFixture(directory, repo);
  git(cwd, "commit", "--allow-empty", "-qm", "review fix");
  const preview = await localInfo(session);
  assert(preview.branch);

  await assert.rejects(
    pushToPull(
      session,
      "write/project",
      preview.head,
      preview.branch,
      "review/fix",
      session.base,
    ),
    /送信先ブランチが変わりました/,
  );
  assert.equal(git(remote, "for-each-ref"), "");
});

test("PR の先端が履歴に含まれない push は replace refs があっても拒否する", async (context) => {
  const { directory, repo, session, cwd } = await fixture(context);
  const remote = pushFixture(directory, repo);
  const branch = git(cwd, "branch", "--show-current");
  git(cwd, "switch", "-qc", "upstream");
  git(cwd, "commit", "--allow-empty", "-qm", "upstream change");
  const upstream = git(cwd, "rev-parse", "HEAD");
  git(cwd, "push", "-q", remote, "HEAD:refs/heads/review/fix");
  git(cwd, "switch", "-q", branch);
  git(cwd, "commit", "--allow-empty", "-qm", "local change");
  const head = git(cwd, "rev-parse", "HEAD");
  git(cwd, "replace", "--graft", head, upstream);
  git(cwd, "merge-base", "--is-ancestor", upstream, head);

  await assert.rejects(
    pushToPull(session, "write/project", head, branch, "review/fix", upstream),
    /先端を含む履歴をセッションで確認できません/,
  );
  assert.equal(git(remote, "rev-parse", "refs/heads/review/fix"), upstream);
});

test("PR の送信先が確認と送信の間に進んだ場合は早送り可能でも push を拒否する", async (context) => {
  const { directory, repo, session, cwd } = await fixture(context);
  git(cwd, "commit", "--allow-empty", "-qm", "intervening commit");
  const intervening = git(cwd, "rev-parse", "HEAD");
  git(cwd, "commit", "--allow-empty", "-qm", "review fix");
  const preview = await localInfo(session);
  assert(preview.branch);
  const remote = pushFixture(
    directory,
    repo,
    `git update-ref refs/heads/review/fix ${intervening} ${session.base} || exit 77`,
  );
  git(cwd, "push", "-q", remote, `${session.base}:refs/heads/review/fix`);
  git(remote, "fetch", "-q", "--no-write-fetch-head", cwd, intervening);

  await assert.rejects(
    pushToPull(
      session,
      "write/project",
      preview.head,
      preview.branch,
      "review/fix",
      session.base,
    ),
    /送信先ブランチが変わりました/,
  );
  assert.equal(git(remote, "rev-parse", "refs/heads/review/fix"), intervening);
});

test("作業先の確認中に Grove を終了すると GitHub への送信を始めない", async (context) => {
  const { directory, repo, service, session, cwd } = await fixture(context);
  git(repo, "remote", "add", "origin", `https://github.com/${repository}.git`);
  const bin = join(directory, "bin");
  const requests = join(directory, "requests");
  mkdirSync(bin);
  writeFileSync(
    join(bin, "gh"),
    `#!${process.execPath}
require("node:fs").appendFileSync(${JSON.stringify(requests)}, "called");
process.exitCode = 1;
`,
    { mode: 0o700 },
  );
  vi.stubEnv("PATH", bin + ":" + process.env.PATH);
  context.onTestFinished(() => {
    vi.unstubAllEnvs();
  });
  const entered = deferred<void>();
  const release = deferred<void>();
  const worktreeBusy = withWorktreeLock(cwd, async () => {
    entered.resolve();
    await release.promise;
  });
  await entered.promise;
  const response = service.api.githubExecute(
    session.id,
    repository,
    {
      kind: "rerun",
      attempt: 1,
      runId: 123,
      headSha: session.base,
    },
    21,
  );
  const outcome = response.then(
    () => undefined,
    (error: Error) => error.message,
  );
  try {
    await service.shutdown();
  } finally {
    release.resolve();
    await worktreeBusy;
  }
  expect(await outcome).toBe("セッションの状態が変わりました。");
  expect(existsSync(requests)).toBe(false);
  expect((await service.api.githubLocal(session.id)).uncertain).toBeUndefined();
});

test.for([
  { kind: "reply", label: "discussion_r91", status: 500 },
  { kind: "resolve", label: "thread PRRT_target", status: 422 },
] as const)(
  "返信・解決の結果が不明になっても同じ PR 内の対象を示し、操作を再送しない（$kind）",
  async ({ kind, label, status }, context) => {
    const { directory, repo, service, session } = await fixture(context);
    git(
      repo,
      "remote",
      "add",
      "origin",
      `https://github.com/${repository}.git`,
    );
    const baseSha = "a".repeat(40);
    const headSha = "b".repeat(40);
    const number = 12;
    const target = `/repos/${repository}/pulls/${number}`;
    const threadId = "PRRT_target";
    const commentId = 91;
    const body = "対応した差分を確認してください。";
    const version = { number, baseSha, headSha };
    const action =
      kind === "reply"
        ? { kind, commentId, body, ...version }
        : { kind, threadId, ...version };
    const reads = {
      "/user": { id: 21, login: "reviewer" },
      [target]: {
        number,
        state: "open",
        draft: false,
        base: { sha: baseSha, repo: { full_name: repository } },
        head: { sha: headSha },
      },
      [`/repos/${repository}/pulls/comments/${commentId}`]: {
        id: commentId,
        pull_request_url: `https://api.github.com${target}`,
      },
    };
    const graph = {
      data: {
        node: {
          id: threadId,
          isResolved: false,
          viewerCanResolve: true,
          pullRequest: {
            number,
            baseRefOid: baseSha,
            headRefOid: headSha,
            repository: { nameWithOwner: repository },
          },
        },
      },
    };
    const bin = join(directory, "bin");
    const writes = join(directory, "writes");
    mkdirSync(bin);
    writeFileSync(
      join(bin, "gh"),
      `#!${process.execPath}
const assert = require("node:assert/strict");
const fs = require("node:fs");
const args = process.argv.slice(2);
const method = args[args.indexOf("--method") + 1];
const url = new URL(args.at(-1));
assert.equal(url.origin, "https://api.github.com");
const reads = ${JSON.stringify(reads)};
let response;
if (method === "GET") {
  assert.ok(Object.hasOwn(reads, url.pathname));
  response = reads[url.pathname];
} else {
  assert.equal(method, "POST");
  const input = JSON.parse(fs.readFileSync(0, "utf8"));
  if (url.pathname === "/graphql") {
    assert.equal(${JSON.stringify(kind)}, "resolve");
    assert.deepEqual(input.variables, { threadId: ${JSON.stringify(threadId)} });
    if (/^\\s*query\\b/.test(input.query)) response = ${JSON.stringify(graph)};
    else assert.match(input.query, /^\\s*mutation\\b/);
  } else {
    assert.equal(${JSON.stringify(kind)}, "reply");
    assert.equal(url.pathname, ${JSON.stringify(`${target}/comments/${commentId}/replies`)});
    assert.deepEqual(input, { body: ${JSON.stringify(body)} });
  }
}
if (response) process.stdout.write("HTTP/2.0 200 OK\\r\\n\\r\\n" + JSON.stringify(response));
else {
  fs.appendFileSync(${JSON.stringify(writes)}, url.pathname + "\\n");
  process.stdout.write(${JSON.stringify(`HTTP/2.0 ${status} Error\r\n\r\n{}`)});
  process.exitCode = 1;
}
`,
      { mode: 0o700 },
    );
    vi.stubEnv("PATH", bin + ":" + process.env.PATH);
    context.onTestFinished(() => {
      vi.unstubAllEnvs();
    });
    await expect(
      service.api.githubExecute(session.id, repository, action, 21),
    ).rejects.toThrow(
      errorWithMessage(`GitHub が要求を完了できませんでした (HTTP ${status})`),
    );
    const { uncertain } = await service.api.githubLocal(session.id);
    expect(uncertain).toContain(
      `${repository} #12 · ${label} · ${headSha} · ${kind} · GitHub ID 21`,
    );
    await expect(
      service.api.githubExecute(session.id, repository, action, 21),
    ).rejects.toThrow(errorWithMessage("直前の操作の結果を確認してください"));
    expect(readFileSync(writes, "utf8")).toBe(
      (kind === "resolve"
        ? "/graphql"
        : `${target}/comments/${commentId}/replies`) + "\n",
    );
  },
);

test.for([
  {
    state: "approved",
    name: "承認と CI を確認して squash マージを一回だけ送る",
  },
  { state: "failing", name: "必須の確認項目が失敗していればマージを送らない" },
  {
    state: "archived",
    name: "作業セッションをアーカイブしていたらマージを送らない",
  },
] as const)("PR のマージで $name", async ({ state }, context) => {
  const { directory, repo, service, session, cwd } = await fixture(context);
  git(repo, "remote", "add", "origin", `https://github.com/${repository}.git`);
  git(cwd, "switch", "-qc", "update-settings");
  git(cwd, "commit", "--allow-empty", "-qm", "reviewed change");
  const head = git(cwd, "rev-parse", "HEAD");
  const bin = installGitHubCli(directory, {
    base: session.base,
    head,
    diff: "",
  });
  vi.stubEnv("PATH", bin + ":" + process.env.PATH);
  context.onTestFinished(() => {
    vi.unstubAllEnvs();
  });
  if (state !== "failing") writeFileSync(join(directory, "checks-pass"), "");
  if (state === "archived") service.api.archive(session.id, true);
  const result = await service.api
    .githubExecute(
      session.id,
      repository,
      {
        kind: "merge",
        number: 12,
        method: "squash",
        baseRef: "main",
        headRef: "update-settings",
        baseSha: session.base,
        headSha: head,
      },
      12,
    )
    .then(
      (sent) => {
        service.api.githubAcknowledge(session.id, sent.receipt);
        return { result: sent.result };
      },
      (error: Error) => ({ error: error.message }),
    );
  expect(result).toEqual(
    {
      approved: { result: `#12 をマージしました (${head})` },
      failing: {
        error:
          "対象の版、承認、CI 成功、競合なしを確認できません。GitHub で確認してください。",
      },
      archived: {
        error: "実行中またはアーカイブ済みのセッションでは操作できません。",
      },
    }[state],
  );
  const posts = join(directory, "github-posts");
  expect(existsSync(posts) ? readFileSync(posts, "utf8") : undefined).toBe(
    state === "approved" ? `repos/${repository}/pulls/12/merge\n` : undefined,
  );
  expect(git(cwd, "rev-parse", "HEAD")).toBe(head);
  expect(git(repo, "rev-parse", "HEAD")).toBe(session.base);
});

test.for([
  {
    name: "指定した先端を Draft PR として公開する",
    phase: "unchanged",
    draft: true,
  },
  {
    name: "指定した先端をレビュー可能な PR として公開する",
    phase: "unchanged",
    draft: false,
  },
  {
    name: "確認後にローカルブランチを変えたら GitHub に送信しない",
    phase: "before",
    draft: true,
  },
  {
    name: "ブランチ再確認後に送信先を失ったら GitHub に送信しない",
    phase: "push-remote",
    draft: true,
  },
  {
    name: "ブランチ再確認後に作業先を失ったら GitHub に送信しない",
    phase: "worktree",
    draft: true,
  },
] as const)("PR の公開で $name", async ({ phase, draft }, context) => {
  const { directory, repo, service, session, cwd } = await fixture(context);
  git(repo, "remote", "add", "origin", `https://github.com/${repository}.git`);
  git(cwd, "switch", "-qc", "review/publish");
  git(cwd, "commit", "--allow-empty", "-qm", "confirmed publish head");
  const head = git(cwd, "rev-parse", "HEAD");
  const request = {
    base: "main",
    head: "review/publish",
    title: "確認した変更",
    body: "設定の修正",
    draft,
  };
  const bin = join(directory, "bin");
  const requests = join(directory, "requests");
  mkdirSync(bin);
  writeFileSync(
    join(bin, "gh"),
    `#!${process.execPath}
const assert = require("node:assert/strict");
const fs = require("node:fs");
const execFile = require("node:child_process").execFileSync;
const args = process.argv.slice(2);
const method = args[args.indexOf("--method") + 1];
const url = new URL(args.at(-1));
assert.equal(args[0], "api");
assert.equal(url.origin, "https://api.github.com");
const repository = ${JSON.stringify(repository)};
const requests = ${JSON.stringify(requests)};
const localWorktree = ${JSON.stringify(cwd)};
const phase = ${JSON.stringify(phase)};
const body = method === "POST" ? JSON.parse(fs.readFileSync(0, "utf8")) : undefined;
let response;
if (url.pathname === "/user") {
  assert.equal(method, "GET");
  fs.appendFileSync(requests, "viewer\\n");
  if (fs.readFileSync(requests, "utf8").split("viewer\\n").length === 4) {
    if (phase === "push-remote")
      execFile("git", ["-C", localWorktree, "remote", "set-url", "--push", "origin", "https://github.com/grove-test/other.git"]);
    if (phase === "worktree") fs.renameSync(localWorktree, localWorktree + "-moved");
  }
  response = { id: 21, login: "publisher" };
} else if (url.pathname === "/graphql") {
  assert.equal(method, "POST");
  assert.match(body.query, /^\\s*query\\b/);
  const branches = ${JSON.stringify({ "refs/heads/main": session.base, "refs/heads/review/publish": head })};
  const { owner, name, ref } = body.variables;
  assert.equal(owner + "/" + name, repository);
  assert.ok(Object.hasOwn(branches, ref));
  fs.appendFileSync(requests, ref + "\\n");
  response = { data: { repository: { nameWithOwner: repository, ref: { name: ref.slice(11), prefix: "refs/heads/", target: { oid: branches[ref] } } } } };
} else {
  assert.equal(method, "POST");
  assert.equal(url.pathname, "/repos/" + repository + "/pulls");
  assert.deepEqual(body, ${JSON.stringify(request)});
  fs.appendFileSync(requests, "create pull\\n");
  response = ${JSON.stringify({
    number: 12,
    draft,
    base: { ref: "main", sha: session.base, repo: { full_name: repository } },
    head: { ref: "review/publish", sha: head, repo: { full_name: repository } },
  })};
}
process.stdout.write("HTTP/2.0 200 OK\\r\\n\\r\\n" + JSON.stringify(response));
`,
    { mode: 0o700 },
  );
  vi.stubEnv("PATH", bin + ":" + process.env.PATH);
  context.onTestFinished(() => {
    vi.unstubAllEnvs();
  });

  const branchTips = await Promise.all([
    service.api.githubBranch(repository, request.base),
    service.api.githubBranch(repository, request.head),
  ]);
  expect(branchTips).toEqual([session.base, head]);
  const viewer = await service.api.githubViewer();
  expect(viewer).toEqual({ id: 21, login: "publisher" });
  if (phase === "before") git(cwd, "switch", "-qc", "review/other");
  const sent = await service.api
    .githubExecute(
      session.id,
      repository,
      {
        kind: "createPull",
        ...request,
        baseSha: session.base,
        headSha: head,
      },
      viewer.id,
    )
    .then(
      (result) => {
        service.api.githubAcknowledge(session.id, result.receipt);
        return { url: result.result };
      },
      (error: Error) => ({ message: error.message }),
    );
  expect(sent).toEqual(
    {
      unchanged: { url: `https://github.com/${repository}/pull/12` },
      before: { message: "作業ブランチまたは送信先が変わりました。" },
      "push-remote": {
        message: "作業先、ブランチまたは版が変わりました。再取得してください。",
      },
      worktree: { message: "作業先を再確認できません。" },
    }[phase],
  );
  const transcript = readFileSync(requests, "utf8").trimEnd().split("\n");
  const expectedBranchRequests = phase === "before" ? 1 : 2;
  expect(transcript.filter((line) => line === "refs/heads/main")).toHaveLength(
    expectedBranchRequests,
  );
  expect(
    transcript.filter((line) => line === "refs/heads/review/publish"),
  ).toHaveLength(expectedBranchRequests);
  expect(transcript.filter((line) => line === "viewer")).toHaveLength(
    phase === "before" ? 1 : 3,
  );
  expect(transcript.filter((line) => line === "create pull")).toHaveLength(
    phase === "unchanged" ? 1 : 0,
  );
  expect(
    service.store.db.prepare("SELECT sid FROM github_sends").all(),
  ).toEqual([]);
});

test.for([
  { name: "確認したコミットで作業先と PR 紐付けを作る", result: "created" },
  {
    name: "GitHub API が別の先端を返したら Git で取得する前に止める",
    result: "api-changed",
  },
  { name: "Git が別の先端を取得したら作業先を作らない", result: "git-changed" },
  { name: "PR の ref が消えていたら作業先を作らない", result: "git-missing" },
  {
    name: "remote が消えていたら Git で取得する前に止める",
    result: "remote-missing",
  },
] as const)("PR からのセッション作成で $name", async ({ result }, context) => {
  const { directory, repo, service, session, cwd } = await fixture(context);
  const remote = join(directory, "pull-source.git");
  git(directory, "init", "-q", "--bare", remote);
  writeFileSync(join(cwd, "work.txt"), "reviewed version\n");
  git(cwd, "add", "work.txt");
  git(cwd, "commit", "-qm", "reviewed version");
  const confirmedHead = git(cwd, "rev-parse", "HEAD");
  if (result !== "git-missing")
    git(
      cwd,
      "push",
      "-q",
      remote,
      `${result === "git-changed" ? session.base : confirmedHead}:refs/pull/12/head`,
    );
  writeFileSync(join(cwd, "work.txt"), "uncommitted edits\n");
  const originalStatus = git(cwd, "status", "--porcelain");
  const ssh = join(directory, "fetch.sh");
  const fetches = join(directory, "fetches");
  const shellQuote = (value: string) =>
    "'" + value.replaceAll("'", "'\\''") + "'";
  writeFileSync(
    ssh,
    `#!/bin/sh
[ "$1" = git@github.com ] && [ "$2" = "git-upload-pack '${repository}.git'" ] || exit 77
echo fetched >> ${shellQuote(fetches)}
exec git-upload-pack ${shellQuote(remote)}
`,
    { mode: 0o700 },
  );
  git(repo, "config", "ssh.variant", "simple");
  git(repo, "config", "core.sshCommand", shellQuote(ssh));
  if (result !== "remote-missing")
    git(repo, "remote", "add", "origin", `git@github.com:${repository}.git`);
  const bin = installGitHubCli(directory, {
    base: session.base,
    head: result === "api-changed" ? session.base : confirmedHead,
    diff: "",
  });
  vi.stubEnv("PATH", bin + ":" + process.env.PATH);
  context.onTestFinished(() => {
    vi.unstubAllEnvs();
  });
  const created = await service.api
    .githubCreate(session.id, repository, "pull", 12, confirmedHead)
    .then(
      (createdSession) => ({
        name: createdSession.name,
        head: git(createdSession.cwd, "rev-parse", "HEAD"),
        contents: git(createdSession.cwd, "show", "HEAD:work.txt"),
        link: service.api.list().find(({ id }) => id === createdSession.id)
          ?.github,
        differentWorktree: createdSession.cwd !== cwd,
      }),
      (error: Error) => ({ message: error.message }),
    );
  const expected = {
    created: {
      name: `${repository} #12 · ${pullTitle}`,
      head: confirmedHead,
      contents: "reviewed version",
      link: { repo: repository, number: 12, ci: "—", unresolved: null },
      differentWorktree: true,
    },
    "api-changed": { message: "PR の版が変わりました。更新してください。" },
    "git-changed": {
      message:
        "PR の版が変わりました。PR を更新してから作業を開始してください。",
    },
    "git-missing": {
      message:
        "GitHub から PR を取得できません。PR と Git の認証を確認してください。",
    },
    "remote-missing": {
      message: "GitHub の remote が変わりました。再読み込みしてください。",
    },
  };
  expect(created).toEqual(expected[result]);
  expect(existsSync(fetches)).toBe(
    result !== "api-changed" && result !== "remote-missing",
  );
  expect(service.api.list()).toHaveLength(result === "created" ? 2 : 1);
  expect(service.api.pendingSessions()).toEqual([]);
  expect(git(repo, "for-each-ref", "refs/ade/github-fetch")).toBe("");
  expect(git(repo, "rev-parse", "HEAD")).toBe(session.base);
  expect(git(cwd, "status", "--porcelain")).toBe(originalStatus);
  expect(readFileSync(join(cwd, "work.txt"), "utf8")).toBe(
    "uncommitted edits\n",
  );
});

test.for([
  { name: "確認したフォークの元ブランチだけを早送りする", linkedNumber: 12 },
  {
    name: "紐付けを解除した PR には push しない",
    linkedNumber: null,
    expectedError: "PR の送信先または版が変わりました",
  },
  {
    name: "番号の異なる PR には push しない",
    linkedNumber: 13,
    expectedError: "PR の送信先または版が変わりました",
  },
  {
    name: "PR の差し替わった先端には push しない",
    linkedNumber: 12,
    changed: true,
    expectedError: "PR の送信先または版が変わりました",
  },
  {
    name: "PR を再取得できなければ元ブランチへ push しない",
    linkedNumber: 12,
    inaccessible: true,
    expectedError: "PR の送信先を再確認できません",
  },
])(
  "紐付けた PR の公開で $name",
  async ({ linkedNumber, changed, inaccessible, expectedError }, context) => {
    const { directory, repo, service, session, cwd } = await fixture(context);
    const remote = pushFixture(directory, repo);
    git(cwd, "push", "-q", remote, "HEAD:refs/heads/review/fix");
    git(cwd, "commit", "--allow-empty", "-qm", "review fix");
    const branch = git(cwd, "branch", "--show-current");
    const head = git(cwd, "rev-parse", "HEAD");
    const repository = "read/project";
    const bin = join(directory, "bin");
    mkdirSync(bin);
    writeFileSync(
      join(bin, "gh"),
      `#!${process.execPath}
const assert = require("node:assert/strict");
const args = process.argv.slice(2);
assert.equal(args[0], "api");
assert.equal(args[args.indexOf("--method") + 1], "GET");
assert.equal(args.at(-1), "https://api.github.com/repos/read/project/pulls/12");
process.stdout.write(${JSON.stringify(
        inaccessible
          ? "HTTP/2.0 403 Forbidden\r\n\r\n{}"
          : "HTTP/2.0 200 OK\r\n\r\n" +
              JSON.stringify({
                number: 12,
                state: "open",
                draft: false,
                title: "設定を見直す",
                body: null,
                user: null,
                html_url: "https://github.com/read/project/pull/12",
                changed_files: 0,
                merged: false,
                base: {
                  sha: session.base,
                  ref: "main",
                  repo: { full_name: repository },
                },
                head: {
                  sha: changed ? head : session.base,
                  ref: "review/fix",
                  repo: { full_name: "write/project" },
                },
              }),
      )});
`,
      { mode: 0o700 },
    );
    vi.stubEnv("PATH", bin + ":" + process.env.PATH);
    context.onTestFinished(() => {
      vi.unstubAllEnvs();
    });
    service.api.githubLink(
      session.id,
      linkedNumber === null
        ? null
        : {
            repo: repository,
            number: linkedNumber,
            ci: "—",
            unresolved: null,
          },
    );
    const response = service.api.githubExecute(session.id, repository, {
      kind: "pushToPull",
      branch,
      head,
      number: 12,
      headRepo: "write/project",
      headRef: "review/fix",
      headSha: session.base,
    });
    await expect(
      response.then(
        (sent) => {
          service.api.githubAcknowledge(session.id, sent.receipt);
          return { result: sent.result };
        },
        (error: Error) => ({ error: error.message }),
      ),
    ).resolves.toEqual(
      expectedError
        ? { error: expectedError + "。" }
        : { result: `write/project · review/fix · ${head}` },
    );
    expect(
      (await service.api.githubLocal(session.id)).uncertain,
    ).toBeUndefined();
    expect(
      git(remote, "for-each-ref", "--format=%(objectname) %(refname)"),
    ).toBe(`${expectedError ? session.base : head} refs/heads/review/fix`);
    expect(git(cwd, "branch", "--show-current")).toBe(branch);
    expect(git(repo, "rev-parse", "HEAD")).toBe(session.base);
  },
);
