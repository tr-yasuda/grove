import { expect, test } from "vitest";
import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

test("main の通常の変更は開発版、版を更新した変更は安定版の下書きにする", () => {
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
    git(
      "-c",
      "user.name=Test",
      "-c",
      "user.email=test@example.org",
      "commit",
      "--allow-empty",
      "-qm",
      subject,
    );
  };
  try {
    git("init", "-q", "-b", "main", "--object-format=sha256");
    writeFileSync(join(cwd, "package.json"), '{"version":"0.1.0"}');
    commit("feat: 初版");
    git("tag", "v0.1.0");
    expect(() => run("prepare")).toThrow(/変更がありません/);
    commit("fix: 履歴を復元する");
    expect(run("plan")).toBe("dev-" + git("rev-parse", "HEAD"));
    run("stamp");
    expect(
      JSON.parse(readFileSync(join(cwd, "package.json"), "utf8")).version,
    ).toBe("0.1.0-dev.g" + git("rev-parse", "HEAD"));
    git("restore", "package.json");
    run("prepare");
    expect(
      JSON.parse(readFileSync(join(cwd, "package.json"), "utf8")).version,
    ).toBe("0.1.1");
    expect(readFileSync(join(cwd, "CHANGELOG.md"), "utf8")).toContain(
      "fix: 履歴を復元する",
    );
    commit("chore: 版を更新する");
    expect(run("plan")).toBe("v0.1.1");
    git("tag", "v0.1.1");
    expect(run("plan")).toBe("v0.1.1");
    commit("feat: 端末を追加する");
    run("prepare");
    expect(
      JSON.parse(readFileSync(join(cwd, "package.json"), "utf8")).version,
    ).toBe("0.2.0");
    commit("chore: 次版");
    git("tag", "v0.2.0");
    commit("feat(ipc)!: 旧 API を廃止する");
    run("prepare");
    expect(
      JSON.parse(readFileSync(join(cwd, "package.json"), "utf8")).version,
    ).toBe("1.0.0");
    expect(() => run("prepare")).toThrow(/未コミット/);
    commit("chore: 破壊的な変更をリリースする");
    expect(run("plan")).toBe("v1.0.0");
    writeFileSync(join(cwd, "package.json"), '{"version":"0.1.0"}');
    writeFileSync(join(cwd, "CHANGELOG.md"), "## v0.1.0\n\n- 再利用\n");
    commit("chore: 以前の版に戻す");
    expect(() => run("plan")).toThrow(/以前の版/);
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
});
