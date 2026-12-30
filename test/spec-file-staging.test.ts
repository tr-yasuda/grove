import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import fs, { type FileHandle } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { expect, test, vi, type TestContext } from "vitest";
import { z } from "zod";
import { evaluateQuint } from "../specs/quintCli.ts";
import { Service } from "../src/service.ts";
import { testGitIdentity } from "./fixtures/gitIdentity.ts";

const target = "変更 [1].txt";
const otherPath = "別ファイル.txt";
const partialPath = "部分ステージ.txt";
const priorPath = "ひとつ前の操作.txt";
const stale = /\[file-stage:stale\]/;
const busy = /\[file-stage:busy\]/;
const locked = /\[file-stage:locked\]/;

const version = z.enum([
  "absent",
  "original",
  "edited",
  "external",
  "originalExecutable",
  "editedExecutable",
]);
type Version = z.infer<typeof version>;
const status = z.enum(["none", "modified", "added", "deleted"]);
const operation = z.enum(["stage", "unstage"]);
const [changes, interleavings] = z
  .tuple([
    z
      .array(
        z.tuple([
          z.enum([
            "modified",
            "added",
            "deleted",
            "undeleteIndex",
            "removeIndexAddition",
            "mode",
            "modeUndo",
            "stagedOnly",
            "restartUndo",
            "reuseAfterUndo",
            "lostResponse",
            "lostUndoResponse",
            "failedUndoInstall",
          ]),
          operation,
          status,
          status,
          version,
          version,
          version,
          version,
          version,
          z.enum(["current", "none"]),
        ]),
      )
      .length(13),
    z
      .array(
        z.tuple([
          z.enum([
            "index",
            "disk",
            "mode",
            "head",
            "headDuringInstall",
            "lock",
            "archive",
            "otherSession",
            "oldConfirmation",
            "sameIndexAfterPreview",
            "otherPathUnchanged",
            "sameIndexBeforeUndo",
            "oldUndoConfirmation",
            "oldUndoAfterRestart",
            "missingUndoConfirmation",
            "restagedAfterApply",
            "archiveBeforeUndo",
            "modeBeforeUndo",
            "failedInstall",
            "externallyInstalled",
          ]),
          version,
          version,
          version,
          z.enum(["prior", "current", "none"]),
          z.enum(["unwritten", "written", "restored"]),
        ]),
      )
      .length(20),
  ])
  .parse(
    JSON.parse(
      evaluateQuint("specs/FileStaging.qnt::FileStaging", [
        "[mutationCases, refusalCases]",
      ]),
    ),
  );

const versions = {
  absent: null,
  original: { contents: "元の本文\n", executable: false },
  edited: { contents: "変更後の本文\n", executable: false },
  external: { contents: "外部でステージした本文\n", executable: false },
  originalExecutable: { contents: "元の本文\n", executable: true },
  editedExecutable: { contents: "変更後の本文\n", executable: true },
} satisfies Record<Version, { contents: string; executable: boolean } | null>;

function git(cwd: string, ...args: string[]) {
  return execFileSync("git", ["--literal-pathspecs", ...args], {
    cwd,
    encoding: "utf8",
  });
}

function writeVersion(cwd: string, path: string, name: Version) {
  const file = join(cwd, path);
  const value = versions[name];
  if (!value) {
    rmSync(file, { force: true });
    return;
  }
  writeFileSync(file, value.contents);
  chmodSync(file, value.executable ? 0o755 : 0o644);
}

function gitVersion(cwd: string, name: Version) {
  const value = versions[name];
  if (!value) return null;
  const oid = execFileSync("git", ["hash-object", "--no-filters", "--stdin"], {
    cwd,
    input: value.contents,
    encoding: "utf8",
  }).trim();
  return { oid, mode: value.executable ? "100755" : "100644" };
}

