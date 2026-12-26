import { it, expect, vi } from "vitest";
import { execFileSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
  renameSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Service } from "../src/service.ts";
it(
  "参照元を比較元と比較先で分け、削除済みモジュールと未保存の差異を区別する",
  { timeout: 15000 },
  async ({ onTestFinished }) => {
    const root = mkdtempSync(join(tmpdir(), "grove-impact-"));
    const repo = join(root, "repo");
    mkdirSync(repo);
    vi.stubEnv("ADE_WORKTREES", join(root, "trees"));
    const service = new Service(join(root, "state.db"), () => {});
    onTestFinished(async () => {
      await service.shutdown();
      service.store.db.close();
      vi.unstubAllEnvs();
      rmSync(root, { recursive: true, force: true });
    });
    const git = (...args: string[]) => execFileSync("git", args, { cwd: repo });
    git("init", "-q");
    writeFileSync(join(repo, "古い.ts"), "export const count=1;");
    writeFileSync(join(repo, "first.test.ts"), 'import "./古い.js";');
    writeFileSync(join(repo, "second.test.ts"), 'import "./新しい.js";');
    writeFileSync(join(repo, "binary.ts"), "\0");
    writeFileSync(join(repo, "large.ts"), "x".repeat(300000));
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
      "base",
    );
    const session = await service.api.create(repo, "test");
    renameSync(join(session.cwd, "古い.ts"), join(session.cwd, "新しい.ts"));
    const { rev } = await service.api.inspect(session.id);
    writeFileSync(join(session.cwd, "second.test.ts"), "// later");
    const result = await service.api.impact(session.id, session.base, rev);
    expect(result.previous.results.map((entry) => entry.path)).toEqual([
      "first.test.ts",
    ]);
    expect(result.current.results.map((entry) => entry.path)).toEqual([
      "second.test.ts",
    ]);
    expect(result.current.omitted).toBe(2);
    expect(result.previous.unresolved).toBe(1);
    expect(result.current.tests).toBe(1);
  },
);
