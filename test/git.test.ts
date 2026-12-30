import { logger } from "../src/platform/logger.ts";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  chmod,
  link,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rename,
  rm,
  stat,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test, type TestContext } from "vitest";
import { inspectCheckout } from "../src/modules/git/checkpoint.ts";
import {
  assertOwner,
  changes,
  content,
  createTree,
  info,
  read,
  root,
  snapshot,
  withSnapshot,
  write,
} from "../src/git.ts";

async function fixture(context: TestContext) {
  const dir = await mkdtemp(join(tmpdir(), "grove git-"));
  const cwd = join(dir, "repo");
  const env = process.env.ADE_WORKTREES;
  process.env.ADE_WORKTREES = join(dir, "trees");
  context.onTestFinished(async () => {
    if (env === undefined) delete process.env.ADE_WORKTREES;
    else process.env.ADE_WORKTREES = env;
    await rm(dir, { recursive: true, force: true });
  });
  await mkdir(cwd);
  const git = (...args: string[]) =>
    execFileSync("git", args, { cwd, encoding: "utf8" });
  git("init", "-q", "-b", "main");
  git("config", "user.name", "Test");
  git("config", "user.email", "test@example.org");
  git("config", "core.autocrlf", "false");
  git("config", "commit.gpgSign", "false");
  const put = (path: string, value: string) =>
    writeFile(join(cwd, path), value);
  await put(".gitignore", "secret*\n");
  await put("a", "before\n");
  await put("b", "delete me\n");
  await put("c", "rename me\n");
  git("add", "-A");
  git("commit", "-qm", "base");
  return { dir, cwd, git, put };
}

test("セッションIDが同じでも各worktreeを分離し、元の作業ディレクトリの未コミット変更に触れない", async (context) => {
  const { cwd, put } = await fixture(context);
  await put("a", "local");
  await mkdir(join(cwd, "sub"));
  assert.equal(await root(join(cwd, "sub")), cwd);
  const [one, two] = await Promise.all([
    createTree(cwd, "id"),
    createTree(cwd, "id"),
  ]);
  const first = await info(one);
  const second = await info(two);
  assert.notEqual(first.branch, second.branch);
  assert.equal(first.head, second.head);
  assert.deepEqual(first.trees.sort(), [cwd, one, two].sort());
  assert.ok(first.branches.includes("main"));
  assert.ok(first.branches.includes(second.branch));
  await write(one, "a", "before\n", "one");
  await write(two, "a", "before\n", "two");
  const [v1, v2] = await Promise.all([snapshot(one), snapshot(two)]);
  assert.equal(await content(one, v1, "a"), "one");
  assert.equal(await content(two, v2, "a"), "two");
  assert.equal(await read(cwd, "a"), "local");
  await assert.rejects(createTree(cwd, "../bad"));
});

test.skipIf(process.platform !== "linux")(
  "UTF-8 で表せない名前の追跡ファイルを削除してもチェックポイントを作れる",
  async (context) => {
    const { cwd, git } = await fixture(context);
    const path = Buffer.concat([Buffer.from(cwd + "/"), Buffer.from([0xff])]);
    const base = git("rev-parse", "HEAD^{tree}").trim();
    await writeFile(path, "old");
    git("add", "-A");
    execFileSync(
      "git",
      ["update-index", "--assume-unchanged", "-z", "--stdin"],
      {
        cwd,
        input: Buffer.from([0xff, 0]),
      },
    );
    await rm(path);
    assert.equal(await snapshot(cwd), base);
  },
);

test("assume-unchanged の編集と削除を記録しても利用者の index と指定を保つ", async (context) => {
  const { cwd, git, put } = await fixture(context);
  const file = "-明細\n表";
  await put(file, "staged");
  git("add", "--", file);
  git("update-index", "--assume-unchanged", "--", file, "a");
  const index = join(cwd, ".git/index");
  const saved = await readFile(index);
  await put(file, "updated");
  await rm(join(cwd, "a"));
  const tree = await snapshot(cwd);
  assert.equal(await content(cwd, tree, file), "updated");
  assert.equal(await content(cwd, tree, "a"), "");
  assert.deepEqual(await readFile(index), saved);
});

