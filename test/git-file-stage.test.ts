import { execFileSync } from "node:child_process";
import {
  appendFileSync,
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readlinkSync,
  rmSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test, vi, type TestContext } from "vitest";
import { Service } from "../src/service.ts";
import { errorWithMessage } from "./errorWithMessage.ts";
import { testGitIdentity } from "./fixtures/gitIdentity.ts";

async function fixture({ onTestFinished }: TestContext, objectFormat = "sha1") {
  const root = mkdtempSync(join(tmpdir(), "grove-file-stage-"));
  const repo = join(root, "repo");
  mkdirSync(repo);
  for (const name of Object.keys(process.env))
    if (/^GIT_/i.test(name)) vi.stubEnv(name, undefined);
  vi.stubEnv("ADE_WORKTREES", join(root, "trees"));
  const db = join(root, "app.sqlite");
  let app = new Service(db, () => {});
  onTestFinished(async () => {
    await app.shutdown();
    app.store.db.close();
    vi.unstubAllEnvs();
    rmSync(root, { recursive: true, force: true });
  });
  const git = (cwd: string, ...args: string[]) =>
    execFileSync("git", args, { cwd, encoding: "utf8" });
  git(repo, "init", "-q", "--object-format=" + objectFormat);
  const emptyRules = join(root, "empty-rules");
  writeFileSync(emptyRules, "");
  git(repo, "config", "core.excludesFile", emptyRules);
  git(repo, "config", "core.attributesFile", emptyRules);
  git(repo, "config", "core.autocrlf", "false");
  const path = "a b.txt";
  writeFileSync(join(repo, path), "HEAD\n");
  writeFileSync(join(repo, "other.txt"), "other HEAD\n");
  git(repo, "add", ".");
  git(repo, ...testGitIdentity, "commit", "-qm", "base");
  const { id, cwd } = await app.api.create(repo, "Review");
  return {
    app,
    cwd,
    git,
    id,
    path,
    repo,
    async restartAfterGc() {
      await app.shutdown();
      app.store.db.close();
      git(cwd, "gc", "--prune=now");
      app = new Service(db, () => {});
      return app;
    },
  };
}

async function confirmUndo(app: Service, id: string, key: string) {
  const { token } = await app.api.fileStageUndoPreview(id, key);
  await app.api.fileStageUndo(id, key, token);
}

test("作業ファイルがHEADと同じでもステージだけを解除し、再起動後に解除前の版を戻す", async (context) => {
  const setup = await fixture(context);
  const { app, cwd, git, id, path, repo } = setup;
  const file = join(cwd, path);
  const other = join(cwd, "other.txt");
  writeFileSync(file, "ステージにしかない版\n");
  writeFileSync(other, "別ファイルのステージ\n");
  git(cwd, "add", ".");
  const beforeOid = git(cwd, "rev-parse", ":" + path).trim();
  const headOid = git(cwd, "rev-parse", "HEAD:" + path).trim();
  writeFileSync(file, "HEAD\n");
  writeFileSync(other, "別ファイルの保存版\n");
  const changes = await app.api.fileStagePaths(id);
  expect(changes.staged).toContainEqual({ path, status: "modified" });
  expect(changes.unstaged).toContainEqual({ path, status: "modified" });
  const preview = await app.api.fileStagePreview(id, path, "unstage");
  expect(preview.before).toEqual({ oid: beforeOid, mode: "100644" });
  expect(preview.after).toEqual({ oid: headOid, mode: "100644" });
  expect(preview.diff).toContain("-ステージにしかない版\n+HEAD");
  await app.api.fileStageApply(id, path, "unstage", preview.token);
  expect(git(cwd, "show", ":" + path)).toBe("HEAD\n");
  expect(git(cwd, "show", ":other.txt")).toBe("別ファイルのステージ\n");
  expect(readFileSync(file, "utf8")).toBe("HEAD\n");
  expect(readFileSync(other, "utf8")).toBe("別ファイルの保存版\n");
  expect(git(repo, "diff", "--cached", "--name-only")).toBe("");
  const restarted = await setup.restartAfterGc();
  const latest = await restarted.api.fileStageLast(id);
  expect(latest).toMatchObject({ path, action: "unstage" });
  await confirmUndo(restarted, id, latest!.key);
  expect(git(cwd, "show", ":" + path)).toBe("ステージにしかない版\n");
  expect(git(cwd, "show", ":other.txt")).toBe("別ファイルのステージ\n");
  expect(readFileSync(file, "utf8")).toBe("HEAD\n");
  expect(await restarted.api.fileStageLast(id)).toBeUndefined();
});

