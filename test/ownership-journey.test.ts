import { z } from "zod";
import { evaluateQuint } from "../specs/quintCli.ts";
import { testGitIdentity } from "./fixtures/gitIdentity.ts";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  chmodSync,
  copyFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { test, vi, type TestContext } from "vitest";
import { Service } from "../src/service.ts";

const options = { skip: process.platform === "win32", timeout: 30_000 };
const observeStopMs = 5_000;
const waitFor = (assertion: () => void) =>
  vi.waitFor(assertion, { timeout: 10_000, interval: 25 });

function workspace(
  context: TestContext,
  notify: (id: string) => void = () => {},
) {
  const root = mkdtempSync(join(tmpdir(), "grove-ownership-"));
  const repo = join(root, "repo");
  const database = join(root, "history.sqlite");
  const approvalLog = join(root, "approvals");
  let service = new Service(database, notify);
  context.onTestFinished(async () => {
    try {
      await service.shutdown();
      service.store.db.close();
    } finally {
      vi.unstubAllEnvs();
      rmSync(root, { recursive: true, force: true });
    }
  });
  const peer = join(root, "codex.ts");
  copyFileSync(
    join(import.meta.dirname, "fixtures", "parallel-codex.ts"),
    peer,
  );
  chmodSync(peer, 0o755);
  symlinkSync(peer, join(root, "codex"));
  vi.stubEnv("PATH", root + delimiter + process.env.PATH);
  vi.stubEnv("GROVE_FAKE", "1");
  vi.stubEnv("GROVE_APPROVAL_LOG", approvalLog);
  vi.stubEnv("ADE_WORKTREES", join(root, "trees"));
  mkdirSync(repo);
  const git = (...args: string[]) =>
    execFileSync("git", [...testGitIdentity, ...args], { cwd: repo });
  git("init", "-q");
  writeFileSync(join(repo, "shared.txt"), "base\n");
  git("add", ".");
  git("commit", "-qm", "base");
  return {
    service,
    git,
    repo,
    approvalLog,
    async reopen() {
      await service.shutdown();
      service.store.db.close();
      service = new Service(database, () => {});
      return service;
    },
  };
}

const dispatchCases = z
  .array(z.tuple([z.boolean(), z.boolean()]))
  .length(2)
  .parse(
    JSON.parse(
      evaluateQuint("specs/Provider.qnt::Provider", [
        'codexDispatch(check("none").seen)',
      ]),
    ),
  );
test.for(
  dispatchCases.flatMap(([replaced, sent]) =>
    ["thread/start", "thread/resume"].map((method) => ({
      method,
      replaced,
      sent,
    })),
  ),
)(
  "$method の応答時に作業先を照合する（置換=$replaced、送信=$sent）",
  options,
  async ({ method, replaced, sent }, context) => {
    const { service, repo, approvalLog } = workspace(context);
    const { id, cwd } = await service.api.create(repo, "送信前の照合");
    if (method === "thread/resume")
      service.store.setThread(id, "thread-" + cwd);
    const gate = approvalLog + ".thread";
    vi.stubEnv("GROVE_THREAD_GATE", gate);
    service.api.run(id, method === "thread/start" ? "A" : "resume A");
    await waitFor(() => assert.equal(readFileSync(gate, "utf8"), method));
    if (replaced) {
      renameSync(cwd, cwd + ".old");
      cpSync(cwd + ".old", cwd, { recursive: true });
    }
    writeFileSync(gate + ".resume", "");
    await waitFor(() =>
      assert(!service.tasks.has(id) || existsSync(gate + ".sent")),
    );
    assert.equal(existsSync(gate + ".sent"), sent);
    if (sent) {
      await waitFor(() =>
        assert.equal(service.api.detail(id).asks[0]?.kind, "approval"),
      );
      service.api.interrupt(id);
      return;
    }
    assert.equal(service.store.get(id).state, "failed");
    assert.ok(
      service.api
        .detail(id)
        .events.some(
          (event) => event.kind === "error" && event.text.includes("置き換え"),
        ),
    );
  },
);