function expectIndex(cwd: string, path: string, name: Version) {
  const expected = gitVersion(cwd, name);
  expect(git(cwd, "ls-files", "--stage", "--", path)).toBe(
    expected ? `${expected.mode} ${expected.oid} 0\t${path}\n` : "",
  );
}

function expectDisk(cwd: string, path: string, name: Version) {
  const file = join(cwd, path);
  const actual = existsSync(file)
    ? {
        contents: readFileSync(file, "utf8"),
        executable: Boolean(statSync(file).mode & 0o100),
      }
    : null;
  expect(actual).toEqual(versions[name]);
}

function assertDiff(diff: string, from: Version, to: Version) {
  const before = versions[from]?.contents;
  const after = versions[to]?.contents;
  const expected =
    before === after
      ? []
      : [
          ...(before ? ["-" + before.trimEnd()] : []),
          ...(after ? ["+" + after.trimEnd()] : []),
        ];
  const changes = diff
    .split("\n")
    .filter(
      (line) =>
        /^[+-]/.test(line) &&
        !line.startsWith("--- ") &&
        !line.startsWith("+++ "),
    );
  assert.deepEqual(changes, expected);
}

function indexPath(cwd: string) {
  return git(
    cwd,
    "rev-parse",
    "--path-format=absolute",
    "--git-path",
    "index",
  ).trim();
}

async function checkout(
  { onTestFinished }: TestContext,
  head: Version,
  index: Version,
  disk: Version,
) {
  const root = mkdtempSync(join(tmpdir(), "grove-file-stage-spec-"));
  const repo = join(root, "repo");
  const db = join(root, "sessions.sqlite");
  mkdirSync(repo);
  vi.stubEnv("ADE_WORKTREES", join(root, "trees"));
  let app = new Service(db, () => {});
  async function close() {
    await app.shutdown();
    app.store.db.close();
  }
  onTestFinished(async () => {
    try {
      await close();
    } finally {
      vi.unstubAllEnvs();
      rmSync(root, { recursive: true, force: true });
    }
  });
  git(repo, "init", "-qb", "main", "--template=");
  git(repo, "config", "core.filemode", "true");
  git(repo, "config", "core.quotePath", "false");
  for (const path of [otherPath, partialPath, priorPath])
    writeVersion(repo, path, "original");
  writeVersion(repo, target, head);
  git(repo, "add", "--all");
  git(repo, ...testGitIdentity, "commit", "-qm", "開始版");
  const session = await app.api.create(repo, "対象セッション");
  const sibling = await app.api.create(repo, "別セッション");
  const { id, cwd } = session;
  if (index !== head) {
    writeVersion(cwd, target, index);
    git(cwd, "add", "-A", "--", target);
  }
  if (disk !== index) writeVersion(cwd, target, disk);

  for (const directory of [repo, sibling.cwd]) {
    writeVersion(directory, target, "external");
    git(directory, "add", "--", target);
    writeVersion(directory, target, "edited");
  }
  const protectedIndexes = [repo, sibling.cwd].map((directory) =>
    readFileSync(indexPath(directory)),
  );
  const originalHead = git(cwd, "rev-parse", "HEAD");

  return {
    get api() {
      return app.api;
    },
    id,
    cwd,
    sibling,
    db,
    async restart() {
      await close();
      app = new Service(db, () => {});
    },
    expectIsolated(headMoved = false) {
      for (const [position, directory] of [repo, sibling.cwd].entries()) {
        expect(readFileSync(indexPath(directory))).toEqual(
          protectedIndexes[position],
        );
        expectDisk(directory, target, "edited");
      }
      const headNow = git(cwd, "rev-parse", "HEAD");
      expect(headNow !== originalHead).toBe(headMoved);
    },
    async stageOther(path: string) {
      writeVersion(cwd, path, "edited");
      const { token } = await app.api.fileStagePreview(id, path, "stage");
      await app.api.fileStageApply(id, path, "stage", token);
      const saved = await app.api.fileStageLast(id);
      if (!saved) throw Error("前回の復元記録を取得できません。");
      return saved;
    },
    async stagePartial() {
      writeVersion(cwd, partialPath, "edited");
      const { rev } = await app.api.inspect(id);
      const { token, hunks } = await app.api.partialPreview(
        id,
        partialPath,
        rev,
      );
      expect(hunks).toHaveLength(1);
      await app.api.partialApply(id, partialPath, rev, token, 0, "stage");
      const saved = app.api.partialLast(id);
      if (!saved) throw Error("部分ステージの復元記録を取得できません。");
      return saved;
    },
    async currentUndo() {
      const saved = await app.api.fileStageLast(id);
      if (!saved) throw Error("ファイルステージの復元記録を取得できません。");
      return saved;
    },
  };
}