test.for([
  {
    action: "変更を再読み込み",
    async checkpoint(checkout: string, repo: string) {
      const inspection = await inspectCheckout(checkout, repo);
      assert.equal(inspection.stagedChangesDiffer, true);
      return inspection.rev;
    },
  },
  { action: "ターンの開始", checkpoint: snapshot },
])(
  "作業ツリーの保存後も共有インデックスを読める（$action）",
  async ({ checkpoint }, context) => {
    const { cwd: repo, git: configure } = await fixture(context);
    const checkout = await createTree(repo, "split-index");
    const git = (...args: string[]) =>
      execFileSync("git", args, { cwd: checkout, encoding: "utf8" });
    configure("config", "core.splitIndex", "true");
    configure("config", "splitIndex.maxPercentChange", "0");
    await writeFile(join(checkout, "a"), "staged\n");
    git("add", "a");
    configure("config", "splitIndex.sharedIndexExpire", "now");
    const index = git(
      "rev-parse",
      "--path-format=absolute",
      "--git-path",
      "index",
    ).trim();
    const shared = git(
      "rev-parse",
      "--path-format=absolute",
      "--shared-index-path",
    ).trim();
    const savedIndex = await readFile(index);
    const savedShared = await readFile(shared);
    const sharedFiles = async () =>
      (await readdir(dirname(index)))
        .filter((name) => name.startsWith("sharedindex."))
        .sort();
    const savedSharedFiles = await sharedFiles();
    await writeFile(join(checkout, "a"), "working tree\n");

    const tree = await checkpoint(checkout, repo);

    assert.equal(await content(checkout, tree, "a"), "working tree\n");
    assert.deepEqual(await readFile(index), savedIndex);
    assert.deepEqual(await readFile(shared), savedShared);
    assert.deepEqual(await sharedFiles(), savedSharedFiles);
    assert.equal(git("show", ":a"), "staged\n");
    assert.equal(configure("config", "--get", "core.splitIndex"), "true\n");
    assert.equal(
      configure("config", "--get", "splitIndex.sharedIndexExpire"),
      "now\n",
    );
  },
);

test("追加・変更・改名・削除のチェックポイントは同じ内容なら一致し、ステージング領域を変えない", async (context) => {
  const { cwd, git, put } = await fixture(context);
  const base = (await info(cwd)).head;
  await put("a", "staged");
  git("add", "a");
  await put("a", "unstaged");
  await put("secret.key", "sensitive");
  await put("secret.force", "intentionally tracked");
  git("add", "-f", "secret.force");
  await rm(join(cwd, "b"));
  const unusual = "old -> new\t🌲\n.txt";
  await rename(join(cwd, "c"), join(cwd, unusual));
  await put("-*", "literal");
  const index = join(cwd, ".git/index");
  const saved = await readFile(index);
  const [before, duplicate] = await Promise.all([snapshot(cwd), snapshot(cwd)]);
  assert.equal(before, duplicate);
  assert.deepEqual(await readFile(index), saved);
  assert.equal(git("show", ":a"), "staged");
  assert.equal(await content(cwd, before, "a"), "unstaged");
  assert.equal(await content(cwd, before, "b"), "");
  assert.equal(await content(cwd, before, "secret.key"), "");
  assert.equal(await content(cwd, before, "-*"), "literal");
  assert.equal(await content(cwd, before, unusual), "rename me\n");
  assert.deepEqual(await changes(cwd, base, before), [
    { status: "A", oldPath: "-*", path: "-*" },
    { status: "M", oldPath: "a", path: "a" },
    { status: "D", oldPath: "b", path: "b" },
    { status: "R", oldPath: "c", path: unusual },
    { status: "A", oldPath: "secret.force", path: "secret.force" },
  ]);
  const listing = await info(cwd);
  assert.ok(listing.files.includes(unusual));
  assert.ok(!listing.files.includes("b"));
  assert.ok(!listing.files.includes("secret.key"));
  await put("a", "revised");
  const after = await snapshot(cwd);
  assert.deepEqual(await changes(cwd, before, after), [
    { status: "M", path: "a", oldPath: "a" },
  ]);
  git("gc", "--prune=now");
  assert.equal(await content(cwd, before, "a"), "unstaged");
  assert.equal(await content(cwd, after, "a"), "revised");
  await assert.rejects(changes(cwd, "--stat", before));
  await assert.rejects(content(cwd, before, "../a"));
});

