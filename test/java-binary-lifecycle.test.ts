import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import {
  access,
  mkdir,
  mkdtemp,
  readFile,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { test, vi } from "vitest";
import { Service } from "../src/service.ts";
import { testGitIdentity } from "./fixtures/gitIdentity.ts";

test.each(["ファイル移動", "Grove 終了"] as const)(
  "%sで実プロセスと一時コピーを片付ける",
  { skip: process.platform === "win32", timeout: 15_000 },
  async (reason) => {
    const root = await mkdtemp(join(tmpdir(), "grove-java-cancel-"));
    const repository = join(root, "repo");
    const launcher = join(root, "bin");
    const started = join(root, "started");
    await mkdir(repository);
    await mkdir(launcher);
    await writeFile(
      join(launcher, "java"),
      `#!/bin/sh
printf '%s\\n%s\\n' "$PWD" "$$" > ${JSON.stringify(started)}
exec sleep 60
`,
      { mode: 0o700 },
    );
    vi.stubEnv("ADE_WORKTREES", join(root, "trees"));
    vi.stubEnv("PATH", launcher + delimiter + process.env.PATH);
    const git = (...args: string[]) =>
      execFileSync("git", args, { cwd: repository });
    const service = new Service(join(root, "profile.sqlite"), () => {});
    let stopped = false;
    try {
      await writeFile(
        join(repository, "Sample.class"),
        Buffer.from("cafebabe", "hex"),
      );
      git("init", "-q");
      git("add", "-f", "Sample.class");
      git(...testGitIdentity, "commit", "-qm", "Java fixture");
      const session = await service.api.create(repository, reason);
      const requestId = randomUUID();
      const result = service.api.javaBinaryView(
        session.id,
        "Sample.class",
        { mode: "bytecode" },
        requestId,
      );
      const rejected = assert.rejects(result, { name: "AbortError" });
      const [scratch, pid] = await vi.waitFor(
        async () => {
          const [scratch, pid] = (await readFile(started, "utf8"))
            .trim()
            .split("\n");
          assert(scratch && pid);
          return [scratch, Number(pid)] as const;
        },
        { timeout: 5_000 },
      );
      await access(join(scratch, "classes", "Main.class"));
      if (reason === "Grove 終了") {
        await service.shutdown();
        stopped = true;
      } else {
        service.api.cancelJavaBinaryView(session.id, requestId);
        await rejected;
      }
      await assert.rejects(access(scratch), { code: "ENOENT" });
      assert.throws(() => process.kill(pid, 0), { code: "ESRCH" });
      await rejected;
    } finally {
      if (!stopped) await service.shutdown();
      await rm(root, { recursive: true, force: true });
      vi.unstubAllEnvs();
    }
  },
);