function killDuringIndexInstall(
  setup: Awaited<ReturnType<typeof checkout>>,
  when: "before" | "after",
  action: "stage" | "unstage" | "undo",
) {
  const child = spawnSync(
    process.execPath,
    [
      "--input-type=module",
      "--eval",
      `
      import fs from "node:fs";
      import fsPromises from "node:fs/promises";
      import { syncBuiltinESMExports } from "node:module";
      import { Service } from "./src/service.ts";
      const [db, id, path, action, when, index] = process.argv.slice(1);
      const stop = (from, to, phase) => {
        if (from === index + ".lock" && to === index && phase === when)
          process.kill(process.pid, "SIGKILL");
      };
      const renameSync = fs.renameSync;
      fs.renameSync = (from, to) => {
        stop(from, to, "before");
        renameSync(from, to);
        stop(from, to, "after");
      };
      const rename = fsPromises.rename;
      fsPromises.rename = async (from, to) => {
        stop(from, to, "before");
        await rename(from, to);
        stop(from, to, "after");
      };
      syncBuiltinESMExports();
      const service = new Service(db, () => {});
      if (action === "undo") {
        const { key } = await service.api.fileStageLast(id);
        const { token } = await service.api.fileStageUndoPreview(id, key);
        await service.api.fileStageUndo(id, key, token);
      } else {
        const { token } = await service.api.fileStagePreview(id, path, action);
        await service.api.fileStageApply(id, path, action, token);
      }
    `,
      setup.db,
      setup.id,
      target,
      action,
      when,
      indexPath(setup.cwd),
    ],
    {
      timeout: 6000,
      encoding: "utf8",
      env: { ...process.env, TMPDIR: dirname(setup.db) },
    },
  );
  expect(child.error).toBeUndefined();
  expect(child.signal, child.stderr).toBe("SIGKILL");

  // SIGKILL が残したロックを、テスト専用の作業ツリーで除去する。
  const lock = indexPath(setup.cwd) + ".lock";
  expect(existsSync(lock)).toBe(when === "before");
  if (when === "before") rmSync(lock);
}

