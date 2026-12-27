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
import { z } from "zod";
import { logger } from "../src/platform/logger.ts";
import { Service } from "../src/service.ts";
import { testGitIdentity } from "../test/fixtures/gitIdentity.ts";

const step = z.tuple([
  z.enum([
    "begin",
    "deleted",
    "foreign",
    "copy",
    "stopped",
    "declined",
    "revised",
    "finish",
  ]),
  z.enum(["pending", "accepted", "blocked", "ignored"]),
  z.enum(["first", "second", "none"]),
  z.enum(["accept", "decline", "none"]),
  z.enum(["waiting", "interrupted", "completed"]),
]);
type History = z.infer<typeof step>[];

function installFixture(source: string, folder: string, name: string) {
  mkdirSync(folder);
  const target = join(folder, name + ".ts");
  copyFileSync(source, target);
  chmodSync(target, 0o755);
  symlinkSync(target, join(folder, name));
}

async function until(condition: () => boolean, label: string) {
  const deadline = Date.now() + 10_000;
  while (!condition()) {
    assert(Date.now() < deadline, label);
    await sleep(10);
  }
}

async function replayHistory(
  history: History,
  scratch: string,
  scenario: number,
  repo: string,
  realPath: string,
  codexPath: string,
  gatedPath: string,
) {
  const label = history.map(([operation]) => operation).join(" → ");
  const gate = join(scratch, "approval-" + scenario);
  const approvalLog = join(scratch, "wire-" + scenario);
  process.env.GROVE_APPROVAL_GIT_GATE = gate;
  process.env.GROVE_APPROVAL_LOG = approvalLog;
  const service = new Service(
    join(scratch, `history-${scenario}.sqlite`),
    () => {},
  );
  const { api } = service;
  let answer:
    | Promise<{ accepted: true } | { accepted: false; error: unknown }>
    | undefined;
  const git = (...args: string[]) =>
    execFileSync("git", [...testGitIdentity, "-C", repo, ...args], {
      env: { ...process.env, PATH: realPath },
    });
  try {
    const { id, cwd } = await api.create(repo, "承認の照合");
    const details = () => api.detail(id);
    const ask = () => details().asks[0];
    const revised = history.some(([operation]) => operation === "revised");
    const declined = history.some(([operation]) => operation === "declined");
    api.run(id, revised ? "revise" : declined ? "refuse" : "A");
    await until(() => ask()?.kind === "approval", label);
    const original = ask().id;
    const approvalText = () =>
      details().events.filter((event) => event.kind === "approval");
    const firstSequence = approvalText()[0].seq;
    const decisions = () =>
      details()
        .events.filter((event) => event.kind === "decision")
        .map((event) => event.text);
    const wire = () =>
      existsSync(approvalLog) ? readFileSync(approvalLog, "utf8") : "";
    let next: string | undefined;
    for (const [operation, result, visible, decision, execution] of history) {
      switch (operation) {
        case "begin":
          process.env.PATH = gatedPath;
          try {
            answer = api.answer(id, original, "accept").then(
              () => ({ accepted: true }),
              (error: unknown) => ({ accepted: false, error }),
            );
            await until(() => existsSync(gate + ".waiting"), label);
          } finally {
            process.env.PATH = codexPath;
          }
          break;
        case "deleted":
        case "foreign":
          git("worktree", "remove", "--force", cwd);
          if (operation === "foreign")
            git("worktree", "add", "--quiet", "--detach", cwd, "HEAD");
          break;
        case "copy":
          renameSync(cwd, cwd + ".old");
          cpSync(cwd + ".old", cwd, { recursive: true });
          break;
        case "stopped":
          api.interrupt(id);
          break;
        case "declined":
          await api.answer(id, original, "decline");
          break;
        case "revised":
          writeFileSync(approvalLog + ".revise", "");
          await until(
            () => ask() !== undefined && ask().id !== original,
            label,
          );
          assert.match(ask().text, /write B/, label);
          next = ask().id;
          break;
        case "finish": {
          assert(answer, label);
          writeFileSync(gate + ".resume", "");
          const reply = await answer;
          assert.equal(reply.accepted, result === "accepted", label);
          if (!reply.accepted)
            assert.match(String(reply.error), /期限|作業ツリー/, label);
          break;
        }
      }
      assert.equal(details().asks.length, visible === "none" ? 0 : 1, label);
      assert.equal(
        ask()?.id,
        visible === "first"
          ? original
          : visible === "second"
            ? next
            : undefined,
        label,
      );
      assert.deepEqual(
        decisions(),
        decision === "none" ? [] : [`#${firstSequence} ${decision}`],
        label,
      );
      if (operation === "finish" && execution !== "waiting")
        await until(() => !service.tasks.has(id), label);
      if (operation === "finish" || visible !== "none")
        assert.equal(
          api.list().find((session) => session.id === id)?.state,
          execution,
          label,
        );
      if (operation === "finish")
        assert.equal(
          wire(),
          decision === "accept"
            ? "accepted\n"
            : decision === "decline"
              ? "declined\n"
              : "",
          label,
        );
      else if (decision === "none") assert.equal(wire(), "", label);
    }

    if (next) {
      const nextSequence = approvalText()[1].seq;
      await api.answer(id, next, "decline");
      await until(() => !service.tasks.has(id), label);
      assert.deepEqual(decisions(), [`#${nextSequence} decline`], label);
      assert.equal(wire(), "declined\n", label);
    }
    const path = join(cwd, "shared.txt");
    if (history.some(([operation]) => operation === "deleted"))
      assert(!existsSync(path), label);
    else
      assert.equal(
        readFileSync(path, "utf8"),
        history.at(-1)?.[1] === "accepted" ? "A\n" : "base\n",
        label,
      );
    if (existsSync(cwd + ".old"))
      assert.equal(
        readFileSync(join(cwd + ".old", "shared.txt"), "utf8"),
        "base\n",
        label,
      );
  } finally {
    if (answer) {
      writeFileSync(gate + ".resume", "");
      await answer;
    }
    try {
      await service.shutdown();
    } finally {
      service.store.db.close();
    }
  }
}

