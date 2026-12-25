import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  type FileHandle,
  mkdtemp,
  mkdir,
  open,
  readFile,
  readdir,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { test, vi } from "vitest";
import { Service } from "../src/service.ts";
import { Shells } from "../src/modules/terminal/shell.ts";

test(
  "エディター・端末・エージェントが同じ行を編集し、保存先の容量が不足しても、競合解消後の再保存で選んだファイルだけが変わる",
  { skip: process.platform !== "linux", timeout: 30000 },
  async ({ onTestFinished }) => {
    const root = await mkdtemp(join(tmpdir(), "grove-contention-"));
    const repo = join(root, "取引 先");
    vi.stubEnv(
      "PATH",
      join(import.meta.dirname, "fixtures") + delimiter + process.env.PATH,
    );
    vi.stubEnv("GROVE_FAKE", "1");
    vi.stubEnv("ADE_WORKTREES", join(root, "trees"));
    vi.stubEnv("SHELL", "/bin/sh");
    const service = new Service(join(root, "sessions.sqlite"), () => {});
    let output = "";
    const terminals = new Shells(service.store, (_, text) => {
      output += text;
    });
    onTestFinished(async () => {
      vi.restoreAllMocks();
      await terminals.close();
      await service.shutdown();
      service.store.db.close();
      vi.unstubAllEnvs();
      await rm(root, { recursive: true, force: true });
    });
    await mkdir(repo);
    const git = (...args: string[]) => execFileSync("git", args, { cwd: repo });
    git("init", "-q");
    const differentCase = "Hello.ts";
    const filename = "hello.ts";
    const alias = "連携 先.ts";
    const original = "export const untouched = true;\n";
    await writeFile(join(repo, differentCase), original);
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
    const { api } = service;
    const { id, cwd } = await api.create(repo, "編集の競合");
    const run = async (prompt: string) => {
      api.run(id, prompt);
      await vi.waitFor(() => assert(!service.tasks.has(id)), {
        timeout: 10000,
      });
      assert.equal(service.store.get(id).state, "completed");
    };
    await run("最初の挨拶を作成");
    const initial = await api.read(id, filename);
    const draft = initial.replace("Hi", "やあ");
    assert.notEqual(draft, initial);
    await terminals.attach(id, 100, 24);
    terminals.input(
      id,
      `echo 'export const greeting = "Welcome"' > hello.ts; printf '書込%s済み\\n' 完了\r`,
    );
    await vi.waitFor(() => assert(output.includes("書込完了済み")), {
      timeout: 5000,
    });
    const shellVersion = await api.read(id, filename);
    assert.match(shellVersion, /Welcome/);
    const intermediate = await api.inspect(id);
    await run("英語の挨拶を変更");
    const providerVersion = await api.read(id, filename);
    assert.match(providerVersion, /Hello, world!/);
    const latest = await api.inspect(id);
    assert.deepEqual(
      await api.diff(id, intermediate.rev, latest.rev, filename, filename),
      { before: shellVersion, after: providerVersion },
    );
    await assert.rejects(api.write(id, filename, initial, draft), /外部で変更/);
    await assert.rejects(
      api.write(id, filename, shellVersion, draft),
      /外部で変更/,
    );
    await symlink(filename, join(cwd, alias));
    await assert.rejects(
      api.write(id, alias, providerVersion, draft),
      /リンク/,
    );
    const merged = providerVersion + draft.replace("greeting", "greetingJa");
    // Route just the tail of one write to Linux's full device. Never fill the host disk.
    const full = await open("/dev/full", "w");
    const prototype: FileHandle = Object.getPrototypeOf(full);
    const failOnce = vi
      .spyOn(prototype, "writeFile")
      .mockImplementationOnce(async function (this: FileHandle) {
        await this.write("partial");
        await full.write("remainder");
      });
    try {
      await assert.rejects(api.write(id, filename, providerVersion, merged), {
        code: "ENOSPC",
      });
      assert.equal(failOnce.mock.calls.length, 1);
    } finally {
      failOnce.mockRestore();
      await full.close();
    }
    assert.equal(await api.read(id, filename), providerVersion);
    assert(!(await readdir(cwd)).some((name) => name.startsWith(".ade-")));
    await api.write(id, filename, providerVersion, merged);
    assert.equal(await api.read(id, filename), merged);
    assert.equal(await api.read(id, differentCase), original);
    assert.equal(await readFile(join(repo, differentCase), "utf8"), original);
    assert.equal(git("status", "--porcelain").toString(), "");
  },
);