test("エディタはBOMと実行権限を保持し、古い内容での上書きと危険なパスへの保存を拒否する", async (context) => {
  const { cwd, dir, put } = await fixture(context);
  await put("a", "\uFEFFtest\r\n");
  await chmod(join(cwd, "a"), 0o755);
  await write(cwd, "a", "\uFEFFtest\r\n", "new value");
  assert.equal((await stat(join(cwd, "a"))).mode & 0o777, 0o755);
  await assert.rejects(write(cwd, "a", "stale", "overwritten"), /外部で変更/);
  assert.equal(await read(cwd, "a"), "new value");
  await symlink(dir, join(cwd, "escape"));
  await symlink("a", join(cwd, "alias"));
  await link(join(cwd, "b"), join(cwd, "hard"));
  await put("binary", "\0");
  const rev = await snapshot(cwd);
  await assert.rejects(content(cwd, rev, "binary"), /バイナリ/);
  for (const path of [
    "../repo/a",
    join(cwd, "a"),
    ".git/config",
    "alias",
    "escape/repo/a",
    "hard",
    "binary",
  ]) {
    await assert.rejects(read(cwd, path));
    await assert.rejects(write(cwd, path, "new value", "bad"));
  }
  assert.equal(await read(cwd, "a"), "new value");
});

test("同じ編集前の内容に基づく2件の保存では一方だけが成功する", async (context) => {
  const { cwd } = await fixture(context);
  const [one, two] = await Promise.allSettled([
    write(cwd, "a", "before\n", "one"),
    write(cwd, "a", "before\n", "two"),
  ]);
  assert.equal(one.status, "fulfilled");
  assert.equal(two.status, "rejected");
  assert.equal(await read(cwd, "a"), "one");
  await write(cwd, "a", "one", "three");
  assert.equal(await read(cwd, "a"), "three");
});

test("正規の作業ディレクトリとGitの登録情報が一致しないセッションを拒否する", async (context) => {
  const { dir, cwd } = await fixture(context);
  const other = join(dir, "other");
  const tree = await createTree(cwd, "session");
  await assertOwner(tree, cwd);
  await assert.rejects(assertOwner(cwd, cwd), /属していません/);
  await mkdir(other);
  execFileSync("git", ["init", "-q"], { cwd: other });
  await assert.rejects(assertOwner(other, cwd), /属していません/);
  const alias = join(dir, "alias");
  await symlink(tree, alias);
  await assert.rejects(assertOwner(alias, cwd), /ルートが移動/);
  const clone = join(dir, "clone");
  await mkdir(clone);
  await writeFile(join(clone, ".git"), await readFile(join(tree, ".git")));
  await assert.rejects(assertOwner(clone, cwd), /登録されていません/);
});

