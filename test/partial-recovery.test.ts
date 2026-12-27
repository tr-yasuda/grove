import { errorWithMessage } from "./errorWithMessage.ts";
import { execFileSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import fs, { type FileHandle } from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test, vi, type TestContext } from "vitest";
import { Service } from "../src/service.ts";
import { testGitIdentity } from "./fixtures/gitIdentity.ts";

const path = "review.txt";
const priorPath = "prior-review.txt";
const original = "比較元の本文\n";
const edited = "作業中の本文\n";
const priorEdit = "別ファイルの編集\n";

async function checkout({ onTestFinished }: TestContext) {
  const root = mkdtempSync(join(tmpdir(), "grove-partial-recovery-"));
  const repo = join(root, "repo");
  mkdirSync(repo);
  vi.stubEnv("ADE_WORKTREES", join(root, "trees"));
  const app = new Service(join(root, "app.sqlite"), () => {});
  onTestFinished(async () => {
    await app.shutdown();
    app.store.db.close();
    vi.unstubAllEnvs();
    rmSync(root, { recursive: true, force: true });
  });
  const gitAt = (cwd: string, ...args: string[]) =>
    execFileSync("git", args, { cwd, encoding: "utf8" });
  gitAt(repo, "init", "-q");
  writeFileSync(join(repo, path), original);
  writeFileSync(join(repo, priorPath), original);
  gitAt(repo, "add", "--", path, priorPath);
  gitAt(repo, ...testGitIdentity, "commit", "-qm", "比較元");
  const { id, cwd } = await app.api.create(repo, "差分レビュー");
  const file = join(cwd, path);
  writeFileSync(file, edited);
  const git = (...args: string[]) => gitAt(cwd, ...args);

  async function select(selectedPath: string) {
    const { rev } = await app.api.inspect(id);
    const { hunks, token } = await app.api.partialPreview(
      id,
      selectedPath,
      rev,
    );
    expect(hunks).toHaveLength(1);
    return (action: "stage" | "discard") =>
      app.api.partialApply(id, selectedPath, rev, token, 0, action);
  }

  function lastOperation() {
    const operation = app.api.partialLast(id);
    if (!operation) throw Error("元に戻す操作を取得できません。");
    return operation;
  }

  return {
    api: app.api,
    id,
    cwd,
    file,
    git,
    select,
    lastOperation,
    readIndex: (selectedPath = path) => git("show", ":" + selectedPath),
    indexPath: () =>
      git("rev-parse", "--path-format=absolute", "--git-path", "index").trim(),
  };
}

test("選んだファイルを Git で削除した場合、古い復旧操作を拒否して削除を保つ", async (context) => {
  const { api, id, file, git, select, lastOperation } = await checkout(context);
  await (
    await select(path)
  )("stage");
  const staged = lastOperation();
  git("rm", "-f", "--", path);

  const { rev } = await api.inspect(id);
  expect(await api.partialPaths(id, rev)).toEqual([]);
  await expect(api.partialPreview(id, path, rev)).rejects.toThrow(
    errorWithMessage("作業ツリーにある通常ファイル"),
  );
  await expect(api.partialUndo(id, staged.key)).rejects.toThrow(
    errorWithMessage("追跡中の通常ファイル"),
  );
  expect(existsSync(file)).toBe(false);
  expect(git("diff", "--cached", "--name-status")).toBe(`D\t${path}\n`);
  expect(api.partialLast(id)).toEqual(staged);
});

test("アーカイブしたセッションを元に戻す操作は、アーカイブを解除するまで拒否する", async (context) => {
  const { api, id, file, select, lastOperation, readIndex } =
    await checkout(context);
  await (
    await select(path)
  )("stage");
  const staged = lastOperation();
  api.archive(id, true);

  await expect(api.partialUndo(id, staged.key)).rejects.toThrow(
    errorWithMessage("アーカイブ済み"),
  );
  expect(readIndex()).toBe(edited);
  expect(readFileSync(file, "utf8")).toBe(edited);
  expect(api.partialLast(id)).toEqual(staged);

  api.archive(id, false);
  await api.partialUndo(id, staged.key);
  expect(readIndex()).toBe(original);
  expect(readFileSync(file, "utf8")).toBe(edited);
  expect(api.partialLast(id)).toBeUndefined();
});

test("部分破棄後に HEAD が進んだ場合、同じ本文でも復元を拒否する", async (context) => {
  const { api, id, file, git, select, lastOperation, readIndex } =
    await checkout(context);
  await (
    await select(path)
  )("discard");
  const discarded = lastOperation();
  git(
    ...testGitIdentity,
    "commit",
    "--allow-empty",
    "-qm",
    "確認用の空コミット",
  );
  const head = git("rev-parse", "HEAD");

  await expect(api.partialUndo(id, discarded.key)).rejects.toThrow(
    errorWithMessage("変わりました"),
  );
  expect(git("rev-parse", "HEAD")).toBe(head);
  expect(readIndex()).toBe(original);
  expect(readFileSync(file, "utf8")).toBe(original);
  expect(api.partialLast(id)).toEqual(discarded);
});

