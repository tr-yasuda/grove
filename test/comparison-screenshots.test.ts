import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi, type TestContext } from "vitest";
import { Service } from "../src/service.ts";
import { testGitIdentity } from "./fixtures/gitIdentity.ts";

const outputPath = "output/画面.png";
const pngBase64 =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";
const png = Buffer.from(pngBase64, "base64");
const captureFixture = `import { copyFileSync, linkSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
writeFileSync('output-started', '');
const mode = readFileSync('mode', 'utf8');
if (mode === 'missing') process.exit(0);
mkdirSync('output', { recursive: true });
const destination = ${JSON.stringify(outputPath)};
if (mode === 'oversized') writeFileSync(destination, Buffer.alloc(2097153));
else if (mode === 'corrupt') writeFileSync(destination, readFileSync('fixture').subarray(0, 44));
else if (mode === 'link') symlinkSync('../fixture', destination);
else if (mode === 'hardlink') linkSync('fixture', destination);
else copyFileSync('fixture', destination);
if (mode === 'failed') process.exit(1);
if (mode === 'interrupt') setInterval(() => {}, 1000);
`;

async function fixture(context: TestContext) {
  const root = mkdtempSync(join(tmpdir(), "grove-compare-png-"));
  const repo = join(root, "repo");
  const database = join(root, "grove.sqlite");
  mkdirSync(repo);
  vi.stubEnv("ADE_WORKTREES", join(root, "trees"));
  const git = (...args: string[]) => execFileSync("git", args, { cwd: repo });
  const work = { service: new Service(database, () => {}) };
  context.onTestFinished(async () => {
    await work.service.shutdown();
    work.service.store.db.close();
    vi.unstubAllEnvs();
    rmSync(root, { recursive: true, force: true });
  });
  writeFileSync(join(repo, "Makefile"), "test:\n\t@node capture.mjs\n");
  writeFileSync(join(repo, "capture.mjs"), captureFixture);
  writeFileSync(join(repo, ".gitignore"), "/output/\n/output-started\n");
  writeFileSync(join(repo, "fixture"), png);
  writeFileSync(join(repo, "mode"), "ok");
  git("init", "-q");
  git("add", ".");
  git(...testGitIdentity, "commit", "-qm", "Initial");
  const source = await work.service.api.create(repo, "source");
  const before = (await work.service.api.inspect(source.id)).rev;
  const job = (await work.service.api.jobs(source.id)).find(
    ({ command }) => command === "make test",
  );
  if (!job) throw Error("比較タスクがありません。");
  return {
    work,
    before,
    source,
    job,
    async run(after: string) {
      return work.service.api.compareJobs(
        source.id,
        before,
        after,
        job.key,
        outputPath,
      );
    },
    async wait() {
      await vi.waitFor(() => expect(work.service.tasks.size).toBe(0), {
        timeout: 15_000,
      });
    },
    async restart() {
      await work.service.shutdown();
      work.service.store.db.close();
      work.service = new Service(database, () => {});
    },
  };
}

it.for([
  ["ファイルなし", "missing", "missing", "completed"],
  ["過大なファイル", "oversized", "tooLarge", "completed"],
  ["欠損した PNG", "corrupt", "invalid", "completed"],
  ["生成されたシンボリックリンク", "link", "unsafe", "completed"],
  ["生成されたハードリンク", "hardlink", "unsafe", "completed"],
  ["画像を作成したあとにタスクが失敗", "failed", "requested", "failed"],
])(
  "片側が%sの場合に他方の画像と混同しない",
  {
    skip: process.platform === "win32",
    timeout: 25_000,
  },
  async ([_case, mode, imageStatus, taskState], context) => {
    const comparison = await fixture(context);
    const { source, work } = comparison;
    writeFileSync(join(source.cwd, "mode"), mode);
    const after = (await work.service.api.inspect(source.id)).rev;
    const batch = await comparison.run(after);
    await comparison.wait();
    expect(
      work.service.api
        .jobComparisons(source.id)
        .map(({ target, state, screenshotStatus }) => [
          target,
          state,
          screenshotStatus,
        ]),
    ).toEqual([
      [comparison.before, "completed", "saved"],
      [after, taskState, imageStatus],
    ]);
    expect(work.service.api.jobComparisonScreenshots(source.id, batch)).toEqual(
      [
        {
          side: 0,
          status: "saved",
          width: 1,
          height: 1,
          url: `data:image/png;base64,${pngBase64}`,
        },
        { side: 1, status: imageStatus },
      ],
    );
  },
);