test.for(changes)(
  "ファイルの確認から適用・復元までモデルと照合する (%s)",
  async (
    [
      label,
      action,
      staged,
      unstaged,
      head,
      before,
      disk,
      finalIndex,
      finalDisk,
      undo,
    ],
    context,
  ) => {
    const setup = await checkout(context, head, before, disk);
    const { id, cwd } = setup;
    if (label === "removeIndexAddition") utimesSync(join(cwd, target), 1, 1);

    const partial =
      label === "restartUndo" ? await setup.stagePartial() : undefined;
    const indexBefore = readFileSync(indexPath(cwd));
    const listed = await setup.api.fileStagePaths(id);
    const expectedRows = (expected: z.infer<typeof status>) =>
      expected === "none" ? [] : [{ path: target, status: expected }];
    expect(listed.staged.filter(({ path }) => path === target)).toEqual(
      expectedRows(staged),
    );
    expect(listed.unstaged.filter(({ path }) => path === target)).toEqual(
      expectedRows(unstaged),
    );

    const destination = action === "stage" ? disk : head;
    const preview = await setup.api.fileStagePreview(id, target, action);
    expect(preview).toMatchObject({
      path: target,
      action,
      before: gitVersion(cwd, before),
      after: gitVersion(cwd, destination),
    });
    assertDiff(preview.diff, before, destination);
    expect(readFileSync(indexPath(cwd))).toEqual(indexBefore);

    if (label === "stagedOnly") {
      await assert.rejects(
        setup.api.fileStageApply(id, target, "stage", preview.token),
        stale,
      );
      assert.deepEqual(readFileSync(indexPath(cwd)), indexBefore);
    }
    if (label === "lostResponse")
      killDuringIndexInstall(setup, "after", action);
    else await setup.api.fileStageApply(id, target, action, preview.token);
    expectIndex(cwd, target, destination);
    expectDisk(cwd, target, disk);

    if (label === "lostUndoResponse" || label === "failedUndoInstall") {
      const record = await setup.currentUndo();
      const { token: undoToken } = await setup.api.fileStageUndoPreview(
        id,
        record.key,
      );
      killDuringIndexInstall(
        setup,
        label === "lostUndoResponse" ? "after" : "before",
        "undo",
      );
      await setup.restart();
      if (label === "lostUndoResponse")
        await assert.rejects(
          setup.api.fileStageUndo(id, record.key, undoToken),
          stale,
        );
      else assert.deepEqual(await setup.api.fileStageLast(id), record);
    } else if (undo === "none") {
      if (label !== "reuseAfterUndo") {
        await setup.restart();
        await assert.rejects(
          setup.api.fileStageApply(id, target, action, preview.token),
          stale,
        );
      }
      const record = await setup.currentUndo();
      const reversed = await setup.api.fileStageUndoPreview(id, record.key);
      assert.deepEqual(reversed.before, gitVersion(cwd, destination));
      assert.deepEqual(reversed.after, gitVersion(cwd, before));
      assertDiff(reversed.diff, destination, before);
      await setup.api.fileStageUndo(id, record.key, reversed.token);
      await assert.rejects(
        setup.api.fileStageUndo(id, record.key, reversed.token),
        stale,
      );
      if (label === "reuseAfterUndo")
        await assert.rejects(
          setup.api.fileStageApply(id, target, action, preview.token),
          stale,
        );
    }
    expectIndex(cwd, target, finalIndex);
    expectDisk(cwd, target, finalDisk);
    const latest = await setup.api.fileStageLast(id);
    expect(latest && { path: latest.path, action: latest.action }).toEqual(
      undo === "none" ? undefined : { path: target, action },
    );
    if (label === "reuseAfterUndo") {
      const fresh = await setup.api.fileStagePreview(id, target, action);
      await setup.api.fileStageApply(id, target, action, fresh.token);
      expectIndex(cwd, target, destination);
      expectDisk(cwd, target, disk);
    }
    expectIndex(cwd, otherPath, "original");
    expectDisk(cwd, otherPath, "original");
    expect(setup.api.partialLast(id)).toEqual(partial);
    if (partial) {
      await setup.api.partialUndo(id, partial.key);
      expectIndex(cwd, partialPath, "original");
      expectDisk(cwd, partialPath, "edited");
    }
    setup.expectIsolated();
  },
);

function moveHead(cwd: string) {
  const head = git(cwd, "rev-parse", "HEAD").trim();
  const next = git(
    cwd,
    ...testGitIdentity,
    "commit-tree",
    head + "^{tree}",
    "-p",
    head,
    "-m",
    "外部で HEAD を更新",
  ).trim();
  return () => git(cwd, "update-ref", "HEAD", next, head);
}

