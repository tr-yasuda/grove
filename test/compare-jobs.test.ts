import { expect, it, vi } from "vitest";
import { execFileSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
  readFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Service } from "../src/service.ts";
it(
  "同じタスクを異なる2版で実行し、後続の再実行や再起動で判定を変更しない",
  { timeout: 30000, skip: process.platform === "win32" },
  async ({ onTestFinished }) => {
    const directory = mkdtempSync(join(tmpdir(), "grove-comparison-"));
    const repo = join(directory, "repo");
    mkdirSync(repo);
    vi.stubEnv("ADE_WORKTREES", join(directory, "trees"));
    const git = (...args: string[]) => execFileSync("git", args, { cwd: repo });
    git("init", "-q");
    writeFileSync(
      join(repo, "Makefile"),
      "test:\n\t@echo ran >> runs\n\t@cat value\n\t@grep -q good value\n",
    );
    writeFileSync(join(repo, "value"), "bad\n");
    git("add", ".");
    git(
      "-c",
      "user.name=Test",
      "-c",
      "user.email=test@example.org",
      "-c",
      "commit.gpgSign=false",
      "commit",
      "-qm",
      "init",
    );
    const database = join(directory, "sessions.db");
    let service = new Service(database, () => {});
    onTestFinished(async () => {
      await service.shutdown();
      service.store.db.close();
      vi.unstubAllEnvs();
      rmSync(directory, { recursive: true, force: true });
    });
    const source = await service.api.create(repo, "source");
    const before = (await service.api.inspect(source.id)).rev;
    writeFileSync(join(source.cwd, "value"), "good\n");
    const after = (await service.api.inspect(source.id)).rev;
    const job = (await service.api.jobs(source.id)).find(
      (entry) => entry.command === "make test",
    );
    if (!job) throw Error("タスクなし");
    await expect(
      service.api.compareJobs(source.id, before, before, job.key),
    ).rejects.toThrow(/異なる2つ/);
    const run = service.api.compareJobs(source.id, before, after, job.key);
    await expect(
      service.api.compareJobs(source.id, before, after, job.key),
    ).rejects.toThrow(/進行中/);
    const batch = await run;
    await vi.waitFor(() => expect(service.tasks.size).toBe(0), {
      timeout: 20000,
    });
    const rows = service.api.jobComparisons(source.id);
    expect(
      rows.map((row) => [
        row.batch,
        row.target,
        row.result?.command,
        row.state,
      ]),
    ).toEqual([
      [batch, before, "make test", "failed"],
      [batch, after, "make test", "completed"],
    ]);
    expect(rows[0].output).toContain("bad");
    expect(rows[1].output).toContain("good");
    for (const row of rows)
      expect(
        readFileSync(join(service.store.get(row.child).cwd, "runs"), "utf8"),
      ).toBe("ran\n");
    expect(readFileSync(join(source.cwd, "value"), "utf8")).toBe("good\n");
    writeFileSync(
      join(service.store.get(rows[0].child).cwd, "value"),
      "good\n",
    );
    service.api.run(rows[0].child, "", [], job.key);
    await vi.waitFor(() => expect(service.tasks.size).toBe(0), {
      timeout: 10000,
    });
    expect(service.store.get(rows[0].child).state).toBe("completed");
    expect(service.api.jobComparisons(source.id)).toEqual(rows);
    await service.shutdown();
    service.store.db.close();
    service = new Service(database, () => {});
    expect(service.api.jobComparisons(source.id)).toEqual(rows);
  },
);
