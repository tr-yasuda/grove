import { execFileSync } from "node:child_process";
import {
  existsSync,
  linkSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { expect, it, vi, type TestContext } from "vitest";
import { Service } from "../src/service.ts";
import * as checkedFiles from "../src/modules/git/files.ts";
import { deferred } from "./deferred.ts";
import { testGitIdentity } from "./fixtures/gitIdentity.ts";

async function checkout({ onTestFinished }: TestContext) {
  const root = mkdtempSync(join(tmpdir(), "grove-worktree-search-"));
  const repo = join(root, "repo");
  mkdirSync(repo);
  vi.stubEnv("ADE_WORKTREES", join(root, "trees"));
  vi.stubEnv("GIT_CONFIG_GLOBAL", "/dev/null");
  const service = new Service(join(root, "sessions.db"), () => {});
  onTestFinished(async () => {
    await service.shutdown();
    service.store.db.close();
    vi.unstubAllEnvs();
    rmSync(root, { force: true, recursive: true });
  });
  const git = (...args: string[]) => execFileSync("git", args, { cwd: repo });
  git("init", "-q");
  writeFileSync(join(repo, "tracked.txt"), "元の版\n");
  writeFileSync(join(repo, ".gitignore"), "ignored.txt\n");
  git("add", ".");
  git(...testGitIdentity, "commit", "-qm", "base");
  const session = await service.api.create(repo, "確認");
  return { api: service.api, session, root };
}

it("現在のテキスト版で一致した行だけを返し、リンクや無視されたファイルの本文は返さない", async (context) => {
  const { api, session, root } = await checkout(context);
  const { id, cwd } = session;
  const query = "明細.[4]";
  const content = "\uFEFF🚀 明細.[4]\r\n\r三 明細.[4]\n";
  const path = "売上 [Q4] $notes.txt";
  writeFileSync(join(cwd, path), content);
  writeFileSync(join(cwd, "tracked.txt"), "追記 明細.[4]\n");
  writeFileSync(join(cwd, "ignored.txt"), query);
  writeFileSync(join(cwd, "image.png"), query);
  writeFileSync(join(cwd, "binary"), query + "\0");
  const external = join(root, "outside.txt");
  writeFileSync(external, query);
  symlinkSync(external, join(cwd, "symlink.txt"));
  linkSync(external, join(cwd, "hardlink.txt"));

  const result = await api.searchText(id, query);
  expect(
    result.matches.map(({ path, line, column }) => [path, line, column]),
  ).toEqual(
    expect.arrayContaining([
      [path, 1, 4],
      [path, 3, 3],
      ["tracked.txt", 1, 4],
    ]),
  );
  expect(result.matches).toHaveLength(3);
  expect(result.omitted).toBe(2);
  const [first] = result.matches.filter((match) => match.path === path);
  const { session: owner, line, column, version } = first;
  const location = { session: owner, path, line, column, version };
  expect(await api.readWorktreeLocation(location)).toEqual({ content });
  writeFileSync(join(cwd, path), content + "\n追加");
  expect(await api.readWorktreeLocation(location)).toBeUndefined();
});

it("検索上限の先にある対象まで続けて調べられ、一覧の更新後は古い続き位置を使わない", async (context) => {
  const { api, session } = await checkout(context);
  for (let index = 0; index < 4100; index++)
    writeFileSync(
      join(session.cwd, `file-${String(index).padStart(4, "0")}.txt`),
      "",
    );
  writeFileSync(join(session.cwd, "last.txt"), "最後に読む一致");
  const first = await api.searchText(session.id, "最後に読む一致");
  expect(first.matches).toEqual([]);
  expect(first.limit).toBe("scan");
  expect(first.next).toBeDefined();
  const subsequent = await api.searchText(
    session.id,
    "最後に読む一致",
    first.next,
  );
  expect(subsequent.matches).toMatchObject([{ path: "last.txt", line: 1 }]);
  expect(subsequent.next).toBeUndefined();

  writeFileSync(join(session.cwd, "01-new.txt"), "");
  const changed = await api.searchText(
    session.id,
    "最後に読む一致",
    first.next,
  );
  expect(changed.changed).toBe(true);
});

it("同一ファイル内で101件目から続け、その本文が変わった場合は再検索できる", async (context) => {
  const { api, session } = await checkout(context);
  const path = join(session.cwd, "long.txt");
  writeFileSync(path, "一致する\n".repeat(109));
  const first = await api.searchText(session.id, "一致");
  expect(first.matches).toHaveLength(100);
  expect(first.limit).toBe("matches");
  expect(first.next).toBeDefined();
  const subsequent = await api.searchText(session.id, "一致", first.next);
  expect(subsequent.matches.map(({ line }) => line)).toEqual([
    101, 102, 103, 104, 105, 106, 107, 108, 109,
  ]);
  expect(subsequent.next).toBeUndefined();
  writeFileSync(path, "挿入した行\n" + "一致する\n".repeat(109));
  const changed = await api.searchText(session.id, "一致", first.next);
  expect(changed.changed).toBe(true);
});

it("古い検索は保存の前に走査せず、遅れて届いた取消が後続の検索を止めない", async (context) => {
  const {
    api,
    session: { id },
  } = await checkout(context);
  const firstRequest = "e844907f-f082-451f-90b3-2f5249123c7c";
  const nextRequest = "a4cc286f-da18-43ff-9d7f-ca080345d1fd";
  const first = api.searchText(id, "元の版", undefined, firstRequest);
  const save = api.write(id, "tracked.txt", "元の版\n", "保存した版\n");
  const next = api.searchText(id, "保存した版", undefined, nextRequest);
  api.cancelTextSearch(id, firstRequest);
  await expect(first).rejects.toMatchObject({ name: "AbortError" });
  await save;
  expect((await next).matches).toMatchObject([
    { path: "tracked.txt", line: 1 },
  ]);

  const closed = api.searchText(id, "保存した版", undefined, nextRequest);
  api.cancelTextSearch(id, nextRequest);
  await expect(closed).rejects.toMatchObject({ name: "AbortError" });
  expect(await api.read(id, "tracked.txt")).toBe("保存した版\n");
});

it("走査中に検索を閉じると次のファイルを読まず、受付済みの保存を進める", async (context) => {
  const {
    api,
    session: { id, cwd },
  } = await checkout(context);
  const firstFile = join(cwd, "a.txt");
  const nextFile = join(cwd, "b.txt");
  writeFileSync(firstFile, "最初のファイル\n");
  writeFileSync(nextFile, "次のファイル\n");
  const enteredScan = deferred<void>();
  const finishRead = deferred<void>();
  const readCheckedBytes = checkedFiles.readCheckedBytes;
  const reads = vi
    .spyOn(checkedFiles, "readCheckedBytes")
    .mockImplementation(async (file) => {
      const bytes = await readCheckedBytes(file);
      if (file.file === firstFile) {
        enteredScan.resolve();
        await finishRead.promise;
      }
      return bytes;
    });
  context.onTestFinished(() => {
    finishRead.resolve();
    reads.mockRestore();
  });

  const requestId = "e844907f-f082-451f-90b3-2f5249123c7c";
  const search = api.searchText(id, "見つからない語", undefined, requestId);
  const outcome = search.catch((error: unknown) => error);
  await enteredScan.promise;
  const save = api.write(id, "tracked.txt", "元の版\n", "保存した版\n");
  api.cancelTextSearch(id, requestId);
  finishRead.resolve();
  await save;
  expect(await outcome).toMatchObject({ name: "AbortError" });
  expect(reads.mock.calls.some(([file]) => file.file === nextFile)).toBe(false);
  expect(await api.read(id, "tracked.txt")).toBe("保存した版\n");
});

it("所有確認の Git が SIGTERM を無視しても、子の終了を確認してから保存を進める", async (context) => {
  const {
    api,
    session: { id, cwd },
    root,
  } = await checkout(context);
  const git = execFileSync("/bin/sh", ["-c", "command -v git"], {
    encoding: "utf8",
  }).trim();
  const bin = join(root, "bin");
  const ownerProbeStarted = join(root, "owner-probe-started");
  // Terminate the fixture before Vitest's timeout when Git lacks a signal.
  const ownerProbeFallbackMs = 3000;
  mkdirSync(bin);
  writeFileSync(
    join(bin, "git"),
    `#!/bin/sh
if [ "$PWD" = "$GROVE_TEST_BLOCKED_TREE" ] &&
   [ "$2" = rev-parse ] && [ "$3" = --show-toplevel ]; then
  if [ -e "$GROVE_TEST_OWNER_PROBE" ]; then
    IFS= read -r owner_pid < "$GROVE_TEST_OWNER_PROBE"
    if kill -0 "$owner_pid" 2>/dev/null; then
      : > "$GROVE_TEST_OWNER_PROBE.overlap"
    fi
  else
    exec "$GROVE_TEST_NODE" -e '
      const { writeFileSync } = require("node:fs");
      const probe = process.env.GROVE_TEST_OWNER_PROBE;
      process.on("SIGTERM", () => {});
      writeFileSync(probe, String(process.pid));
      setTimeout(() => {
        writeFileSync(probe + ".expired", "");
        process.exit(42);
      }, ${ownerProbeFallbackMs});
    '
  fi
fi
exec "$GROVE_TEST_REAL_GIT" "$@"
`,
    { mode: 0o700 },
  );
  vi.stubEnv("GROVE_TEST_BLOCKED_TREE", cwd);
  vi.stubEnv("GROVE_TEST_OWNER_PROBE", ownerProbeStarted);
  vi.stubEnv("GROVE_TEST_NODE", process.execPath);
  vi.stubEnv("GROVE_TEST_REAL_GIT", git);
  vi.stubEnv("PATH", bin + delimiter + process.env.PATH);

  const requestId = "68c9028b-ca2e-492e-b2f2-cedd0ed93b96";
  const search = api.searchText(id, "元の版", undefined, requestId);
  const outcome = search.catch((error: unknown) => error);
  const pid = await vi.waitFor(() => {
    const childPid = Number(readFileSync(ownerProbeStarted, "utf8"));
    expect(childPid).toBeGreaterThan(0);
    return childPid;
  });
  const ownerProbeIsAlive = () => {
    try {
      process.kill(pid, 0);
      return true;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ESRCH") return false;
      throw error;
    }
  };

  const save = api.write(id, "tracked.txt", "元の版\n", "保存した版\n");
  api.cancelTextSearch(id, requestId);
  try {
    await save;
    expect(await outcome).toMatchObject({ name: "AbortError" });
    expect(ownerProbeIsAlive()).toBe(false);
    expect(existsSync(ownerProbeStarted + ".overlap")).toBe(false);
    expect(existsSync(ownerProbeStarted + ".expired")).toBe(false);
    expect(await api.read(id, "tracked.txt")).toBe("保存した版\n");
  } finally {
    await vi.waitFor(() => expect(ownerProbeIsAlive()).toBe(false), {
      timeout: ownerProbeFallbackMs + 1000,
    });
  }
});