test.for([
  "削除",
  "同じ場所に再登録",
  "Gitの登録情報を含めて別ディレクトリに置換",
])(
  "承認待ちに作業先を%sしても古い許可を送らず、再起動後も履歴を読める",
  options,
  async (change, context) => {
    const { service, git, repo, approvalLog, reopen } = workspace(context);
    const { id, cwd } = await service.api.create(repo, "請求照合");
    service.api.run(id, "A");
    await waitFor(() =>
      assert.equal(service.api.detail(id).asks[0]?.kind, "approval"),
    );
    const approval = service.api.detail(id).asks[0];
    if (change === "Gitの登録情報を含めて別ディレクトリに置換") {
      renameSync(cwd, cwd + ".old");
      cpSync(cwd + ".old", cwd, { recursive: true });
    } else {
      git("worktree", "remove", "--force", cwd);
      if (change === "同じ場所に再登録")
        git("worktree", "add", "--quiet", "--detach", cwd, "HEAD");
    }
    await assert.rejects(
      service.api.answer(id, approval.id, "accept"),
      /作業ツリー/,
    );
    await waitFor(() => assert(!service.tasks.has(id)));
    assert.equal(service.store.get(id).state, "interrupted");
    assert.equal(existsSync(approvalLog), false);
    const reopened = await reopen();
    const history = reopened.api.detail(id);
    assert.deepEqual(
      history.events
        .filter((event) => event.kind === "user")
        .map((event) => event.text),
      ["A"],
    );
    assert.equal(
      history.events.filter((event) => event.kind === "approval").length,
      1,
    );
    assert.equal(
      history.events.some((event) => event.kind === "decision"),
      false,
    );
    assert.equal(history.asks.length, 0);
    await assert.rejects(
      reopened.api.answer(id, approval.id, "accept"),
      /期限/,
    );
    if (change === "削除") assert.equal(existsSync(cwd), false);
    else assert.equal(readFileSync(join(cwd, "shared.txt"), "utf8"), "base\n");
    if (existsSync(cwd + ".old"))
      assert.equal(
        readFileSync(join(cwd + ".old", "shared.txt"), "utf8"),
        "base\n",
      );
  },
);

test(
  "承認の確認中に中断したら許可はエージェントに届かず、決定の履歴にも残らない",
  options,
  async (context) => {
    const { service, repo, approvalLog } = workspace(context);
    const { id } = await service.api.create(repo, "競合");
    service.api.run(id, "A");
    await waitFor(() =>
      assert.equal(service.api.detail(id).asks[0]?.kind, "approval"),
    );
    const answer = service.api.answer(
      id,
      service.api.detail(id).asks[0].id,
      "accept",
    );
    service.api.interrupt(id);
    await assert.rejects(answer, /期限/);
    await waitFor(() => assert(!service.tasks.has(id)));
    assert.equal(existsSync(approvalLog), false);
    assert.equal(
      service.api.detail(id).events.some((event) => event.kind === "decision"),
      false,
    );
  },
);

test(
  "片方の停止を連打してももう片方のビルドは継続し、停止した作業先には5秒間追記されない",
  options,
  async (context) => {
    const { service, repo } = workspace(context);
    const first = await service.api.create(repo, "停止対象");
    const second = await service.api.create(repo, "続行対象");
    for (const session of [first, second]) {
      writeFileSync(join(session.cwd, "build.gradle"), "");
      writeFileSync(
        join(session.cwd, "gradlew"),
        `#!/usr/bin/env node
const fs=require("node:fs");
setInterval(()=>{
 if(fs.existsSync("finish"))process.exit(0);
 fs.appendFileSync("progress","x");
},50);
setTimeout(()=>process.exit(1),20_000);
`,
        { mode: 0o755 },
      );
      const job = (await service.api.jobs(session.id)).find(
        (definition) => definition.command === "./gradlew build",
      );
      assert(job);
      service.api.run(session.id, "", [], job.key);
    }
    const progress = (cwd: string) =>
      readFileSync(join(cwd, "progress"), "utf8");
    await waitFor(() => {
      assert(progress(first.cwd).length > 0);
      assert(progress(second.cwd).length > 0);
    });
    for (let attempt = 0; attempt < 10; attempt++)
      service.api.interrupt(first.id);
    assert.throws(() => service.api.run(first.id, "duplicate"));
    await waitFor(() => assert(!service.tasks.has(first.id)));
    assert.equal(service.store.get(first.id).state, "interrupted");
    const stopped = progress(first.cwd);
    const continued = progress(second.cwd);
    await sleep(observeStopMs);
    assert.equal(progress(first.cwd), stopped);
    assert(progress(second.cwd).length > continued.length);
    assert.equal(service.store.get(second.id).state, "running");
    writeFileSync(join(second.cwd, "finish"), "");
    await waitFor(() => assert.equal(service.tasks.size, 0));
    assert.equal(service.store.get(second.id).state, "completed");
  },
);