async function afterLockSync(cwd: string, moved: () => void) {
  const directory = await fs.open(cwd, "r");
  const prototype: FileHandle = Object.getPrototypeOf(directory);
  await directory.close();
  const sync = prototype.sync;
  const lock = indexPath(cwd) + ".lock";
  return vi.spyOn(prototype, "sync").mockImplementation(async function (
    this: FileHandle,
  ) {
    const lockStat = statSync(lock, { throwIfNoEntry: false });
    const fileStat = await this.stat();
    await sync.call(this);
    if (lockStat?.dev === fileStat.dev && lockStat.ino === fileStat.ino)
      moved();
  });
}

test.for(interleavings)(
  "確認後の競合と未確定の操作をモデルと照合する (%s)",
  async (
    [label, finalIndex, finalDisk, otherIndex, recovery, writes],
    context,
  ) => {
    const setup = await checkout(context, "original", "original", "edited");
    const { id, cwd, sibling } = setup;
    const prior = await setup.stageOther(priorPath);
    const { token } = await setup.api.fileStagePreview(id, target, "stage");
    const apply = (session = id) =>
      setup.api.fileStageApply(session, target, "stage", token);
    const stageExternal = (path: string, value: Version) => {
      writeVersion(cwd, path, value);
      git(cwd, "add", "--", path);
    };
    const restageSame = (value: Version) => {
      const entry = gitVersion(cwd, value);
      if (!entry) throw Error("同じインデックス項目を再ステージできません。");
      git(
        cwd,
        "update-index",
        "--force-write-index",
        "--cacheinfo",
        entry.mode,
        entry.oid,
        target,
      );
    };
    const interrupted =
      label === "failedInstall" || label === "externallyInstalled";
    let confirmWrites = writes === "written";
    let boundary: Awaited<ReturnType<typeof afterLockSync>> | undefined;

    switch (label) {
      case "index":
        stageExternal(target, "external");
        writeVersion(cwd, target, "edited");
        break;
      case "disk":
        writeVersion(cwd, target, "external");
        break;
      case "mode":
        chmodSync(join(cwd, target), 0o755);
        break;
      case "head":
        moveHead(cwd)();
        break;
      case "headDuringInstall":
        boundary = await afterLockSync(cwd, moveHead(cwd));
        break;
      case "lock":
        writeFileSync(indexPath(cwd) + ".lock", "別の Git プロセス");
        break;
      case "archive":
        setup.api.archive(id, true);
        break;
      case "oldConfirmation":
        await setup.restart();
        break;
      case "sameIndexAfterPreview":
        restageSame("original");
        break;
      case "otherPathUnchanged": {
        stageExternal(otherPath, "external");
        const beforeRetry = readFileSync(indexPath(cwd));
        await assert.rejects(apply(), stale);
        assert.deepEqual(readFileSync(indexPath(cwd)), beforeRetry);
        const fresh = await setup.api.fileStagePreview(id, target, "stage");
        await setup.api.fileStageApply(id, target, "stage", fresh.token);
        confirmWrites = false;
        break;
      }
      case "missingUndoConfirmation": {
        await apply();
        const { key } = await setup.currentUndo();
        const before = readFileSync(indexPath(cwd));
        await assert.rejects(
          () => Reflect.apply(setup.api.fileStageUndo, setup.api, [id, key]),
          stale,
        );
        await assert.rejects(setup.api.fileStageUndo(id, key, token), stale);
        assert.deepEqual(readFileSync(indexPath(cwd)), before);
        confirmWrites = false;
        break;
      }
      case "sameIndexBeforeUndo":
      case "oldUndoConfirmation":
      case "oldUndoAfterRestart": {
        await apply();
        const saved = await setup.currentUndo();
        const old = await setup.api.fileStageUndoPreview(id, saved.key);
        assert.equal(old.indexChanged, false);
        if (label === "sameIndexBeforeUndo") restageSame("edited");
        else if (label === "oldUndoConfirmation")
          stageExternal(otherPath, "external");
        else await setup.restart();
        const beforeRetry = readFileSync(indexPath(cwd));
        await assert.rejects(
          setup.api.fileStageUndo(id, saved.key, old.token),
          stale,
        );
        assert.deepEqual(readFileSync(indexPath(cwd)), beforeRetry);
        const {
          path,
          indexChanged,
          before,
          after,
          diff,
          token: confirmed,
        } = await setup.api.fileStageUndoPreview(id, saved.key);
        assert.deepEqual(
          { path, indexChanged, before, after },
          {
            path: target,
            indexChanged: label !== "oldUndoAfterRestart",
            before: gitVersion(cwd, "edited"),
            after: gitVersion(cwd, "original"),
          },
        );
        assertDiff(diff, "edited", "original");
        await setup.api.fileStageUndo(id, saved.key, confirmed);
        break;
      }
      case "restagedAfterApply":
      case "archiveBeforeUndo":
      case "modeBeforeUndo": {
        await apply();
        const saved = await setup.currentUndo();
        const { token: undoToken } = await setup.api.fileStageUndoPreview(
          id,
          saved.key,
        );
        if (label === "archiveBeforeUndo") setup.api.archive(id, true);
        else if (label === "modeBeforeUndo")
          chmodSync(join(cwd, target), 0o755);
        else {
          stageExternal(target, "external");
          writeVersion(cwd, target, "edited");
        }
        const beforeUndo = readFileSync(indexPath(cwd));
        const refusal = label === "archiveBeforeUndo" ? busy : stale;
        await assert.rejects(
          setup.api.fileStageUndo(id, saved.key, undoToken),
          refusal,
        );
        await assert.rejects(
          setup.api.fileStageUndoPreview(id, saved.key),
          refusal,
        );
        assert.deepEqual(readFileSync(indexPath(cwd)), beforeUndo);
        confirmWrites = false;
        break;
      }
      case "failedInstall":
      case "externallyInstalled":
        killDuringIndexInstall(setup, "before", "stage");
        expectIndex(cwd, target, "original");
        if (label === "externallyInstalled") git(cwd, "add", "--", target);
        await setup.restart();
        break;
      case "otherSession":
        break;
    }

    if (label === "lock") {
      const lock = indexPath(cwd) + ".lock";
      try {
        await assert.rejects(apply(), locked);
        assert.equal(readFileSync(lock, "utf8"), "別の Git プロセス");
      } finally {
        rmSync(lock);
      }
    } else if (!interrupted && confirmWrites) await apply();
    else if (!interrupted && writes === "unwritten") {
      const indexAtAttempt = readFileSync(indexPath(cwd));
      try {
        await assert.rejects(
          apply(label === "otherSession" ? sibling.id : id),
          label === "archive" ? busy : stale,
        );
      } finally {
        boundary?.mockRestore();
      }
      assert.deepEqual(readFileSync(indexPath(cwd)), indexAtAttempt);
    }

    if (label === "archive" || label === "archiveBeforeUndo")
      setup.api.archive(id, false);
    const latest = await setup.api.fileStageLast(id);
    if (recovery === "prior") assert.deepEqual(latest, prior);
    expect(latest && { path: latest.path, action: latest.action }).toEqual(
      recovery === "none"
        ? undefined
        : recovery === "prior"
          ? { path: prior.path, action: prior.action }
          : { path: target, action: "stage" },
    );
    expectIndex(cwd, target, finalIndex);
    expectDisk(cwd, target, finalDisk);
    expectIndex(cwd, otherPath, otherIndex);
    expectDisk(cwd, otherPath, otherIndex);
    if (label === "externallyInstalled") {
      const fresh = await setup.api.fileStagePreview(id, target, "unstage");
      assert.equal(fresh.uncertainUndo?.path, target);
      assert.equal(fresh.uncertainUndo?.action, "stage");
      assert.deepEqual(fresh.previousUndo, prior);
      await setup.api.fileStageApply(id, target, "unstage", fresh.token);
      expectIndex(cwd, target, "original");
      expectDisk(cwd, target, "edited");
    }
    setup.expectIsolated(label === "head" || label === "headDuringInstall");
  },
);