test("未追跡と削除を1パスずつ反映し、別セッションと部分ステージの復元を保持する", async (context) => {
  const { app, cwd, git, id, path, repo } = await fixture(context);
  const sibling = await app.api.create(repo, "Sibling");
  const newPath = "sub/new,test\n.txt";
  mkdirSync(join(cwd, "sub"));
  writeFileSync(join(cwd, newPath), "new text\n");
  writeFileSync(join(sibling.cwd, path), "sibling\n");
  git(sibling.cwd, "add", ".");
  const file = join(cwd, path);
  writeFileSync(file, "partial staging\n");
  const { rev } = await app.api.inspect(id);
  const partial = await app.api.partialPreview(id, path, rev);
  await app.api.partialApply(id, path, rev, partial.token, 0, "stage");
  const partialRecord = app.api.partialLast(id);
  const removed = "other.txt";
  rmSync(join(cwd, removed));

  expect(await app.api.fileStagePaths(id)).toEqual({
    staged: [{ path, status: "modified" }],
    unstaged: expect.arrayContaining([
      { path: newPath, status: "added" },
      { path: removed, status: "deleted" },
    ]),
  });
  const add = await app.api.fileStagePreview(id, newPath, "stage");
  expect(add.before).toBeNull();
  expect(add.diff).toContain("--- /dev/null");
  await app.api.fileStageApply(id, newPath, "stage", add.token);
  expect(git(cwd, "show", ":" + newPath)).toBe("new text\n");
  const adding = await app.api.fileStageLast(id);

  const remove = await app.api.fileStagePreview(id, removed, "stage");
  expect(remove.after).toBeNull();
  expect(remove.previousUndo).toEqual(adding);
  expect(remove.diff).toContain("+++ /dev/null");
  await app.api.fileStageApply(id, removed, "stage", remove.token);
  expect(git(cwd, "ls-files", "--", removed)).toBe("");
  expect(git(cwd, "show", ":" + newPath)).toBe("new text\n");
  expect(app.api.partialLast(id)).toEqual(partialRecord);
  const deleting = await app.api.fileStageLast(id);
  await confirmUndo(app, id, deleting!.key);
  expect(git(cwd, "show", ":" + removed)).toBe("other HEAD\n");
  expect(readFileSync(join(cwd, newPath), "utf8")).toBe("new text\n");
  expect(git(sibling.cwd, "show", ":" + path)).toBe("sibling\n");
  await app.api.partialUndo(id, partialRecord!.key);
  expect(git(cwd, "show", ":" + path)).toBe("HEAD\n");
});

test("ステージ済みの新規ファイルはタイムスタンプが変わっても未ステージに出さず、解除して元に戻せる", async (context) => {
  const { app, cwd, git, id } = await fixture(context);
  const path = "new.txt";
  const file = join(cwd, path);
  writeFileSync(file, "staged addition\n");
  git(cwd, "add", path);
  const oldTime = new Date("2000-01-01T00:00:00.000Z");
  utimesSync(file, oldTime, oldTime);
  expect(await app.api.fileStagePaths(id)).toEqual({
    staged: [{ path, status: "added" }],
    unstaged: [],
  });
  const preview = await app.api.fileStagePreview(id, path, "unstage");
  expect(preview.after).toBeNull();
  await app.api.fileStageApply(id, path, "unstage", preview.token);
  expect(git(cwd, "ls-files", "--", path)).toBe("");
  const latest = await app.api.fileStageLast(id);
  await confirmUndo(app, id, latest!.key);
  expect(git(cwd, "show", ":" + path)).toBe("staged addition\n");
  expect(readFileSync(file, "utf8")).toBe("staged addition\n");
});