test("部分破棄後に実行権をステージした場合、その実行権と本文を保つ", async (context) => {
  const { api, id, file, git, select, lastOperation, readIndex } =
    await checkout(context);
  await (
    await select(path)
  )("discard");
  const discarded = lastOperation();
  chmodSync(file, 0o755);
  git("update-index", "--chmod=+x", "--", path);

  await expect(api.partialUndo(id, discarded.key)).rejects.toThrow(
    errorWithMessage("変わりました"),
  );
  expect(git("ls-files", "--stage", "--", path)).toMatch(/^100755 /);
  expect(lstatSync(file).mode & 0o111).toBe(0o111);
  expect(readIndex()).toBe(original);
  expect(readFileSync(file, "utf8")).toBe(original);
  expect(api.partialLast(id)).toEqual(discarded);
});

test.for([
  { previous: false, scenario: "復旧記録がない場合" },
  { previous: true, scenario: "別ファイルの復旧記録がある場合" },
])(
  "$scenario、部分ステージの置き換えに失敗しても再試行できる",
  async ({ previous }, context) => {
    const { api, id, cwd, file, select, lastOperation, readIndex, indexPath } =
      await checkout(context);
    const priorFile = join(cwd, priorPath);
    writeFileSync(priorFile, priorEdit);
    if (previous) await (await select(priorPath))("stage");
    const prior = api.partialLast(id);
    const apply = await select(path);
    const index = indexPath();
    const rename = fs.rename;
    const fault = vi
      .spyOn(fs, "rename")
      .mockImplementation(async (from, to) => {
        if (to === index)
          throw Object.assign(Error("Git のインデックスを置き換えられない"), {
            code: "EIO",
          });
        await rename(from, to);
      });
    syncBuiltinESMExports();
    try {
      await expect(apply("stage")).rejects.toThrow(
        errorWithMessage("インデックスを置き換えられない"),
      );
    } finally {
      fault.mockRestore();
      syncBuiltinESMExports();
    }

    expect(api.partialLast(id)).toEqual(prior);
    expect(readFileSync(file, "utf8")).toBe(edited);
    expect(readIndex()).toBe(original);
    expect(readIndex(priorPath)).toBe(previous ? priorEdit : original);
    if (previous) await api.partialUndo(id, lastOperation().key);
    expect(readIndex(priorPath)).toBe(original);
    expect(readFileSync(priorFile, "utf8")).toBe(priorEdit);
    await (
      await select(path)
    )("stage");
    expect(readIndex()).toBe(edited);
    expect(lastOperation()).toMatchObject({ action: "stage", path });
  },
);

async function onFileSync(cwd: string, path: string, onSync: () => void) {
  const handle = await fs.open(cwd, "r");
  const prototype: FileHandle = Object.getPrototypeOf(handle);
  await handle.close();
  const sync = prototype.sync;
  return vi.spyOn(prototype, "sync").mockImplementation(async function (
    this: FileHandle,
  ) {
    const target = lstatSync(path, { throwIfNoEntry: false });
    const current = await this.stat();
    if (target?.dev === current.dev && target.ino === current.ino) onSync();
    await sync.call(this);
  });
}

test.for(["stage", "undo"] as const)(
  "%s の確定中に外部の Git が HEAD を更新した場合、直前のステージと復旧記録を保つ",
  async (action, context) => {
    const {
      api,
      id,
      cwd,
      file,
      git,
      select,
      lastOperation,
      readIndex,
      indexPath,
    } = await checkout(context);
    const stage = await select(path);
    let operation: () => Promise<unknown> = () => stage("stage");
    if (action === "undo") {
      await stage("stage");
      const { key } = lastOperation();
      operation = () => api.partialUndo(id, key);
    }
    const prior = api.partialLast(id);
    const head = git("rev-parse", "HEAD").trim();
    const nextHead = git(
      ...testGitIdentity,
      "commit-tree",
      head + "^{tree}",
      "-p",
      head,
      "-m",
      "別の端末から HEAD を更新",
    ).trim();
    const boundary = await onFileSync(cwd, indexPath() + ".lock", () => {
      git("update-ref", "HEAD", nextHead, head);
    });
    try {
      await expect(operation()).rejects.toThrow(
        errorWithMessage("変わりました"),
      );
    } finally {
      boundary.mockRestore();
    }

    expect(git("rev-parse", "HEAD").trim()).toBe(nextHead);
    expect(readIndex()).toBe(action === "undo" ? edited : original);
    expect(readFileSync(file, "utf8")).toBe(edited);
    expect(api.partialLast(id)).toEqual(prior);
  },
);

test.skipIf(process.platform !== "linux")(
  "部分破棄でファイルを置き換えた後に同期できなければ、元に戻す操作を残す",
  async (context) => {
    const { api, id, cwd, file, select, lastOperation, readIndex } =
      await checkout(context);
    const apply = await select(path);
    const fault = await onFileSync(cwd, cwd, () => {
      throw Object.assign(Error("同期できない"), { code: "EIO" });
    });
    try {
      await expect(apply("discard")).rejects.toThrow(
        errorWithMessage(/書き込み済み.*EIO/),
      );
    } finally {
      fault.mockRestore();
    }

    expect(readFileSync(file, "utf8")).toBe(original);
    expect(readIndex()).toBe(original);
    const discarded = lastOperation();
    expect(discarded).toMatchObject({ action: "discard", path });
    await api.partialUndo(id, discarded.key);
    expect(readFileSync(file, "utf8")).toBe(edited);
    expect(readIndex()).toBe(original);
    expect(api.partialLast(id)).toBeUndefined();
  },
);
