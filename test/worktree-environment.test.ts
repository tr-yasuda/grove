import { testGitIdentity } from "./fixtures/gitIdentity.ts";
import { execFileSync } from "node:child_process";
import assert from "node:assert/strict";
import { test } from "vitest";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { delimiter, join } from "node:path";
import { tmpdir } from "node:os";
import { setTimeout as sleep } from "node:timers/promises";
import { worktreeEnvironment } from "../src/platform/worktreeEnvironment.ts";
import { Service } from "../src/service.ts";

test("worktreeの環境変数名は大文字小文字を区別せず照合し、SSHの設定は保持する", () => {
  const inherited = {
    Git_Dir: "/parent/.git",
    GIT_COMMON_DIR: "/parent/.git",
    GIT_CONFIG_COUNT: "1",
    GIT_CONFIG_KEY_0: "core.worktree",
    GIT_CONFIG_VALUE_0: "/parent",
    GIT_SSH_COMMAND: "ssh",
    SSH_AUTH_SOCK: "/ssh-agent",
    PATH: "/bin",
    PWD: "/parent",
  };
  assert.deepEqual(worktreeEnvironment("/checkout", inherited), {
    GIT_SSH_COMMAND: "ssh",
    SSH_AUTH_SOCK: "/ssh-agent",
    PATH: "/bin",
    PWD: "/checkout",
  });
  assert.equal(inherited.Git_Dir, "/parent/.git");
});

test(
  "Gitフックから起動してもCodex、ビルドジョブ、PTYはセッションの作業先でGitを実行する",
  {
    skip: process.platform === "win32",
    timeout: 30_000,
  },
  async (context) => {
    const root = mkdtempSync(join(tmpdir(), "grove-hook-"));
    const repo = join(root, "parent");
    context.onTestFinished(() =>
      rmSync(root, { recursive: true, force: true }),
    );
    execFileSync("git", ["init", "-q", repo]);
    execFileSync("git", [
      "-C",
      repo,
      ...testGitIdentity,
      "commit",
      "--allow-empty",
      "-qm",
      "base",
    ]);
    const overrides = {
      PATH:
        join(import.meta.dirname, "fixtures") + delimiter + process.env.PATH,
      ADE_WORKTREES: join(root, "trees"),
      GROVE_FAKE: "1",
      SHELL: "/bin/sh",
      GIT_DIR: join(repo, ".git"),
      GIT_WORK_TREE: repo,
      GIT_INDEX_FILE: join(repo, ".git", "index"),
    };
    for (const [name, value] of Object.entries(overrides)) {
      const original = process.env[name];
      context.onTestFinished(() => {
        if (original === undefined) delete process.env[name];
        else process.env[name] = original;
      });
      process.env[name] = value;
    }

    const service = new Service(":memory:", () => {});
    const { Shells } = await import("../src/modules/terminal/shell.ts");
    let output = "";
    const shells = new Shells(service.store, (_, text) => {
      output += text;
    });
    try {
      const { id, cwd } = await service.api.create(repo, "Hook");
      const waitForTurn = async () => {
        while (service.tasks.has(id)) {
          context.signal.throwIfAborted();
          await sleep(10);
        }
        assert.equal(service.store.get(id).state, "completed");
      };
      service.api.run(id, "verify checkout");
      await waitForTurn();

      const verifyCheckout =
        'test -z "$GIT_INDEX_FILE" && test "$(git rev-parse --show-toplevel)" = "$PWD"';
      writeFileSync(join(cwd, "build.gradle"), "");
      writeFileSync(join(cwd, "gradlew"), `#!/bin/sh\n${verifyCheckout}\n`, {
        mode: 0o700,
      });
      const [job] = await service.api.jobs(id);
      service.api.run(id, "", [], job.key);
      await waitForTurn();

      await shells.attach(id, 120, 24);
      shells.input(id, `${verifyCheckout}; printf 'PTY[%s]\\n' "$?"\r`);
      while (!/PTY\[\d+\]/.test(output)) {
        context.signal.throwIfAborted();
        await sleep(10);
      }
      assert.match(output, /PTY\[0\]/);
    } finally {
      await shells.close();
      await service.shutdown();
      service.store.db.close();
    }
  },
);