test("端末でステージが変わった操作、保持中のGitロック、アーカイブ済みの操作を拒む", async (context) => {
  const { app, cwd, git, id, path } = await fixture(context);
  const file = join(cwd, path);
  writeFileSync(file, "first disk\n");
  const original = await app.api.fileStagePreview(id, path, "stage");
  git(cwd, "add", path);
  writeFileSync(file, "second disk\n");
  await expect(
    app.api.fileStageApply(id, path, "stage", original.token),
  ).rejects.toThrow("差分を確認し直してください");
  const fresh = await app.api.fileStagePreview(id, path, "stage");
  const indexLock =
    git(
      cwd,
      "rev-parse",
      "--path-format=absolute",
      "--git-path",
      "index",
    ).trim() + ".lock";
  writeFileSync(indexLock, "external lock");
  await expect(
    app.api.fileStageApply(id, path, "stage", fresh.token),
  ).rejects.toThrow("他の操作が使用しています");
  expect(readFileSync(indexLock, "utf8")).toBe("external lock");
  rmSync(indexLock);
  app.api.archive(id, true);
  await expect(
    app.api.fileStageApply(id, path, "stage", fresh.token),
  ).rejects.toThrow("アーカイブ済み");
  expect(git(cwd, "show", ":" + path)).toBe("first disk\n");
  expect(readFileSync(file, "utf8")).toBe("second disk\n");
});

test("再起動、保存済みの版、HEADが変わった後にプレビューを再利用できない", async (context) => {
  const setup = await fixture(context);
  const { app, cwd, git, id, path } = setup;
  const file = join(cwd, path);
  writeFileSync(file, "disk\n");
  const original = await app.api.fileStagePreview(id, path, "stage");
  const restarted = await setup.restartAfterGc();
  const stale = "差分を確認し直してください";
  await expect(
    restarted.api.fileStageApply(id, path, "stage", original.token),
  ).rejects.toThrow(stale);
  const second = await restarted.api.fileStagePreview(id, path, "stage");
  writeFileSync(file, "disk changed\n");
  await expect(
    restarted.api.fileStageApply(id, path, "stage", second.token),
  ).rejects.toThrow(stale);
  const third = await restarted.api.fileStagePreview(id, path, "stage");
  git(cwd, ...testGitIdentity, "commit", "--allow-empty", "-qm", "new HEAD");
  await expect(
    restarted.api.fileStageApply(id, path, "stage", third.token),
  ).rejects.toThrow(stale);
  expect(git(cwd, "show", ":" + path)).toBe("HEAD\n");
  expect(readFileSync(file, "utf8")).toBe("disk changed\n");
});

test("外部処理を起動せずフィルターと改行変換を拒み、バイナリをステージしない", async (context) => {
  const { app, cwd, git, id, path } = await fixture(context);
  const file = join(cwd, path);
  writeFileSync(file, "disk\n");
  writeFileSync(join(cwd, ".gitattributes"), "*.txt filter=sideeffect\n");
  git(cwd, "config", "filter.sideeffect.clean", "touch filter-ran; cat");
  expect((await app.api.fileStagePaths(id)).unstaged).toContainEqual({
    path,
    status: "modified",
  });
  await expect(app.api.fileStagePreview(id, path, "stage")).rejects.toThrow(
    "フィルター",
  );
  expect(existsSync(join(cwd, "filter-ran"))).toBe(false);
  rmSync(join(cwd, ".gitattributes"));
  git(cwd, "config", "core.autocrlf", "input");
  writeFileSync(file, "disk\r\n");
  await expect(app.api.fileStagePreview(id, path, "stage")).rejects.toThrow(
    "改行変換",
  );
  writeFileSync(file, Buffer.from([0, 1, 2, 3]));
  await expect(app.api.fileStagePreview(id, path, "stage")).rejects.toThrow(
    "バイナリ",
  );
  expect(git(cwd, "show", ":" + path)).toBe("HEAD\n");
});

test.for(["text", "crlf=input", "eol=lf"])(
  "確認後に未追跡ファイルへ改行変換を設定すると、ステージを拒む（%s）",
  async (attribute, context) => {
    const { app, cwd, git, id } = await fixture(context);
    const path = "new.txt";
    const file = join(cwd, path);
    const attributes = join(cwd, ".gitattributes");
    const saved = "one\r\ntwo\r\n";
    writeFileSync(file, saved);
    const preview = await app.api.fileStagePreview(id, path, "stage");

    writeFileSync(attributes, path + " " + attribute + "\n");
    expect(git(cwd, "hash-object", "--path=" + path, "--", path)).not.toBe(
      git(cwd, "hash-object", "--no-filters", "--", path),
    );
    await expect(
      app.api.fileStageApply(id, path, "stage", preview.token),
    ).rejects.toThrow(errorWithMessage("改行変換"));
    expect(git(cwd, "diff", "--cached", "--name-only")).toBe("");
    expect(readFileSync(file, "utf8")).toBe(saved);

    rmSync(attributes);
    const refreshed = await app.api.fileStagePreview(id, path, "stage");
    await app.api.fileStageApply(id, path, "stage", refreshed.token);
    expect(git(cwd, "show", ":" + path)).toBe(saved);
  },
);

