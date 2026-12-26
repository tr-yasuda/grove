import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { delimiter, join } from "node:path";
import { tmpdir } from "node:os";
import { it, expect, vi } from "vitest";
import { Service } from "../src/service.ts";

it(
  "保存した仕様を実際の Quint で検査し、反例・再現シード・失敗行を実行前の版に結び付ける",
  { timeout: 90000, skip: process.platform === "win32" },
  async ({ onTestFinished }) => {
    const root = mkdtempSync(join(tmpdir(), "grove-quint-"));
    const repo = join(root, "repo");
    mkdirSync(repo);
    vi.stubEnv(
      "PATH",
      join(import.meta.dirname, "../node_modules/.bin") +
        delimiter +
        process.env.PATH,
    );
    vi.stubEnv("ADE_WORKTREES", join(root, "trees"));
    const app = new Service(join(root, "app.sqlite"), () => {});
    onTestFinished(async () => {
      await app.shutdown();
      app.store.db.close();
      vi.unstubAllEnvs();
      rmSync(root, { recursive: true, force: true });
    });
    const git = (...args: string[]) => execFileSync("git", args, { cwd: repo });
    git("init", "-q");
    const path = "Counter.qnt";
    const source = `module Counter {
  var x:int
  action init = x' = 0
  action step = x' = x+1
  val safe = x<2
  run checkTest = init.then(step).then(step).expect(safe)
}`;
    writeFileSync(join(repo, path), source);
    git("add", path);
    git(
      "-c",
      "user.name=Test",
      "-c",
      "user.email=test@example.org",
      "commit",
      "-qm",
      "base",
    );
    const { id, cwd } = await app.api.create(repo, "test");
    const { rev } = await app.api.inspect(id);
    const checks = await app.api.quintChecks(id, path, "safe");
    const run = async (mode: "typecheck" | "run" | "test") => {
      const check = checks.find((row) => row.mode === mode);
      if (!check) throw Error("検査がありません");
      app.api.run(id, "", [], check.key);
      await vi.waitFor(() => expect(app.tasks.has(id)).toBe(false), {
        timeout: 25000,
      });
      return app.api.detail(id).events.findLast((event) => event.jobResult)
        ?.jobResult;
    };
    expect((await run("typecheck"))?.state).toBe("completed");
    const simulation = await run("run");
    expect(simulation?.state).toBe("failed");
    expect(simulation?.revision).toBe(rev);
    expect(simulation?.quint?.output).toContain("[State 2]");
    expect(simulation?.quint?.output).toContain("--seed=");
    expect(simulation?.quint?.output).toContain("[violation]");
    const tests = await run("test");
    expect(tests?.locations).toContainEqual({ path, line: 6 });
    expect(tests?.quint?.output).toContain("checkTest");
    writeFileSync(join(cwd, path), source + "\n");
    await run("typecheck");
    expect(app.api.detail(id).events.at(-1)?.text).toContain("変わりました");
    await expect(
      app.api.quintChecks(id, "../Counter.qnt", "safe"),
    ).rejects.toThrow("相対パス");
  },
);
