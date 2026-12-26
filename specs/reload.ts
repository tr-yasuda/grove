import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { z } from "zod";
import { withWorktreeLock } from "../src/modules/git/serialize.ts";
import { logger } from "../src/platform/logger.ts";
import { Service } from "../src/service.ts";

const reloadCase = z.tuple([
  z.enum(["saved", "failed"]),
  z.enum(["request-before-completion", "request-after-completion"]),
  z.enum(["submitted", "base", "unreachable"]),
]);

export async function replayReloads(data: unknown) {
  const scenarios = z.array(reloadCase).length(4).parse(data);
  assert.equal(
    new Set(scenarios.map(([outcome, order]) => `${outcome}/${order}`)).size,
    scenarios.length,
  );
  assert.deepEqual(
    scenarios.filter(([, , version]) => version === "unreachable"),
    [],
    "保存と再読み込みに到達できない操作順があります",
  );

  const scratch = mkdtempSync(join(tmpdir(), "grove-reload-"));
  const repo = join(scratch, "repo");
  const previousWorktrees = process.env.ADE_WORKTREES;
  const service = new Service(join(scratch, "reload.sqlite"), () => {});
  try {
    process.env.ADE_WORKTREES = join(scratch, "trees");
    mkdirSync(repo);
    const git = (...args: string[]) =>
      execFileSync("git", ["-C", repo, ...args], { stdio: "pipe" });
    const path = "ledger.txt";
    const base = "保存前\n";
    const submitted = "提出版\n";
    git("init", "-q");
    writeFileSync(join(repo, path), base);
    git("add", path);
    git(
      "-c",
      "user.name=Test",
      "-c",
      "user.email=test@example.org",
      "-c",
      "commit.gpgSign=false",
      "commit",
      "-qm",
      "base",
    );

    const { api } = service;
    for (const [outcome, order, version] of scenarios) {
      const label = `${outcome}/${order}`;
      const { id, cwd } = await api.create(repo, label);
      const expectedText = outcome === "saved" ? base : "ディスク上にない版\n";
      const write = () =>
        api.write(id, path, expectedText, submitted).then(
          () => "saved",
          (error: unknown) => {
            assert.match(String(error), /ファイルが外部で変更/, label);
            return "failed";
          },
        );

      let result: [string, string];
      if (order === "request-before-completion") {
        let writeFinished = false;
        const pending = await withWorktreeLock(cwd, async () => {
          const save = write().finally(() => {
            writeFinished = true;
          });
          const read = api.read(id, path).then((contents) => ({
            contents,
            saveWasComplete: writeFinished,
          }));
          return { save, read };
        });
        const [saved, read] = await Promise.all([pending.save, pending.read]);
        assert(
          read.saveWasComplete,
          `${label} で読み込みが保存を追い越しました`,
        );
        result = [saved, read.contents];
      } else {
        result = [await write(), await api.read(id, path)];
      }
      assert.deepEqual(
        result,
        [outcome, version === "submitted" ? submitted : base],
        label,
      );
    }
    logger.info("保存の成否と読み込み受付順の4通りでQuintとサービスが一致");
  } finally {
    if (previousWorktrees === undefined) delete process.env.ADE_WORKTREES;
    else process.env.ADE_WORKTREES = previousWorktrees;
    service.store.db.close();
    rmSync(scratch, { recursive: true, force: true });
  }
}