export async function replayAnswerOwnership(data: unknown) {
  const histories = z.array(z.array(step).min(2).max(4)).length(16).parse(data);
  assert.equal(
    new Set(
      histories.map((history) =>
        history.map(([operation]) => operation).join("/"),
      ),
    ).size,
    histories.length,
  );
  const scratch = mkdtempSync(join(tmpdir(), "grove-answer-"));
  const repo = join(scratch, "repo");
  const env = {
    PATH: process.env.PATH,
    GROVE_FAKE: process.env.GROVE_FAKE,
    GROVE_APPROVAL_GIT_GATE: process.env.GROVE_APPROVAL_GIT_GATE,
    GROVE_APPROVAL_GIT_PATH: process.env.GROVE_APPROVAL_GIT_PATH,
    GROVE_APPROVAL_LOG: process.env.GROVE_APPROVAL_LOG,
    ADE_WORKTREES: process.env.ADE_WORKTREES,
  };
  try {
    assert(env.PATH);
    const codexFolder = join(scratch, "provider");
    const gitFolder = join(scratch, "git");
    installFixture("test/fixtures/parallel-codex.ts", codexFolder, "codex");
    installFixture("specs/fixtures/approvalGit.ts", gitFolder, "git");
    const codexPath = [codexFolder, env.PATH].join(delimiter);
    const gatedPath = [gitFolder, codexPath].join(delimiter);
    process.env.PATH = codexPath;
    process.env.GROVE_FAKE = "1";
    process.env.GROVE_APPROVAL_GIT_PATH = env.PATH;
    process.env.ADE_WORKTREES = join(scratch, "trees");
    mkdirSync(repo);
    const git = (...args: string[]) =>
      execFileSync("git", [...testGitIdentity, ...args], { cwd: repo });
    git("init", "-q");
    writeFileSync(join(repo, "shared.txt"), "base\n");
    git("add", "shared.txt");
    git("commit", "-qm", "base");

    for (const [scenario, history] of histories.entries())
      await replayHistory(
        history,
        scratch,
        scenario,
        repo,
        env.PATH,
        codexPath,
        gatedPath,
      );
    const steps = histories.reduce(
      (count, history) => count + history.length,
      0,
    );
    logger.info(
      `承認の照合 ${histories.length} 履歴 ${steps} 操作でQuintとサービスが一致`,
    );
  } finally {
    for (const [name, prior] of Object.entries(env)) {
      if (prior === undefined) delete process.env[name];
      else process.env[name] = prior;
    }
    rmSync(scratch, { recursive: true, force: true });
  }
}
