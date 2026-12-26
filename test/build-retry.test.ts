import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, vi } from "vitest";
import { Service } from "../src/service.ts";
import { content } from "../src/modules/git/diff.ts";

test(
  "SQLiteへの書き込みに失敗しても、保存を再試行するとビルドを再実行せずに出力を一度だけ記録する",
  { timeout: 30000, skip: process.platform === "win32" },
  async ({ onTestFinished }) => {
    const root = mkdtempSync(join(tmpdir(), "grove-build-retry-"));
    const repo = join(root, "repo");
    const service = new Service(join(root, "state.sqlite"), () => {});
    onTestFinished(async () => {
      try {
        await service.shutdown();
      } finally {
        service.store.db.close();
        vi.unstubAllEnvs();
        rmSync(root, { recursive: true, force: true });
      }
    });
    vi.stubEnv("ADE_WORKTREES", join(root, "trees"));
    mkdirSync(repo);
    const git = (...args: string[]) => execFileSync("git", args, { cwd: repo });
    git("init", "-q");
    const marker = "grove-build-output-7281";
    writeFileSync(
      join(repo, "Makefile"),
      `all:\n\t@echo ran >> runs.txt\n\t@echo ${marker}\n\t@echo "$(CURDIR)/src/a.ts:2:7"\n\t@echo "Tests  1 failed"\n`,
    );
    writeFileSync(join(repo, "empty.ts"), "");
    symlinkSync("empty.ts", join(repo, "linked.ts"));
    git("add", "Makefile", "empty.ts", "linked.ts");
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
    const { id, cwd } = await service.api.create(repo, "Build");
    const job = (await service.api.jobs(id)).find(
      (definition) => definition.command === "make all",
    );
    assert.ok(job);
    const runs = () => readFileSync(join(cwd, "runs.txt"), "utf8");
    const output = () =>
      service.api
        .detail(id)
        .events.filter((e) => e.kind === "output")
        .map((e) => e.text)
        .join("");
    const { db } = service.store;
    db.exec(`CREATE TEMP TRIGGER block_output BEFORE INSERT ON events
      WHEN NEW.kind = 'output'
      BEGIN SELECT RAISE(ABORT, 'build output blocked'); END;`);
    const before = (await service.api.inspect(id)).rev;
    service.api.run(id, "", [], job.key);
    await vi.waitFor(() => assert(!service.tasks.has(id)), { timeout: 15000 });
    assert.equal(runs(), "ran\n");
    assert.equal(output(), "");
    assert.equal(service.api.detail(id).pendingOutcome, true);
    assert.throws(() => service.api.retryOutcome(id), /build output blocked/);
    assert.equal(service.api.detail(id).pendingOutcome, true);
    db.exec("DROP TRIGGER block_output");
    service.api.retryOutcome(id);
    assert.ok(!service.api.detail(id).pendingOutcome);
    assert.equal(service.store.get(id).state, "failed");
    assert.ok(
      service.api
        .detail(id)
        .events.some(
          (event) =>
            event.kind === "error" &&
            event.text.includes("build output blocked"),
        ),
    );
    assert.throws(() => service.api.retryOutcome(id));
    assert.equal(output().split(marker).length - 1, 1);
    assert.equal(runs(), "ran\n");
    assert.equal(service.tasks.size, 0);
    const events = service.api
      .detail(id)
      .events.filter((event) => event.kind === "jobResult");
    assert.equal(events.length, 1);
    assert.deepEqual(events[0].jobResult, {
      state: "failed",
      command: "make all",
      revision: before,
      summary: "Tests  1 failed",
      locations: [{ path: "src/a.ts", line: 2 }],
    });
    const after = (await service.api.inspect(id)).rev;
    assert.notEqual(after, before);
    assert.equal(await content(cwd, before, "linked.ts"), "empty.ts");
    assert.deepEqual(await service.api.snapshotFile(id, before, "linked.ts"), {
      exists: true,
      symlink: true,
      text: "",
    });
    assert.deepEqual(await service.api.snapshotFile(id, before, "runs.txt"), {
      exists: false,
      text: "",
    });
    assert.deepEqual(await service.api.snapshotFile(id, before, "empty.ts"), {
      exists: true,
      text: "",
    });
    assert.deepEqual(await service.api.snapshotFile(id, after, "runs.txt"), {
      exists: true,
      text: "ran\n",
    });
  },
);
