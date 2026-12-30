import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test, vi, type TestContext } from "vitest";
import * as gitCli from "../src/modules/git/cli.ts";
import * as worktreeFiles from "../src/modules/git/files.ts";
import { Service } from "../src/service.ts";
import { testGitIdentity } from "./fixtures/gitIdentity.ts";

const cachedTime = new Date("2000-01-01T00:00:00.000Z");

async function fixture({ onTestFinished }: TestContext) {
  const root = mkdtempSync(join(tmpdir(), "grove-stage-cache-"));
  const repo = join(root, "repo");
  mkdirSync(repo);
  vi.stubEnv("ADE_WORKTREES", join(root, "trees"));
  const filterMarker = join(root, "filter-ran");
  vi.stubEnv("GROVE_STAGE_CACHE_FILTER_MARKER", filterMarker);
  const app = new Service(join(root, "app.sqlite"), () => {});
  onTestFinished(async () => {
    const filterRan = existsSync(filterMarker);
    vi.restoreAllMocks();
    await app.shutdown();
    app.store.db.close();
    vi.unstubAllEnvs();
    rmSync(root, { recursive: true, force: true });
    expect(filterRan).toBe(false);
  });
  const git = (cwd: string, ...args: string[]) =>
    execFileSync("git", args, { cwd, encoding: "utf8" });
  git(repo, "init", "-q");
  writeFileSync(join(repo, "stable.txt"), "base\n");
  writeFileSync(join(repo, "changing.txt"), "base\n");
  git(repo, "add", ".");
  git(repo, ...testGitIdentity, "commit", "-qm", "base");
  const { id, cwd } = await app.api.create(repo, "Review");
  for (const path of ["stable.txt", "changing.txt"])
    utimesSync(join(cwd, path), cachedTime, cachedTime);
  git(cwd, "add", "--", "stable.txt", "changing.txt");
  const attrs = git(
    cwd,
    "rev-parse",
    "--path-format=absolute",
    "--git-path",
    "info/attributes",
  ).trim();
  writeFileSync(attrs, "*.txt filter=sideeffect\n");
  git(
    cwd,
    "config",
    "filter.sideeffect.clean",
    'touch "$GROVE_STAGE_CACHE_FILTER_MARKER"; cat',
  );
  return { app, cwd, id, git };
}

test("mtimeを戻した同サイズ変更を本文から検出する", async (context) => {
  const { app, cwd, id } = await fixture(context);
  const changed = join(cwd, "changing.txt");
  writeFileSync(changed, "EDIT\n");
  utimesSync(changed, cachedTime, cachedTime);
  const open = vi.spyOn(worktreeFiles, "openForRead");
  expect(await app.api.fileStagePaths(id)).toEqual({
    staged: [],
    unstaged: [{ path: "changing.txt", status: "modified" }],
  });
  expect(open).toHaveBeenCalledWith(changed);
});

test("インデックスと同時刻のファイルは読み直し、Gitのclean filterは起動しない", async (context) => {
  const { app, cwd, id, git } = await fixture(context);
  const index = git(
    cwd,
    "rev-parse",
    "--path-format=absolute",
    "--git-path",
    "index",
  ).trim();
  utimesSync(index, cachedTime, cachedTime);
  writeFileSync(join(cwd, "changing.txt"), "base\r\n");
  const open = vi.spyOn(worktreeFiles, "openForRead");
  expect((await app.api.fileStagePaths(id)).unstaged).toEqual([
    { path: "changing.txt", status: "modified" },
  ]);
  expect(open).toHaveBeenCalledWith(join(cwd, "stable.txt"));
});

test("Gitのstat出力が未知の形式なら通常の一覧取得と本文照合へ戻る", async (context) => {
  const { app, cwd, id } = await fixture(context);
  const original = gitCli.gitReadLocal;
  const read = vi
    .spyOn(gitCli, "gitReadLocal")
    .mockImplementation(async (directory, args, options) => {
      const output = await original(directory, args, options);
      return args.includes("--debug")
        ? Buffer.concat([output, Buffer.from("  unknown stat record\n")])
        : output;
    });
  const open = vi.spyOn(worktreeFiles, "openForRead");
  expect(await app.api.fileStagePaths(id)).toEqual({
    staged: [],
    unstaged: [],
  });
  expect(read.mock.calls.some(([, args]) => args.includes("--debug"))).toBe(
    true,
  );
  expect(
    read.mock.calls.some(
      ([, args]) => args.includes("--stage") && !args.includes("--debug"),
    ),
  ).toBe(true);
  expect(open).toHaveBeenCalledWith(join(cwd, "stable.txt"));
});

test("split indexではstat高速化を使わず本文を照合する", async (context) => {
  const { app, cwd, id, git } = await fixture(context);
  git(cwd, "update-index", "--split-index");
  const open = vi.spyOn(worktreeFiles, "openForRead");
  expect(await app.api.fileStagePaths(id)).toEqual({
    staged: [],
    unstaged: [],
  });
  expect(open).toHaveBeenCalledWith(join(cwd, "stable.txt"));
});
