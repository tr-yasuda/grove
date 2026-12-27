import { errorWithMessage } from "./errorWithMessage.ts";
import { testGitIdentity } from "./fixtures/gitIdentity.ts";
import { expect, test } from "vitest";
import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

test("main の通常の変更は開発版、版を更新した変更は安定版にする", () => {
  const cwd = mkdtempSync(join(tmpdir(), "grove-release-"));
  const git = (...args: string[]) =>
    execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
  const run = (command: string) =>
    execFileSync(process.execPath, [resolve("scripts/release.ts"), command], {
      cwd,
      encoding: "utf8",
      stdio: "pipe",
    }).trim();
  const commit = (subject: string) => {
    git("add", ".");
    git(...testGitIdentity, "commit", "--allow-empty", "-qm", subject);
  };
  try {
    git("init", "-q", "-b", "main", "--object-format=sha256");
    writeFileSync(join(cwd, "package.json"), '{"version":"0.1.0"}');
    writeFileSync(join(cwd, ".release-please-manifest.json"), '{".":"0.1.0"}');
    commit("feat: 初版");
    git("tag", "v0.1.0");

    commit("fix: 履歴を復元する");
    expect(run("plan")).toBe("dev-" + git("rev-parse", "HEAD"));
    run("stamp");
    expect(
      JSON.parse(readFileSync(join(cwd, "package.json"), "utf8")).version,
    ).toBe("0.1.0-dev.g" + git("rev-parse", "HEAD"));
    git("restore", "package.json");
    writeFileSync(join(cwd, "package.json"), '{"version":"0.1.1"}');
    writeFileSync(
      join(cwd, "CHANGELOG.md"),
      "# Changelog\n\n## 0.1.1 (2026-12-26)\n\n## What's Changed\n",
    );
    commit("chore(main): 安定版を準備する 0.1.1");
    expect(() => run("plan")).toThrow(errorWithMessage(/manifest/));
    writeFileSync(join(cwd, ".release-please-manifest.json"), '{".":"0.1.1"}');
    git("add", ".");
    git(...testGitIdentity, "commit", "--amend", "--no-edit");
    expect(run("plan")).toBe("v0.1.1");
    run("stamp");
    expect(git("status", "--porcelain")).toBe("");
    writeFileSync(join(cwd, "package.json"), '{"version":"0.1.0"}');
    writeFileSync(join(cwd, ".release-please-manifest.json"), '{".":"0.1.0"}');
    writeFileSync(join(cwd, "CHANGELOG.md"), "## v0.1.0\n\n- 再利用\n");
    commit("chore: 以前の版に戻す");
    expect(() => run("plan")).toThrow(errorWithMessage(/以前の版/));
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
});