test(
  "承認待ちに作業先を削除しても拒否の回答は送信できる",
  options,
  async (context) => {
    const { service, repo, git, approvalLog } = workspace(context);
    const { id, cwd } = await service.api.create(repo, "作業先を削除");
    service.api.run(id, "refuse");
    await waitFor(() =>
      assert.equal(service.api.detail(id).asks[0]?.kind, "approval"),
    );
    const approval = service.api.detail(id).asks[0];
    git("worktree", "remove", "--force", cwd);
    await service.api.answer(id, approval.id, "decline");
    await waitFor(() => assert(!service.tasks.has(id)));
    assert.equal(readFileSync(approvalLog, "utf8"), "declined\n");
    assert.equal(existsSync(cwd), false);
    assert.equal(service.store.get(id).state, "completed");
  },
);

test(
  "承認要求の撤回後に同じRPC IDでコマンドが変更されても元の承認は流用できない",
  options,
  async (context) => {
    const { service, repo, approvalLog } = workspace(context);
    const { id, cwd } = await service.api.create(repo, "コマンド再提示");
    service.api.run(id, "revise");
    const request = () => service.api.detail(id).asks[0];
    await waitFor(() => assert.match(request()?.text ?? "", /write A/));
    const original = request().id;
    writeFileSync(approvalLog + ".revise", "");
    await waitFor(() => assert.match(request()?.text ?? "", /write B/));
    const next = request().id;
    assert.notEqual(next, original);
    await assert.rejects(service.api.answer(id, original, "accept"), /期限/);
    await service.api.answer(id, next, "decline");
    await waitFor(() => assert(!service.tasks.has(id)));
    const history = service.api.detail(id).events;
    const approvals = history.filter((event) => event.kind === "approval");
    assert.equal(approvals.length, 2);
    assert.deepEqual(
      history
        .filter((event) => event.kind === "decision")
        .map((event) => event.text),
      ["#" + approvals[1].seq + " decline"],
    );
    assert.equal(readFileSync(approvalLog, "utf8"), "declined\n");
    assert.equal(readFileSync(join(cwd, "shared.txt"), "utf8"), "base\n");
  },
);

test(
  "ビルド開始通知で作業先が置き換わったらコマンドを起動しない",
  options,
  async (context) => {
    const { service, repo } = workspace(context, (sessionId) => {
      if (service.api.detail(sessionId).events.at(-1)?.kind !== "command")
        return;
      const path = service.store.get(sessionId).cwd;
      renameSync(path, path + ".old");
      cpSync(path + ".old", path, { recursive: true });
    });
    const { id, cwd } = await service.api.create(repo, "ビルド");
    writeFileSync(join(cwd, "Makefile"), "all:\n\t@echo ran > runs.txt\n");
    const job = (await service.api.jobs(id)).find(
      (job) => job.command === "make all",
    );
    assert.ok(job);
    service.api.run(id, "", [], job.key);
    await waitFor(() => assert(!service.tasks.has(id)));
    assert.ok(existsSync(cwd + ".old"));
    assert.equal(existsSync(join(cwd, "runs.txt")), false);
    assert.equal(service.store.get(id).state, "failed");
  },
);