test("不正なUTF-8を保存した後は差分を確認し直してもステージできない", async (context) => {
  const { app, cwd, git, id, path } = await fixture(context);
  const file = join(cwd, path);
  writeFileSync(file, "already staged\n");
  git(cwd, "add", "--", path);
  writeFileSync(file, "valid when previewed\n");
  const preview = await app.api.fileStagePreview(id, path, "stage");

  const invalidUtf8 = Buffer.from([0x61, 0xff, 0x0a]);
  writeFileSync(file, invalidUtf8);
  await expect(app.api.fileStagePreview(id, path, "stage")).rejects.toThrow(
    errorWithMessage("[file-stage:encoding]"),
  );
  await expect(
    app.api.fileStageApply(id, path, "stage", preview.token),
  ).rejects.toThrow(errorWithMessage("[file-stage:encoding]"));
  expect(git(cwd, "show", ":" + path)).toBe("already staged\n");
  expect(readFileSync(file)).toEqual(invalidUtf8);
});

test("ディレクトリとの置換、リンク、intent-to-add、競合の特殊な項目を拒む", async (context) => {
  const { app, cwd, git, id, path } = await fixture(context);
  const file = join(cwd, path);
  rmSync(file);
  mkdirSync(file);
  writeFileSync(join(file, "child.txt"), "nested\n");
  await expect(app.api.fileStagePreview(id, path, "stage")).rejects.toThrow(
    "通常",
  );
  await expect(
    app.api.fileStagePreview(id, path + "/child.txt", "stage"),
  ).rejects.toThrow("通常");
  rmSync(file, { recursive: true });
  symlinkSync("other.txt", file);
  await expect(app.api.fileStagePreview(id, path, "stage")).rejects.toThrow(
    "リンク",
  );

  const added = "added.txt";
  writeFileSync(join(cwd, added), "new\n");
  git(cwd, "add", "-N", added);
  await expect(app.api.fileStagePreview(id, added, "stage")).rejects.toThrow(
    "通常",
  );

  const original = git(cwd, "rev-parse", "HEAD:" + path).trim();
  git(cwd, "update-index", "--force-remove", "--", path);
  execFileSync("git", ["update-index", "--index-info"], {
    cwd,
    input: `100644 ${original} 1\t${path}\n100644 ${original} 2\t${path}\n`,
  });
  await expect(app.api.fileStagePreview(id, path, "stage")).rejects.toThrow(
    "競合",
  );
  expect((await app.api.fileStagePaths(id)).staged).toContainEqual({
    path,
    status: "unmerged",
  });
});

test("確認後にディレクトリへ置き換えたら、以前のステージと復元の記録を保持する", async (context) => {
  const { app, cwd, git, id, path } = await fixture(context);
  const file = join(cwd, path);
  writeFileSync(file, "already staged\n");
  git(cwd, "add", "--", path);
  writeFileSync(join(cwd, "other.txt"), "other staged by Grove\n");
  const other = await app.api.fileStagePreview(id, "other.txt", "stage");
  await app.api.fileStageApply(id, "other.txt", "stage", other.token);
  const last = await app.api.fileStageLast(id);
  expect(last).toMatchObject({ path: "other.txt", action: "stage" });
  const undo = await app.api.fileStageUndoPreview(id, last!.key);
  writeFileSync(file, "previewed contents\n");
  const preview = await app.api.fileStagePreview(id, path, "stage");
  const indexEntries = git(cwd, "ls-files", "--stage");

  rmSync(file);
  mkdirSync(file);
  const child = path + "/child.txt";
  writeFileSync(join(cwd, child), "saved child\n");
  expect((await app.api.fileStagePaths(id)).unstaged).toEqual([
    { path, status: "type-changed" },
    { path: child, status: "added" },
  ]);
  await expect(
    app.api.fileStageApply(id, path, "stage", preview.token),
  ).rejects.toThrow(errorWithMessage("[file-stage:unsupported]"));
  expect(git(cwd, "ls-files", "--stage")).toBe(indexEntries);
  expect(readFileSync(join(cwd, child), "utf8")).toBe("saved child\n");
  expect(await app.api.fileStageLast(id)).toEqual(last);
  await app.api.fileStageUndo(id, last!.key, undo.token);
  expect(git(cwd, "show", ":other.txt")).toBe("other HEAD\n");
  expect(git(cwd, "show", ":" + path)).toBe("already staged\n");
  expect(readFileSync(join(cwd, child), "utf8")).toBe("saved child\n");
});