test.runIf(process.env.ADE_BENCH === "1")(
  "1万ファイルのリポジトリで一覧取得・スナップショット作成・差分取得の時間を測る",
  { timeout: 120_000 },
  async (context) => {
    const { cwd, git, put } = await fixture(context);
    for (let i = 0; i < 100; i++) {
      await mkdir(join(cwd, `src${i}`));
      await Promise.all(
        Array.from({ length: 100 }, (_, j) =>
          put(`src${i}/${j}.ts`, `export const value = ${j}\n`),
        ),
      );
    }
    git("add", "-A");
    git("commit", "-qm", "large");
    for (let i = 0; i < 4; i++) {
      await put("src0/0.ts", `// changed ${i}\n`);
      const start = performance.now();
      const meta = await info(cwd);
      const listed = performance.now();
      const target = await snapshot(cwd);
      const pinned = performance.now();
      const rows = await changes(cwd, meta.head, target);
      const end = performance.now();
      assert.equal(meta.files.length, 10004);
      assert.equal(rows.length, 1);
      logger.info(
        `info ${Math.round(listed - start)} ms, snapshot ${Math.round(pinned - listed)} ms, changes ${Math.round(end - pinned)} ms`,
      );
    }
  },
);

test("テキストファイルとクラスファイルの読み込みに同じサイズ上限を適用する", async (context) => {
  const { cwd, put } = await fixture(context);
  const { bytecode } = await import("../src/modules/java/java.ts");
  await put("empty", "");
  assert.equal(await read(cwd, "empty"), "");
  const max = 8 * 1024 * 1024;
  await put("Limit.class", "x".repeat(max));
  assert.equal((await read(cwd, "Limit.class")).length, max);
  await put("Limit.class", "x".repeat(max + 1));
  await assert.rejects(read(cwd, "Limit.class"), /8 MiB/);
  await assert.rejects(bytecode(cwd, "Limit.class"), /8 MiB/);
});

test("ブランチや差分を取得するたびに作業ディレクトリがセッションに属することを確認する", async (context) => {
  const { cwd, dir } = await fixture(context);
  const { Service } = await import("../src/service.ts");
  const service = new Service(":memory:", () => {});
  try {
    const s = await service.api.create(cwd, "Branch");
    const api = service.api;
    assert.equal((await api.branch(s.id, "main")).hash, s.base);
    assert.deepEqual(await api.changes(s.id, s.base, s.base), []);
    await rename(s.cwd, join(dir, "moved"));
    await mkdir(s.cwd);
    execFileSync("git", ["init", "-q"], { cwd: s.cwd });
    await assert.rejects(api.branch(s.id, "main"), /属していません/);
    await assert.rejects(api.changes(s.id, s.base, s.base), /属していません/);
    await assert.rejects(
      api.diff(s.id, s.base, s.base, "a", "a"),
      /属していません/,
    );
  } finally {
    service.store.db.close();
  }
});

test("以前のセッションと同じパスに作り直した作業ディレクトリには書き込まない", async (context) => {
  const { cwd, git } = await fixture(context);
  const { Service } = await import("../src/service.ts");
  const service = new Service(":memory:", () => {});
  context.onTestFinished(() => service.store.db.close());
  const session = await service.api.create(cwd, "Original");
  git("worktree", "remove", "--", session.cwd);
  git("worktree", "add", "--detach", "--", session.cwd, "HEAD");
  await assert.rejects(
    service.api.write(session.id, "a", "before\n", "wrong checkout"),
    /作業ツリー/,
  );
  assert.equal(await read(session.cwd, "a"), "before\n");
});
test("別のworktreeのGit登録情報を流用できない", async (context) => {
  const { cwd } = await fixture(context);
  const first = await createTree(cwd, "first");
  const second = await createTree(cwd, "second");
  await writeFile(join(first, ".git"), await readFile(join(second, ".git")));
  await assert.rejects(assertOwner(first, cwd), /作業ツリー/);
  await assertOwner(second, cwd);
});
test("旧形式のworktreeはブランチを切り替えても利用できる", async (context) => {
  const { cwd, git, dir } = await fixture(context);
  const legacy = join(dir, "abcd1234-legacy");
  git("worktree", "add", "--detach", "--", legacy, "HEAD");
  await assertOwner(legacy, cwd);
  await assertOwner(legacy, cwd, "abcd1234");
  await assert.rejects(assertOwner(legacy, cwd, "abcd1235"), /ID が一致/);
  await assert.rejects(assertOwner(legacy, cwd, "abcd"), /ID が一致/);
  const unrecognized = join(dir, "nothexid-legacy");
  git("worktree", "add", "--detach", "--", unrecognized, "HEAD");
  await assert.rejects(assertOwner(unrecognized, cwd, "nothexid"), /ID が一致/);
  const owned = await createTree(cwd, "abcd1234");
  git("-C", owned, "switch", "-qc", "changed");
  await assertOwner(owned, cwd);
  await assertOwner(owned, cwd, "abcd1234");
  await assert.rejects(assertOwner(owned, cwd, "abcd1235"), /ID が一致/);
  const admin = git("-C", owned, "rev-parse", "--absolute-git-dir").trim();
  await writeFile(join(admin, "grove-owner"), "abcd1234-legacy");
  await assert.rejects(assertOwner(owned, cwd, "abcd1234"), /所有情報/);
  assert.equal(git("-C", owned, "branch", "--show-current").trim(), "changed");
});

