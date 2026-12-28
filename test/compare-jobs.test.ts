import { errorWithMessage } from "./errorWithMessage.ts";
import { expect, it, vi, type TestContext } from "vitest";
import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
  readFileSync,
  renameSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as definitions from "../src/modules/build/jobs.ts";
import { Service } from "../src/service.ts";
async function setup(
  { onTestFinished }: TestContext,
  notify: (id: string) => void = () => {},
) {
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
  let service = new Service(database, notify);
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
  return {
    service,
    source,
    before,
    after,
    job,
    restart: async () => {
      await service.shutdown();
      service.store.db.close();
      service = new Service(database, notify);
      return service;
    },
  };
}

it(
  "比較タスクの探索中に作業先が変わればコマンドを起動せず指定版の結果も残さない",
  { timeout: 30000, skip: process.platform === "win32" },
  async (context) => {
    const { service, source, before, after, job } = await setup(context);
    const discover = definitions.jobs;
    const spy = vi
      .spyOn(definitions, "jobs")
      .mockImplementation(async (cwd) => {
        const tasks = await discover(cwd);
        writeFileSync(join(cwd, "value"), "good but changed\n");
        return tasks;
      });
    context.onTestFinished(() => {
      spy.mockRestore();
    });
    const batch = await service.api.compareJobs(
      source.id,
      before,
      after,
      job.key,
      "runs.png",
    );
    await vi.waitFor(() => expect(service.tasks.size).toBe(0), {
      timeout: 20000,
    });
    expect(service.api.jobComparisonScreenshots(source.id, batch)).toEqual([
      { side: 0, status: "requested" },
      { side: 1, status: "requested" },
    ]);
    const rows = service.api.jobComparisons(source.id);
    expect(rows).toHaveLength(2);
    expect(spy).toHaveBeenCalledTimes(2);
    for (const row of rows) {
      const cwd = service.store.get(row.child).cwd;
      expect(existsSync(join(cwd, "runs"))).toBe(false);
      expect(row.state).toBe("failed");
      expect(row.result).toBeUndefined();
      expect(row.output).toContain("開始版");
      expect(
        service.store
          .events(row.child)
          .some(
            (event) => event.kind === "command" || event.kind === "jobResult",
          ),
      ).toBe(false);
    }
  },
);

it(
  "同じタスクを異なる2版で実行し、後続の再実行や再起動で判定を変更しない",
  { timeout: 30000, skip: process.platform === "win32" },
  async (context) => {
    const { service, source, before, after, job, restart } =
      await setup(context);
    await expect(
      service.api.compareJobs(source.id, before, before, job.key),
    ).rejects.toThrow(errorWithMessage(/異なる2つ/));
    const run = service.api.compareJobs(source.id, before, after, job.key);
    await expect(
      service.api.compareJobs(source.id, before, after, job.key),
    ).rejects.toThrow(errorWithMessage(/進行中/));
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
    const reopened = await restart();
    expect(reopened.api.jobComparisons(source.id)).toEqual(rows);
  },
);

it(
  "比較出力の先頭で分断した絵文字だけを除き、上限に収まる絵文字は残す",
  { timeout: 30000, skip: process.platform === "win32" },
  async (context) => {
    const { service, source, job } = await setup(context);
    const status = "\n終了コード 0";
    const tail = "good".padEnd(4096 - "🌱".length - status.length, "x");
    const value = join(source.cwd, "value");
    writeFileSync(value, "🌱" + tail + "!");
    const before = (await service.api.inspect(source.id)).rev;
    writeFileSync(value, "🌱" + tail);
    const after = (await service.api.inspect(source.id)).rev;
    await service.api.compareJobs(source.id, before, after, job.key);
    await vi.waitFor(() => expect(service.tasks.size).toBe(0), {
      timeout: 20000,
    });
    const rows = service.api.jobComparisons(source.id);
    expect(rows[0].output).toBe(tail + "!" + status);
    expect(rows[1].output).toBe("🌱" + tail + status);
  },
);

it(
  "比較の作業先が同じ内容の別ディレクトリに置き換わると、その側の失敗理由を表示する",
  { timeout: 30000, skip: process.platform === "win32" },
  async (context) => {
    const changes: { replaceDirectory?: (id: string) => void } = {};
    const { service, source } = await setup(context, (id) =>
      changes.replaceDirectory?.(id),
    );
    const modulePath = "packages/api";
    const original = join(source.cwd, modulePath);
    const definition = "test:\n\t@touch started\n";
    mkdirSync(original, { recursive: true });
    writeFileSync(join(original, "Makefile"), definition);
    const before = (await service.api.inspect(source.id)).rev;
    writeFileSync(join(source.cwd, "value"), "second rev\n");
    const after = (await service.api.inspect(source.id)).rev;
    const job = (await service.api.jobs(source.id)).find(
      ({ modulePath: path, command }) =>
        path === modulePath && command === "make test",
    );
    expect(job?.moduleVersion).toBeDefined();
    if (!job) throw Error("モジュールのタスクなし");
    let replaced: string | undefined;
    changes.replaceDirectory = (id) => {
      if (replaced || !service.tasks.has(id)) return;
      replaced = id;
      const cwd = service.store.get(id).cwd;
      const child = join(cwd, modulePath);
      renameSync(child, join(cwd, "..", id + "-previous"));
      mkdirSync(child);
      writeFileSync(join(child, "Makefile"), definition);
    };
    await service.api.compareJobs(source.id, before, after, job.key);
    await vi.waitFor(() => expect(service.tasks.size).toBe(0), {
      timeout: 10000,
    });
    expect(replaced).toBeDefined();
    const rows = service.api.jobComparisons(source.id);
    const failed = rows.find((row) => row.child === replaced);
    const completed = rows.find((row) => row.child !== replaced);
    expect(failed?.state).toBe("failed");
    expect(failed?.output).toContain("もう一度選択");
    expect(failed?.taskFailure).toBe("taskModuleChanged");
    expect(completed?.result?.modulePath).toBe(modulePath);
    expect(completed?.state).toBe("completed");
  },
);