test("追跡中のシンボリックリンクは参照先が変わったものだけを未ステージに表示する", async (context) => {
  const { app, cwd, git, id, path } = await fixture(context);
  symlinkSync(path, join(cwd, "unchanged-link"));
  const changedLink = join(cwd, "changed-link");
  symlinkSync(path, changedLink);
  git(cwd, "add", "--", "unchanged-link", "changed-link");
  git(cwd, ...testGitIdentity, "commit", "-qm", "track both links");
  rmSync(changedLink);
  symlinkSync("other.txt", changedLink);

  expect(await app.api.fileStagePaths(id)).toEqual({
    staged: [],
    unstaged: [{ path: "changed-link", status: "modified" }],
  });
  await expect(
    app.api.fileStagePreview(id, "changed-link", "stage"),
  ).rejects.toThrow(errorWithMessage("[file-stage:unsupported]"));
  expect(git(cwd, "show", ":changed-link")).toBe(path);
  expect(readlinkSync(changedLink)).toBe("other.txt");
});

test("実行ビットの変更をSHA-256リポジトリで扱い、操作前の確認を復元後に再使用しない", async (context) => {
  const { app, cwd, git, id, path } = await fixture(context, "sha256");
  const file = join(cwd, path);
  chmodSync(file, 0o755);
  const preview = await app.api.fileStagePreview(id, path, "stage");
  expect(preview.before?.oid).toHaveLength(64);
  expect(preview.after).toEqual({ oid: preview.before?.oid, mode: "100755" });
  await app.api.fileStageApply(id, path, "stage", preview.token);
  expect(git(cwd, "ls-files", "--stage", "--", path)).toMatch(/^100755 /);
  const record = await app.api.fileStageLast(id);
  const outdatedUndo = await app.api.fileStageUndoPreview(id, record!.key);
  writeFileSync(join(cwd, "other.txt"), "terminal staged after apply\n");
  git(cwd, "add", "other.txt");
  await expect(
    app.api.fileStageUndo(id, record!.key, outdatedUndo.token),
  ).rejects.toThrow("[file-stage:stale]");
  const undo = await app.api.fileStageUndoPreview(id, record!.key);
  expect(undo).toMatchObject({
    indexChanged: true,
    before: { mode: "100755" },
    after: { mode: "100644" },
  });
  await app.api.fileStageUndo(id, record!.key, undo.token);
  expect(git(cwd, "ls-files", "--stage", "--", path)).toMatch(/^100644 /);
  expect(git(cwd, "show", ":other.txt")).toBe("terminal staged after apply\n");
  expect((await app.api.fileStagePaths(id)).unstaged).toContainEqual({
    path,
    status: "modified",
  });
  await expect(
    app.api.fileStageApply(id, path, "stage", preview.token),
  ).rejects.toThrow("差分を確認し直してください");
  const fresh = await app.api.fileStagePreview(id, path, "stage");
  await app.api.fileStageApply(id, path, "stage", fresh.token);
  expect(git(cwd, "ls-files", "--stage", "--", path)).toMatch(/^100755 /);
});

