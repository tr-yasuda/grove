import { execFileSync } from "node:child_process";
import {
  existsSync,
  linkSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  truncateSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { assert, expect, it, vi, type TestContext } from "vitest";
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

it("端末の列は絵文字を分割する位置を拒否し、同じ行の前後を開ける", async (context) => {
  const {
    api,
    session: { id, cwd },
  } = await checkout(context);
  const path = "絵文字.ts";
  const content = "\ufefffirst\r\n😀x\n";
  writeFileSync(join(cwd, path), content);
  const target = { session: id, path, line: 2 };
  expect(
    await api.readWorktreeLocation({ ...target, column: 1 }, true),
  ).toEqual({ content });
  expect(
    await api.readWorktreeLocation({ ...target, column: 2 }, true),
  ).toBeUndefined();
  expect(await api.readWorktreeLocation({ ...target, column: 2 })).toEqual({
    content,
  });
  expect(
    await api.readWorktreeLocation({ ...target, column: 3 }, true),
  ).toEqual({ content });
});

it("検索上限の先にある対象まで続けて調べられ、一覧の更新後は古い続き位置を使わない", async (context) => {
  const { api, session } = await checkout(context);
  for (let index = 0; index < 4100; index++)
    writeFileSync(
      join(session.cwd, `file-${String(index).padStart(4, "0")}.png`),
      "",
    );
  writeFileSync(join(session.cwd, "last.txt"), "最後に読む一致");
  const first = await api.searchText(session.id, "最後に読む一致");
  expect(first.matches).toEqual([]);
  expect(first.limit).toBe("scan");
  const cursor = first.next;
  assert.isDefined(cursor);
  const subsequent = await api.searchText(session.id, "最後に読む一致", cursor);
  expect(subsequent.matches).toMatchObject([{ path: "last.txt", line: 1 }]);
  expect(subsequent.next).toBeUndefined();
  expect(
    await api.searchText(session.id, "最後に読む一致", {
      ...cursor,
      offset: cursor.offset + 1,
    }),
  ).toEqual({ changed: true, matches: [], omitted: 0 });

  writeFileSync(join(session.cwd, "01-new.txt"), "");
  const changed = await api.searchText(session.id, "最後に読む一致", cursor);
  expect(changed.changed).toBe(true);
});

it("検索が読み込み量の上限に達したら、未走査のファイルを次のページで読める", async (context) => {
  const { api, session } = await checkout(context);
  for (const name of ["00", "01", "02", "03"]) {
    const path = join(session.cwd, name + ".bin");
    writeFileSync(path, "");
    truncateSync(path, 8 * 1024 * 1024);
  }
  writeFileSync(join(session.cwd, "04.txt"), "最後の一致");
  unlinkSync(join(session.cwd, "tracked.txt"));
  const first = await api.searchText(session.id, "最後の一致");
  expect(first).toMatchObject({ matches: [], limit: "scan", omitted: 0 });
  assert.isDefined(first.next);
  const next = await api.searchText(session.id, "最後の一致", first.next);
  expect(next.matches).toMatchObject([{ path: "04.txt", line: 1, column: 1 }]);
  expect(next.omitted).toBe(0);
  expect(next.next).toBeUndefined();
});

it("同一ファイル内で101件目から続け、その本文が変わった場合は再検索できる", async (context) => {
  const { api, session } = await checkout(context);
  const path = join(session.cwd, "tracked.txt");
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
  writeFileSync(path, "\0");
  expect(await api.searchText(session.id, "一致", first.next)).toEqual({
    changed: true,
    matches: [],
    omitted: 0,
  });
  unlinkSync(path);
  expect(await api.searchText(session.id, "一致", first.next)).toEqual({
    changed: true,
    matches: [],
    omitted: 0,
  });
});

it("一致箇所の前後を省略する場合も、プレビューの境界で絵文字を分割しない", async (context) => {
  const { api, session } = await checkout(context);
  const left = "あ".repeat(71);
  const right = "い".repeat(71);
  writeFileSync(
    join(session.cwd, "excerpt.txt"),
    "前置き🚀" + left + "一致" + right + "🍀後置き",
  );
  const { matches } = await api.searchText(session.id, "一致");
  expect(matches).toMatchObject([
    {
      path: "excerpt.txt",
      line: 1,
      column: 77,
      before: "…🚀" + left,
      match: "一致",
      after: right + "🍀…",
    },
  ]);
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

it("作業ツリーの変更ファイルにあるコメントを種類・本文・パスで絞り込める", async (context) => {
  const { api, session } = await checkout(context);
  const git = (...args: string[]) =>
    execFileSync("git", args, { cwd: session.cwd });
  const write = (path: string, text: string) =>
    writeFileSync(join(session.cwd, path), text);
  const worktree = (marker: "all" | "TODO" | "FIXME", filter = "") =>
    api.searchTodos(session.id, { scope: "worktree", marker, filter });
  write("unchanged.ts", "// TODO: 初期の集計\n");
  git("add", "unchanged.ts");
  git(...testGitIdentity, "commit", "-qm", "source");
  const task = await api.create(session.cwd, "変更を調べる");
  const changed = (marker: "all" | "TODO" | "FIXME", filter = "") =>
    api.searchTodos(task.id, { scope: "changed", marker, filter });
  for (const cwd of [session.cwd, task.cwd]) {
    writeFileSync(join(cwd, "receipts.ts"), "/* fixme: 集計する */\n");
    writeFileSync(join(cwd, "summary.ts"), "// TODO: 要約する\n");
    writeFileSync(
      join(cwd, "component.tsx"),
      "const label = `// TODO: テンプレート`;\n" +
        "const pattern = /[//TODO]/;\n" +
        'const label2 = "// FIXME: 文字列";\n' +
        "const view = <div> // FIXME: JSX テキスト </div>;\n" +
        "const checked = <div>{/* TODO: JSX コメント */}</div>;\n" +
        "const TODO_LIMIT = 1; // TODOLIMIT\n",
    );
  }
  execFileSync("git", ["add", "receipts.ts"], { cwd: task.cwd });
  execFileSync("git", [...testGitIdentity, "commit", "-qm", "receipts"], {
    cwd: task.cwd,
  });
  expect(
    (await worktree("all", "集計")).matches.map(({ path }) => path).sort(),
  ).toEqual(["receipts.ts", "unchanged.ts"]);
  expect((await changed("FIXME", "RECEIPTS")).matches).toMatchObject([
    { path: "receipts.ts", line: 1, column: 4, match: "fixme" },
  ]);
  expect(
    (await changed("all")).matches.map(({ path, line }) => [path, line]),
  ).toEqual([
    ["receipts.ts", 1],
    ["component.tsx", 5],
    ["summary.ts", 1],
  ]);
});

it("TODO の続きは元の検索条件と同じファイル版のときにだけ表示し、上限外のファイル数を知らせる", async (context) => {
  const {
    api,
    session: { id, cwd },
    root,
  } = await checkout(context);
  const filters = { scope: "worktree", marker: "all", filter: "" } as const;
  writeFileSync(join(cwd, ".gitignore"), "*.ignored.ts\n");
  writeFileSync(join(cwd, "00.ignored.ts"), "// TODO: 無視設定の対象\n");
  writeFileSync(join(cwd, "01-large.ts"), "// TODO: " + "x".repeat(512 * 1024));
  writeFileSync(join(cwd, "02-binary.ts"), "// TODO: バイナリ\0");
  writeFileSync(
    join(cwd, "03-broken.ts"),
    "// TODO: 構文を解析できない\nconst x = '",
  );
  writeFileSync(join(root, "outside.ts"), "// TODO: 作業ツリーの外\n");
  symlinkSync(join(root, "outside.ts"), join(cwd, "04-link.ts"));
  const path = join(cwd, "05-comments.ts");
  const content = "// TODO: 点検する\n".repeat(101);
  writeFileSync(path, content);

  const first = await api.searchTodos(id, filters);
  expect(first.omitted).toBe(3);
  expect(first.matches).toHaveLength(100);
  expect(first.matches.every((match) => match.path === "05-comments.ts")).toBe(
    true,
  );
  expect(first.limit).toBe("matches");
  const cursor = first.next;
  expect(cursor?.file).toMatchObject({ line: 101 });
  expect((await api.searchTodos(id, filters, cursor)).matches).toMatchObject([
    { path: "05-comments.ts", line: 101, column: 4 },
  ]);
  expect(
    (await api.searchTodos(id, { ...filters, marker: "FIXME" }, cursor))
      .changed,
  ).toBe(true);
  expect((await api.searchText(id, "todo-comments", cursor)).changed).toBe(
    true,
  );

  writeFileSync(path, "\n" + content);
  expect((await api.searchTodos(id, filters, cursor)).changed).toBe(true);
});

it("TODO の検索を閉じると、同じ作業ツリーで待機している保存が進む", async (context) => {
  const {
    api,
    session: { id, cwd },
  } = await checkout(context);
  const path = "a.ts";
  writeFileSync(join(cwd, path), "// TODO: 旧版\n");
  const enteredScan = deferred<void>();
  const finishRead = deferred<void>();
  const readCheckedBytes = checkedFiles.readCheckedBytes;
  const reads = vi
    .spyOn(checkedFiles, "readCheckedBytes")
    .mockImplementation(async (file) => {
      if (file.file === join(cwd, path)) {
        enteredScan.resolve();
        await finishRead.promise;
      }
      return readCheckedBytes(file);
    });
  context.onTestFinished(() => {
    finishRead.resolve();
    reads.mockRestore();
  });

  const request = "2e2f9218-093d-4bf3-b1cd-4f790d319d7e";
  const filters = { scope: "worktree", marker: "all", filter: "" } as const;
  const closed = api
    .searchTodos(id, filters, undefined, request)
    .catch((error: unknown) => error);
  await enteredScan.promise;
  const save = api.write(id, path, "// TODO: 旧版\n", "// TODO: 保存した版\n");
  api.cancelTextSearch(id, request);
  const next = api.searchTodos(
    id,
    filters,
    undefined,
    "75294315-a68a-46c2-9c85-c1371a25f773",
  );
  finishRead.resolve();
  await save;
  expect(await closed).toMatchObject({ name: "AbortError" });
  expect((await next).matches).toMatchObject([
    { path, line: 1, after: ": 保存した版" },
  ]);
});

it.for(["単一インデックス", "split index"] as const)(
  "assume-unchanged のファイルを変更範囲から落とさず、実 index の内容と設定を保持する（%s）",
  async (format, context) => {
    const { api, root } = await checkout(context);
    const repo = join(root, "repo");
    const split = format === "split index";
    execFileSync("git", ["config", "core.splitIndex", String(split)], {
      cwd: repo,
    });
    const path = "source.ts";
    writeFileSync(join(repo, path), "// 初期の内容\n");
    execFileSync("git", ["add", path], { cwd: repo });
    execFileSync("git", [...testGitIdentity, "commit", "-qm", "source"], {
      cwd: repo,
    });
    const { id, cwd } = await api.create(repo, "編集を調べる");
    const git = (...args: string[]) => execFileSync("git", args, { cwd });
    if (split) git("config", "splitIndex.maxPercentChange", "0");
    git("update-index", "--assume-unchanged", "--", path);
    if (split) git("config", "splitIndex.sharedIndexExpire", "now");
    const indexPath = git(
      "rev-parse",
      "--path-format=absolute",
      "--git-path",
      "index",
    )
      .toString("utf8")
      .trim();
    const before = readFileSync(indexPath);
    const shared = git(
      "rev-parse",
      "--path-format=absolute",
      "--shared-index-path",
    )
      .toString("utf8")
      .trim();
    expect(Boolean(shared)).toBe(split);
    const sharedBefore = shared ? readFileSync(shared) : undefined;
    writeFileSync(join(cwd, path), "// FIXME: 確認が必要\n");

    const result = await api.searchTodos(id, {
      scope: "changed",
      marker: "all",
      filter: "",
    });
    expect(result.matches).toMatchObject([{ path, line: 1, match: "FIXME" }]);
    expect(readFileSync(indexPath)).toEqual(before);
    expect(shared ? readFileSync(shared) : undefined).toEqual(sharedBefore);
    expect(git("ls-files", "-v", "--", path).toString("utf8")).toBe(
      "h source.ts\n",
    );
  },
);

it("ブロックコメントの説明を、その直前の TODO や FIXME で検索する", async (context) => {
  const {
    api,
    session: { id, cwd },
  } = await checkout(context);
  writeFileSync(
    join(cwd, "tasks.ts"),
    "/** TODO: 請求\n * 領収書を確かめる\n * FIXME: 返金\n * 記録の担当者を調べる\n */",
  );
  const find = async (filter: string) => {
    const result = await api.searchTodos(id, {
      scope: "worktree",
      marker: "all",
      filter,
    });
    return result.matches.map(({ line, match }) => [line, match]);
  };
  expect(await find("領収書")).toEqual([[1, "TODO"]]);
  expect(await find("担当者")).toEqual([[3, "FIXME"]]);
});

it("skip-worktree の付いた実在ファイルを探し、欠けたファイルと実 index を変えない", async (context) => {
  const { api, root } = await checkout(context);
  const repo = join(root, "repo");
  writeFileSync(join(repo, "visible.ts"), "// 初期の内容\n");
  writeFileSync(join(repo, "missing.ts"), "// TODO: ディスクに無い内容\n");
  execFileSync("git", ["add", "."], { cwd: repo });
  execFileSync("git", [...testGitIdentity, "commit", "-qm", "source"], {
    cwd: repo,
  });
  const { id, cwd } = await api.create(repo, "作業ツリーの内容を調べる");
  const git = (...args: string[]) => execFileSync("git", args, { cwd });
  git("update-index", "--skip-worktree", "--", "visible.ts", "missing.ts");
  const indexPath = git(
    "rev-parse",
    "--path-format=absolute",
    "--git-path",
    "index",
  )
    .toString("utf8")
    .trim();
  const before = readFileSync(indexPath);
  writeFileSync(join(cwd, "visible.ts"), "// TODO: 実在する変更\n");
  unlinkSync(join(cwd, "missing.ts"));

  const result = await api.searchTodos(id, {
    scope: "changed",
    marker: "all",
    filter: "",
  });
  expect(result.matches).toMatchObject([
    { path: "visible.ts", line: 1, match: "TODO" },
  ]);
  expect(result.omitted).toBe(0);
  expect(existsSync(join(cwd, "missing.ts"))).toBe(false);
  expect(readFileSync(indexPath)).toEqual(before);
  expect(
    git("ls-files", "-v", "--", "missing.ts", "visible.ts").toString("utf8"),
  ).toBe("S missing.ts\nS visible.ts\n");
});
