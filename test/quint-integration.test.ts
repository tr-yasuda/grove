import { errorWithMessage } from "./errorWithMessage.ts";
import * as files from "../src/modules/git/files.ts";
import { withWorktreeLock } from "../src/modules/git/serialize.ts";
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
  val safe = x<3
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
    const old = await app.api.quintChecks(id, path, "safe");
    // Submit the check without awaiting the editor's save acknowledgement.
    const save = app.api.write(id, path, source, source.replace("x<3", "x<2"));
    const pending = app.api.quintChecks(id, path, "safe");
    const [, checks] = await Promise.all([save, pending]);
    expect(checks).not.toEqual(old);

    const { rev } = await app.api.inspect(id);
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
    writeFileSync(join(cwd, path), source);
    await run("typecheck");
    expect(app.api.detail(id).events.at(-1)?.text).toContain("変わりました");
    // Git normalizes CRLF in its snapshot while Quint reads the working copy.
    writeFileSync(join(cwd, ".gitattributes"), "*.qnt text eol=lf\n");
    writeFileSync(join(cwd, path), source.replaceAll("\n", "\r\n"));
    const [updated] = await app.api.quintChecks(id, path, "safe");
    const before = app.store.events(id).length;
    app.api.run(id, "", [], updated.key);
    await vi.waitFor(() => expect(app.tasks.has(id)).toBe(false), {
      timeout: 25000,
    });
    const events = app.store.events(id).slice(before);
    expect(
      events.some(
        (event) => event.kind === "command" || event.kind === "jobResult",
      ),
    ).toBe(false);
    expect(events.at(-1)?.text).toContain("実行前の版");
    await expect(
      app.api.quintChecks(id, "../Counter.qnt", "safe"),
    ).rejects.toThrow(errorWithMessage("相対パス"));
  },
);

it(
  "Quint の仕様照合中に届いた保存は起動後まで待ち、子プロセスの終了前に完了する",
  { timeout: 20000, skip: process.platform === "win32" },
  async ({ onTestFinished }) => {
    const root = mkdtempSync(join(tmpdir(), "grove-quint-lock-"));
    const repo = join(root, "repo");
    mkdirSync(repo);
    vi.stubEnv("ADE_WORKTREES", join(root, "trees"));
    const app = new Service(join(root, "db"), () => {});
    onTestFinished(async () => {
      await app.shutdown();
      app.store.db.close();
      vi.restoreAllMocks();
      vi.unstubAllEnvs();
      rmSync(root, { recursive: true, force: true });
    });
    const git = (...args: string[]) => execFileSync("git", args, { cwd: repo });
    git("init", "-q");
    const path = "Counter.qnt";
    const source = "module Counter {}";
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
    const bin = join(cwd, "node_modules", ".bin");
    mkdirSync(bin, { recursive: true });
    writeFileSync(
      join(bin, "quint"),
      `#!/usr/bin/env node
const fs=require('node:fs');
const timer=setInterval(()=>{if(fs.existsSync('saved')) process.exit(0)},10);
setTimeout(()=>process.exit(1),4000);
`,
      { mode: 0o755 },
    );
    const { rev } = await app.api.inspect(id);
    const [check] = await app.api.quintChecks(id, path, "safe");
    const read = files.read;
    let afterCommand = false;
    let saved: Promise<void> | undefined;
    vi.spyOn(files, "read").mockImplementationOnce(async (dir, name) => {
      const content = await read(dir, name);
      saved = withWorktreeLock(cwd, async () => {
        afterCommand = app.store
          .events(id)
          .some((event) => event.kind === "command");
        await files.saveUnderLock(cwd, path, source, source + "\n");
        writeFileSync(join(cwd, "saved"), "");
      });
      await Promise.resolve();
      return content;
    });
    app.api.run(id, "", [], check.key);
    await vi.waitFor(() => expect(app.tasks.has(id)).toBe(false), {
      timeout: 12000,
    });
    await saved;
    expect(afterCommand).toBe(true);
    const result = app.api
      .detail(id)
      .events.findLast((event) => event.jobResult)?.jobResult;
    expect(result).toMatchObject({ state: "completed", revision: rev });
  },
);