test("同じ内容を端末で再ステージすると、以前の操作と復元の確認を失効させる", async (context) => {
  const { app, cwd, git, id, path } = await fixture(context);
  writeFileSync(join(cwd, path), "disk\n");
  const older = await app.api.fileStagePreview(id, path, "stage");
  git(cwd, "add", "--", path);
  git(cwd, "reset", "HEAD", "--", path);
  await expect(
    app.api.fileStageApply(id, path, "stage", older.token),
  ).rejects.toThrow("[file-stage:stale]");
  expect(git(cwd, "show", ":" + path)).toBe("HEAD\n");
  const current = await app.api.fileStagePreview(id, path, "stage");
  await app.api.fileStageApply(id, path, "stage", current.token);
  const record = await app.api.fileStageLast(id);
  const staleUndo = await app.api.fileStageUndoPreview(id, record!.key);
  git(cwd, "reset", "HEAD", "--", path);
  git(cwd, "add", "--", path);
  await expect(
    app.api.fileStageUndo(id, record!.key, staleUndo.token),
  ).rejects.toThrow("[file-stage:stale]");
  expect(git(cwd, "show", ":" + path)).toBe("disk\n");

  const renewed = await app.api.fileStageUndoPreview(id, record!.key);
  expect(renewed.indexChanged).toBe(true);
  expect(renewed.diff).toContain("-disk\n+HEAD");
  await app.api.fileStageUndo(id, record!.key, renewed.token);
  expect(git(cwd, "show", ":" + path)).toBe("HEAD\n");
  expect(readFileSync(join(cwd, path), "utf8")).toBe("disk\n");
});

test("改行変換でステージと同じになる作業ファイルと、読めない別ファイルを区別する", async (context) => {
  const { app, cwd, git, id, path } = await fixture(context);
  git(cwd, "config", "core.autocrlf", "true");
  writeFileSync(join(cwd, path), "normalized\r\n");
  git(cwd, "add", "--", path);
  chmodSync(join(cwd, "other.txt"), 0);
  const changes = await app.api.fileStagePaths(id);
  expect(changes.staged).toContainEqual({ path, status: "modified" });
  expect(changes.unstaged.some((file) => file.path === path)).toBe(false);
  expect(changes.unstaged).toContainEqual({
    path: "other.txt",
    status: "modified",
    unsupportedLabel: "other.txt",
  });
  await expect(app.api.fileStagePreview(id, path, "unstage")).rejects.toThrow(
    "[file-stage:unsupported]",
  );
});

test("UTF-8にできない追跡パスが同居しても、一覧と別のパスの操作を利用できる", async (context) => {
  const { app, cwd, git, id, path } = await fixture(context);
  const word = Buffer.concat([
    Buffer.from(cwd + "/opaque-"),
    Buffer.from([0xff]),
  ]);
  writeFileSync(word, "first\n");
  git(cwd, "add", ".");
  git(cwd, ...testGitIdentity, "commit", "-qm", "opaque");
  writeFileSync(word, "second\n");
  writeFileSync(join(cwd, path), "eligible\n");
  expect((await app.api.fileStagePaths(id)).unstaged).toEqual(
    expect.arrayContaining([
      { path: "", status: "modified", unsupportedLabel: "opaque-\\xff" },
      { path, status: "modified" },
    ]),
  );
  const preview = await app.api.fileStagePreview(id, path, "stage");
  await app.api.fileStageApply(id, path, "stage", preview.token);
  expect(git(cwd, "show", ":" + path)).toBe("eligible\n");
  expect(readFileSync(word, "utf8")).toBe("second\n");
});

test("書き込み済みの記録を確定できず端末でindexが更新されたとき、旧版の参照を案内する", async (context) => {
  const setup = await fixture(context);
  const { app, cwd, git, id, path } = setup;
  const file = join(cwd, path);
  writeFileSync(file, "retained index version\n");
  git(cwd, "add", "--", path);
  const retained = git(cwd, "rev-parse", ":" + path).trim();
  writeFileSync(file, "saved disk version\n");
  const before = await app.api.fileStagePreview(id, path, "stage");
  app.store.db.exec(`
    CREATE TRIGGER stop_after_file_stage_install BEFORE UPDATE ON file_stage_recovery
    WHEN json_type(OLD.body, '$.pending') = 'object' AND json_type(NEW.body, '$.pending') IS NULL
    BEGIN SELECT RAISE(ABORT, 'integration test after install'); END;
  `);
  await expect(
    app.api.fileStageApply(id, path, "stage", before.token),
  ).rejects.toThrow("[file-stage:unknown-outcome]");
  expect(git(cwd, "show", ":" + path)).toBe("saved disk version\n");
  app.store.db.exec("DROP TRIGGER stop_after_file_stage_install");
  writeFileSync(join(cwd, "other.txt"), "terminal changed index\n");
  git(cwd, "add", "other.txt");
  const resumed = await setup.restartAfterGc();
  await expect(resumed.api.fileStageLast(id)).rejects.toThrow(
    "[file-stage:unknown-outcome]",
  );
  const after = await resumed.api.fileStagePreview(id, path, "unstage");
  expect(after.uncertainUndo).toMatchObject({
    path,
    action: "stage",
    before: { oid: retained, mode: "100644" },
  });
  expect(git(cwd, "show", "refs/ade/file-stage/" + retained)).toBe(
    "retained index version\n",
  );
  expect(git(cwd, "show", ":other.txt")).toBe("terminal changed index\n");
});