it.for(["file", "parentLink"] as const)(
  "開始前に %s がある側ではタスクを起動しない",
  {
    skip: process.platform === "win32",
    timeout: 25_000,
  },
  async (existing, context) => {
    const comparison = await fixture(context);
    const { source, work } = comparison;
    writeFileSync(join(source.cwd, ".gitignore"), "/output-started\n");
    if (existing === "file") {
      mkdirSync(join(source.cwd, "output"));
      writeFileSync(join(source.cwd, outputPath), png);
    } else {
      mkdirSync(join(source.cwd, "elsewhere"));
      writeFileSync(join(source.cwd, "elsewhere", "画面.png"), png);
      symlinkSync("elsewhere", join(source.cwd, "output"));
    }
    const after = (await work.service.api.inspect(source.id)).rev;
    const batch = await comparison.run(after);
    await comparison.wait();
    const [, blocked] = work.service.api.jobComparisons(source.id);
    expect(blocked.state).toBe("failed");
    const cwd = work.service.store.get(blocked.child).cwd;
    expect(existsSync(join(cwd, "output-started"))).toBe(false);
    expect(readFileSync(join(cwd, outputPath))).toEqual(png);
    expect(
      work.service.api.jobComparisonScreenshots(source.id, batch)[1],
    ).toEqual({ side: 1, status: existing === "file" ? "exists" : "unsafe" });
  },
);

it(
  "画像を書いた側を中断すると再実行と再起動でも画像を差し替えず、Grove のコピーだけを削除できる",
  {
    skip: process.platform === "win32",
    timeout: 25_000,
  },
  async (context) => {
    const comparison = await fixture(context);
    const { source, work, job } = comparison;
    writeFileSync(join(source.cwd, "mode"), "interrupt");
    const after = (await work.service.api.inspect(source.id)).rev;
    const batch = await comparison.run(after);
    const [successful, stopped] = work.service.api.jobComparisons(source.id);
    const stoppedCwd = work.service.store.get(stopped.child).cwd;
    await vi.waitFor(
      () => expect(readFileSync(join(stoppedCwd, outputPath))).toEqual(png),
      { timeout: 15_000 },
    );
    work.service.api.interrupt(stopped.child);
    await comparison.wait();
    expect(work.service.api.jobComparisons(source.id)[1].state).toBe(
      "interrupted",
    );
    const initialImages = work.service.api.jobComparisonScreenshots(
      source.id,
      batch,
    );
    expect(initialImages[1]).toEqual({ side: 1, status: "requested" });
    writeFileSync(join(stoppedCwd, "mode"), "ok");
    work.service.api.run(stopped.child, "", [], job.key);
    await comparison.wait();
    expect(work.service.store.get(stopped.child).state).toBe("completed");
    await comparison.restart();
    expect(work.service.api.jobComparisonScreenshots(source.id, batch)).toEqual(
      initialImages,
    );
    expect(
      work.service.api.jobComparisonScreenshots(stopped.child, batch),
    ).toEqual([]);
    work.service.api.removeJobComparisonScreenshots(source.id, batch);
    await comparison.restart();
    expect(work.service.api.jobComparisonScreenshots(source.id, batch)).toEqual(
      [
        { side: 0, status: "removed" },
        { side: 1, status: "requested" },
      ],
    );
    expect(
      readFileSync(
        join(work.service.store.get(successful.child).cwd, outputPath),
      ),
    ).toEqual(png);
  },
);