test("worktreeの管理情報を使って共有領域を別のリポジトリに切り替えることはできない", async (context) => {
  const { cwd, git, dir } = await fixture(context);
  const checkout = await createTree(cwd, "linked");
  const other = join(dir, "other");
  git("init", "-q", other);
  const admin = git("-C", checkout, "rev-parse", "--absolute-git-dir").trim();
  await writeFile(join(admin, "commondir"), `${join(other, ".git")}\n`);
  await assert.rejects(assertOwner(checkout, cwd), /作業ツリー/);
});

test("同じworktreeを指す別表記のパスでは保存とチェックポイントの処理順を共有する", async (context) => {
  const { cwd } = await fixture(context);
  const { withWorktreeLock } = await import("../src/modules/git/serialize.ts");
  let release!: () => void;
  const paused = new Promise<void>((resolve) => {
    release = resolve;
  });
  const first = withWorktreeLock(cwd, () => paused);
  let started = false;
  const second = withWorktreeLock(`${cwd}/.`, async () => {
    started = true;
  });
  try {
    await Promise.resolve();
    assert.equal(started, false);
  } finally {
    release();
    await Promise.all([first, second]);
  }
  assert.equal(started, true);
});

test("順番待ちの保存は処理を始める時点で作業ディレクトリの所有権を再確認する", async (context) => {
  const { cwd, git } = await fixture(context);
  const { withWorktreeLock } = await import("../src/modules/git/serialize.ts");
  const tree = await createTree(cwd, "queued");
  let pendingSave!: Promise<void>;
  await withWorktreeLock(tree, async () => {
    pendingSave = write(tree, "a", "before\n", "wrong checkout", cwd);
    git("worktree", "remove", "--", tree);
    git("worktree", "add", "--detach", "--", tree, "HEAD");
  });
  await assert.rejects(pendingSave, /所有情報/);
  assert.equal(await read(tree, "a"), "before\n");
});

test("順番待ちのスナップショット作成はworktreeの差し替えを検出し、専用の参照を作らずに拒否する", async (context) => {
  const { cwd, git } = await fixture(context);
  const { withWorktreeLock } = await import("../src/modules/git/serialize.ts");
  const tree = await createTree(cwd, "queued-snapshot");
  let pendingSnapshot!: Promise<string>;
  await withWorktreeLock(tree, async () => {
    pendingSnapshot = snapshot(tree, cwd);
    git("worktree", "remove", "--", tree);
    git("worktree", "add", "--detach", "--", tree, "HEAD");
    await writeFile(join(tree, "a"), "unrelated checkout\n");
  });
  await assert.rejects(pendingSnapshot, /所有情報/);
  assert.equal(git("for-each-ref", "refs/ade/checkpoints"), "");
});