test.for(["text -crlf", "text=auto -crlf", "text=unset crlf=input"])(
  "text と従来の crlf 属性の組み合わせをGitに合わせて扱う（%s）",
  async (attributes, context) => {
    const { app, cwd, git, id, path } = await fixture(context);
    writeFileSync(join(cwd, ".gitattributes"), "*.txt " + attributes + "\n");
    writeFileSync(join(cwd, path), "normalized\r\n");
    const normalized = git(
      cwd,
      "hash-object",
      "--path=" + path,
      "--",
      path,
    ).trim();
    const raw = git(cwd, "hash-object", "--no-filters", "--", path).trim();
    expect(normalized).not.toBe(raw);
    await expect(app.api.fileStagePreview(id, path, "stage")).rejects.toThrow(
      "[file-stage:unsupported]",
    );
    git(cwd, "add", "--", path);
    expect(git(cwd, "show", ":" + path)).toBe("normalized\n");
    expect(
      (await app.api.fileStagePaths(id)).unstaged.some(
        (file) => file.path === path,
      ),
    ).toBe(false);
  },
);

test("有効期限が即時のsplit indexでも、別ファイルのステージを読める状態で保持する", async (context) => {
  const { app, cwd, git, id, path } = await fixture(context);
  git(cwd, "config", "core.splitIndex", "true");
  git(cwd, "config", "splitIndex.maxPercentChange", "0");
  git(cwd, "config", "splitIndex.sharedIndexExpire", "now");
  git(cwd, "update-index", "--split-index");
  writeFileSync(join(cwd, "other.txt"), "only in shared index\n");
  git(cwd, "add", "other.txt");
  writeFileSync(join(cwd, "other.txt"), "other HEAD\n");
  expect(git(cwd, "rev-parse", "--shared-index-path").trim()).toContain(
    "sharedindex.",
  );
  writeFileSync(join(cwd, path), "selected disk version\n");
  const preview = await app.api.fileStagePreview(id, path, "stage");
  await app.api.fileStageApply(id, path, "stage", preview.token);
  expect(git(cwd, "show", ":" + path)).toBe("selected disk version\n");
  expect(git(cwd, "show", ":other.txt")).toBe("only in shared index\n");
  const undo = await app.api.fileStageLast(id);
  await confirmUndo(app, id, undo!.key);
  expect(git(cwd, "show", ":" + path)).toBe("HEAD\n");
  expect(git(cwd, "show", ":other.txt")).toBe("only in shared index\n");
});

test("core.ignoreStat が有効でも対象を監視し、別パスの assume-unchanged を保持する", async (context) => {
  const { app, cwd, git, id, path } = await fixture(context);
  git(cwd, "config", "core.ignoreStat", "true");
  git(cwd, "update-index", "--no-assume-unchanged", "--", path);
  git(cwd, "update-index", "--assume-unchanged", "--", "other.txt");
  const file = join(cwd, path);
  writeFileSync(file, "saved version\n");
  const preview = await app.api.fileStagePreview(id, path, "stage");
  await app.api.fileStageApply(id, path, "stage", preview.token);
  expect(git(cwd, "ls-files", "-v", "--", path)).toBe("H " + path + "\n");
  const saved = await app.api.fileStageLast(id);
  await confirmUndo(app, id, saved!.key);
  expect(git(cwd, "show", ":" + path)).toBe("HEAD\n");
  expect(git(cwd, "ls-files", "-v", "--", "other.txt")).toBe("h other.txt\n");
  expect((await app.api.fileStagePaths(id)).unstaged).toContainEqual({
    path,
    status: "modified",
  });
});

