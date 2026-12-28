import { errorWithMessage } from "./errorWithMessage.ts";
import { execFileSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { expect, test, vi } from "vitest";
import { Service } from "../src/service.ts";
import { testGitIdentity } from "./fixtures/gitIdentity.ts";

test("作業ツリーで改名・加筆した場合に固定した HEAD に残る行だけを照合する", async ({
  onTestFinished,
}) => {
  const scratch = mkdtempSync(join(tmpdir(), "grove-git-origin-"));
  vi.stubEnv("ADE_WORKTREES", join(scratch, "trees"));
  const repo = join(scratch, "repo");
  mkdirSync(repo);
  const git = (cwd: string, ...args: string[]) =>
    execFileSync("git", args, { cwd });
  const oldPath = '旧ルール\t"2026".txt';
  const path = "割引ルール [2026].txt";
  git(repo, "init", "-q", "--object-format=sha256");
  const prior =
    "first stable rule\r\nsecond stable rule\r\nthird stable rule\r\nfourth stable rule\r\n";
  writeFileSync(join(repo, oldPath), prior);
  git(repo, "add", ".");
  git(repo, ...testGitIdentity, "commit", "-qm", "Initial billing rules");
  const service = new Service(join(scratch, "sessions.sqlite"), () => {});
  onTestFinished(async () => {
    await service.shutdown();
    service.store.db.close();
    vi.unstubAllEnvs();
    rmSync(scratch, { recursive: true, force: true });
  });
  const { id, cwd, base } = await service.api.create(repo, "Billing review");
  renameSync(join(cwd, oldPath), join(cwd, path));
  writeFileSync(
    join(cwd, path),
    "new local rule\u2028@@ -13,21 +0,0 @@\r\n" +
      prior.replace("second stable rule\r\n", ""),
  );
  const { head, rev: target } = await service.api.inspect(id);
  const shown = { base, target, head, path, oldPath, side: "new" as const };

  await expect(
    service.api.lineOrigin(id, {
      ...shown,
      line: 2,
      code: "first stable rule",
    }),
  ).resolves.toMatchObject({
    kind: "commit",
    commit: base,
    path: oldPath,
    line: 1,
  });
  await expect(
    service.api.lineOrigin(id, {
      ...shown,
      line: 3,
      code: "third stable rule",
    }),
  ).resolves.toMatchObject({
    kind: "commit",
    commit: base,
    path: oldPath,
    line: 3,
  });
  await expect(
    service.api.lineOrigin(id, {
      ...shown,
      line: 1,
      code: "new local rule\u2028@@ -13,21 +0,0 @@",
    }),
  ).resolves.toEqual({ kind: "uncommitted" });
  await expect(
    service.api.lineOrigin(id, {
      ...shown,
      line: 2,
      code: "third stable rule",
    }),
  ).resolves.toEqual({ kind: "unavailable" });
  await expect(
    service.api.lineOrigin(id, {
      ...shown,
      oldPath: path,
      line: 3,
      code: "third stable rule",
    }),
  ).resolves.toEqual({ kind: "unavailable" });
  await expect(
    service.api.lineOrigin(id, {
      ...shown,
      head: undefined,
      line: 3,
      code: "third stable rule",
    }),
  ).resolves.toEqual({ kind: "snapshot" });

  writeFileSync(join(cwd, "extra.txt"), "another edit\n");
  const latest = await service.api.inspect(id);
  expect(latest.head).toBe(head);
  expect(latest.rev).not.toBe(target);
  await expect(
    service.api.lineOrigin(id, {
      ...shown,
      line: 3,
      code: "third stable rule",
    }),
  ).resolves.toEqual({ kind: "unavailable" });
  await expect(
    service.api.lineOrigin(id, {
      ...shown,
      head: undefined,
      base: base.slice(0, 40),
      target: latest.rev,
      line: 3,
      code: "third stable rule",
    }),
  ).resolves.toEqual({ kind: "unavailable" });

  git(cwd, "add", ".");
  git(cwd, ...testGitIdentity, "commit", "-qm", "Rename billing rules");
  const commit = git(cwd, "rev-parse", "HEAD").toString().trim();
  await expect(
    service.api.lineOrigin(id, {
      ...shown,
      head: undefined,
      target: commit,
      line: 2,
      code: "first stable rule",
    }),
  ).resolves.toMatchObject({
    kind: "commit",
    commit: base,
    path: oldPath,
    line: 1,
  });

  await expect(
    service.api.lineOrigin(id, {
      ...shown,
      target: latest.rev,
      line: 3,
      code: "third stable rule",
    }),
  ).resolves.toEqual({ kind: "unavailable" });
  git(cwd, "replace", base, commit);
  await expect(
    service.api.lineOrigin(id, {
      ...shown,
      head: undefined,
      target: commit,
      line: 2,
      code: "first stable rule",
    }),
  ).resolves.toEqual({ kind: "replacements" });
});

test("浅いクローンで履歴が途切れる行に境界のコミットを帰属させない", async ({
  onTestFinished,
}) => {
  const scratch = mkdtempSync(join(tmpdir(), "grove-git-origin-shallow-"));
  vi.stubEnv("ADE_WORKTREES", join(scratch, "trees"));
  const upstream = join(scratch, "upstream");
  mkdirSync(upstream);
  const git = (...args: string[]) =>
    execFileSync("git", args, { cwd: upstream });
  const path = "billing.txt";
  git("init", "-q");
  writeFileSync(
    join(upstream, path),
    "rule added in the parent\nprevious owner\n",
  );
  git("add", ".");
  git(...testGitIdentity, "commit", "-qm", "Introduce rule");
  writeFileSync(join(upstream, path), "rule added in the parent\nnew owner\n");
  git("add", ".");
  git(...testGitIdentity, "commit", "-qm", "Change owner");
  const shallow = join(scratch, "shallow");
  git("clone", "-q", "--depth=1", pathToFileURL(upstream).href, shallow);
  git("-C", shallow, "config", "blame.showRoot", "true");
  git("-C", shallow, "config", "i18n.logOutputEncoding", "ISO-8859-1");
  const service = new Service(join(scratch, "sessions.sqlite"), () => {});
  onTestFinished(async () => {
    await service.shutdown();
    service.store.db.close();
    vi.unstubAllEnvs();
    rmSync(scratch, { recursive: true, force: true });
  });
  const { id, cwd, base } = await service.api.create(shallow, "Billing review");
  writeFileSync(join(cwd, path), "new owner\n");
  const { rev: target } = await service.api.inspect(id);
  await expect(
    service.api.lineOrigin(id, {
      base,
      target,
      path,
      oldPath: path,
      side: "old",
      line: 1,
      code: "rule added in the parent",
    }),
  ).resolves.toEqual({ kind: "shallow" });
  await expect(service.api.commitOriginPatch(id, base)).rejects.toThrow(
    errorWithMessage("Git の差分を読み込めません。"),
  );
});

test("マージコミットの最初の親との差分を上限まで返す", async ({
  onTestFinished,
}) => {
  const scratch = mkdtempSync(join(tmpdir(), "grove-git-origin-merge-"));
  vi.stubEnv("ADE_WORKTREES", join(scratch, "trees"));
  const repo = join(scratch, "repo");
  mkdirSync(repo);
  const git = (...args: string[]) => execFileSync("git", args, { cwd: repo });
  git("init", "-q", "-b", "main");
  git(...testGitIdentity, "commit", "--allow-empty", "-qm", "Initial");
  git("switch", "-qc", "side");
  writeFileSync(join(repo, "side.txt"), "side change\n" + "改".repeat(70_000));
  git("add", "side.txt");
  git(...testGitIdentity, "commit", "-qm", "Side changes");
  git("switch", "-q", "main");
  writeFileSync(join(repo, "main.txt"), "main change\n");
  git("add", "main.txt");
  git(...testGitIdentity, "commit", "-qm", "Main changes");
  const firstParent = git("rev-parse", "HEAD").toString().trim();
  git(...testGitIdentity, "merge", "--no-ff", "-qm", "Merge side", "side");
  const service = new Service(join(scratch, "sessions.sqlite"), () => {});
  onTestFinished(async () => {
    await service.shutdown();
    service.store.db.close();
    vi.unstubAllEnvs();
    rmSync(scratch, { recursive: true, force: true });
  });
  const { id, base } = await service.api.create(repo, "Billing review");
  const patch = await service.api.commitOriginPatch(id, base);
  expect(patch.parent).toBe(firstParent);
  expect(patch.truncated).toBe(true);
  expect(patch.text).toContain("\n+side change\n");
  expect(patch.text).not.toContain("main.txt");
  expect(patch.text).not.toContain("\uFFFD");
  expect(Buffer.byteLength(patch.text)).toBeLessThanOrEqual(128 * 1024);
});

test("差分の取得中に HEAD が変わったときは履歴の起点を記録しない", async ({
  onTestFinished,
}) => {
  const scratch = mkdtempSync(join(tmpdir(), "grove-git-origin-head-race-"));
  vi.stubEnv("ADE_WORKTREES", join(scratch, "trees"));
  const repo = join(scratch, "repo");
  mkdirSync(repo);
  const git = (cwd: string, ...args: string[]) =>
    execFileSync("git", args, { cwd });
  git(repo, "init", "-q");
  writeFileSync(join(repo, "billing.txt"), "old line\nretained line\n");
  git(repo, "add", ".");
  git(repo, ...testGitIdentity, "commit", "-qm", "Initial");
  const tree = git(repo, "rev-parse", "HEAD^{tree}").toString().trim();
  const next = git(
    repo,
    ...testGitIdentity,
    "commit-tree",
    tree,
    "-p",
    "HEAD",
    "-m",
    "Advance HEAD",
  )
    .toString()
    .trim();
  const service = new Service(join(scratch, "sessions.sqlite"), () => {});
  onTestFinished(async () => {
    await service.shutdown();
    service.store.db.close();
    vi.unstubAllEnvs();
    rmSync(scratch, { recursive: true, force: true });
  });
  const { id, cwd, base } = await service.api.create(repo, "Billing review");
  const filter = join(scratch, "move-head.cjs");
  writeFileSync(
    filter,
    [
      "#!/usr/bin/env node",
      'const { execFileSync } = require("node:child_process");',
      `execFileSync("git", ["update-ref", "HEAD", ${JSON.stringify(next)}]);`,
      "process.stdin.pipe(process.stdout);",
      "",
    ].join("\n"),
    { mode: 0o755 },
  );
  git(
    cwd,
    "config",
    "filter.move-head.clean",
    "'" + filter.replaceAll("'", "'\\''") + "'",
  );
  writeFileSync(join(cwd, ".gitattributes"), "billing.txt filter=move-head\n");
  writeFileSync(join(cwd, "billing.txt"), "new line\nretained line\n");
  const display = await service.api.inspect(id);
  expect(git(cwd, "rev-parse", "HEAD").toString().trim()).toBe(next);
  expect(display.originHead).toBeUndefined();
  await expect(
    service.api.lineOrigin(id, {
      base,
      target: display.rev,
      head: next,
      path: "billing.txt",
      oldPath: "billing.txt",
      side: "new",
      line: 2,
      code: "retained line",
    }),
  ).resolves.toEqual({ kind: "unavailable" });
  const refreshed = await service.api.inspect(id);
  expect(refreshed.originHead).toBe(next);
});