test("入れ子のGitリンクやステージ済みの無視対象も含めてスナップショットと同じファイル一覧を返す", async (context) => {
  const { cwd } = await fixture(context);
  const checkout = await createTree(cwd, "inspection");
  await rm(join(checkout, "b"));
  await writeFile(join(checkout, "secret tracked"), "kept");
  await writeFile(join(checkout, "secret excluded"), "ignored");
  await writeFile(join(checkout, "new file"), "added");
  execFileSync("git", ["add", "-f", "secret tracked"], { cwd: checkout });
  execFileSync("git", ["clone", "-q", "--local", cwd, "nested"], {
    cwd: checkout,
  });
  const metadata = await inspectCheckout(checkout, cwd);
  const paths = execFileSync(
    "git",
    ["ls-tree", "-r", "--name-only", "-z", metadata.rev],
    { cwd: checkout, encoding: "utf8" },
  )
    .split("\0")
    .filter(Boolean);
  assert.deepEqual(metadata.files.toSorted(), paths.toSorted());
  assert.ok(paths.includes("secret tracked"));
  assert.ok(!paths.includes("secret excluded"));
  assert.ok(!paths.includes("b"));
  assert.ok(paths.includes("nested"));
});

test("別のworktreeでブランチを改名したりHEADを切り離したりすると、その作業ディレクトリの情報に反映される", async (context) => {
  const { cwd, git, dir } = await fixture(context);
  const initialHead = git("rev-parse", "HEAD").trim();
  const path = join(
    dir,
    process.platform === "win32" ? "worktree 🌲" : "worktree 🌲\nHEAD bogus\t",
  );
  git("worktree", "add", "-q", "-b", "review", "--", path, "HEAD");
  git("-C", path, "branch", "-m", "review/renamed");
  git("-C", path, "commit", "-q", "--allow-empty", "-m", "linked only");
  const linked = await info(path);
  assert.equal(linked.branch, "review/renamed");
  assert.notEqual(linked.head, initialHead);
  assert.equal(linked.head, git("-C", path, "rev-parse", "HEAD").trim());
  assert.ok(linked.trees.includes(path));
  assert.equal((await info(cwd)).branch, "main");
  await mkdir(join(path, "sub"));
  const subdir = await info(join(path, "sub"));
  assert.equal(subdir.head, linked.head);
  assert.equal(subdir.branch, linked.branch);
  git("-C", path, "switch", "-q", "--detach", initialHead);
  const detached = await info(path);
  assert.equal(detached.branch, "(detached)");
  assert.equal(detached.head, initialHead);
});

test("初回コミット前のHEADを全桁ゼロのセッション基準リビジョンとして扱わない", async (context) => {
  const { cwd, git } = await fixture(context);
  git("switch", "-q", "--orphan", "unborn");
  await assert.rejects(info(cwd));
});

test("開始版の確認中に届いた同じ作業先の保存は起動後まで待ち、他の作業先は妨げない", async (context) => {
  const { cwd, dir } = await fixture(context);
  const { prepareTurn } =
    await import("../src/modules/execution/prepareTurn.ts");
  const { withWorktreeLock } = await import("../src/modules/git/serialize.ts");
  const { saveUnderLock } = await import("../src/modules/git/files.ts");
  const before = await snapshot(cwd);
  const order: string[] = [];
  let pending: Promise<void> | undefined;
  await prepareTurn(
    before,
    (use) => withSnapshot(cwd, undefined, use),
    async () => {
      pending = withWorktreeLock(cwd, async () => {
        order.push("save");
        await saveUnderLock(cwd, "a", "before\n", "after\n");
      });
      await withWorktreeLock(dir, async () => {
        order.push("other");
      });
    },
    () => {},
    () => {
      order.push("start");
    },
  );
  await pending;
  assert.deepEqual(order, ["other", "start", "save"]);
  assert.equal(await read(cwd, "a"), "after\n");
});