test("値を省略した core.autocrlf を Git と同じように有効として扱う", async (context) => {
  const { app, cwd, git, id, path } = await fixture(context);
  const commonDirectory = git(
    cwd,
    "rev-parse",
    "--path-format=absolute",
    "--git-common-dir",
  ).trim();
  appendFileSync(join(commonDirectory, "config"), "\n[core]\n\tautocrlf\n");
  writeFileSync(join(cwd, path), "implicit setting\r\n");
  expect(
    git(cwd, "config", "--get", "--type=bool", "core.autocrlf").trim(),
  ).toBe("true");
  await expect(app.api.fileStagePreview(id, path, "stage")).rejects.toThrow(
    "[file-stage:unsupported]",
  );
  git(cwd, "add", "--", path);
  expect(git(cwd, "show", ":" + path)).toBe("implicit setting\n");
  expect(
    (await app.api.fileStagePaths(id)).unstaged.some(
      (file) => file.path === path,
    ),
  ).toBe(false);
});

test("追跡中の -text は旧 crlf と core.autocrlf の改行変換を無効にする", async (context) => {
  const { app, cwd, git, id, path } = await fixture(context);
  git(cwd, "config", "core.autocrlf", "true");
  writeFileSync(join(cwd, ".gitattributes"), "*.txt -text crlf=input\n");
  writeFileSync(join(cwd, path), "literal CRLF\r\n");
  const preview = await app.api.fileStagePreview(id, path, "stage");
  expect(preview.after?.oid).toBe(
    git(cwd, "hash-object", "--path=" + path, "--", path).trim(),
  );
  await app.api.fileStageApply(id, path, "stage", preview.token);
  expect(git(cwd, "show", ":" + path)).toBe("literal CRLF\r\n");
  expect(
    (await app.api.fileStagePaths(id)).unstaged.some(
      (file) => file.path === path,
    ),
  ).toBe(false);
});

test("自動改行変換の対象外になる単独CRがあるファイルは変更一覧に残る", async (context) => {
  const { app, cwd, git, id, path } = await fixture(context);
  const file = join(cwd, path);
  writeFileSync(file, "bare\rCR\n");
  git(cwd, "add", "--", path);
  git(cwd, ...testGitIdentity, "commit", "-qm", "bare CR");
  git(cwd, "config", "core.autocrlf", "true");
  writeFileSync(file, "bare\rCR\r\n");
  expect(git(cwd, "hash-object", "--path=" + path, "--", path)).toBe(
    git(cwd, "hash-object", "--no-filters", "--", path),
  );
  expect((await app.api.fileStagePaths(id)).unstaged).toContainEqual({
    path,
    status: "modified",
  });
});

test.skipIf(process.platform === "win32")(
  "Git が HEAD の属性を直接読めない場合はステージ済みの属性変更を見落とさない",
  async (context) => {
    const { app, cwd, id, path } = await fixture(context);
    const bin = join(cwd, "test-bin");
    mkdirSync(bin);
    const realGit = execFileSync("sh", ["-c", "command -v git"], {
      encoding: "utf8",
    }).trim();
    vi.stubEnv("GROVE_TEST_GIT", realGit);
    writeFileSync(
      join(bin, "git"),
      `#!/bin/sh
for arg do
  case "$arg" in
    --source=*) exit 129 ;;
  esac
done
exec "$GROVE_TEST_GIT" "$@"
`,
      { mode: 0o755 },
    );
    vi.stubEnv("PATH", bin + ":" + process.env.PATH);
    writeFileSync(join(cwd, path), "local change\n");
    const preview = await app.api.fileStagePreview(id, path, "stage");
    expect(preview.diff).toContain("+local change");
    writeFileSync(join(cwd, ".gitattributes"), "*.txt !filter\n");
    execFileSync(realGit, ["add", "--", ".gitattributes"], { cwd });
    await expect(app.api.fileStagePreview(id, path, "stage")).rejects.toThrow(
      "[file-stage:attributes]",
    );
    expect(
      execFileSync(realGit, ["show", ":" + path], { cwd, encoding: "utf8" }),
    ).toBe("HEAD\n");
  },
);
