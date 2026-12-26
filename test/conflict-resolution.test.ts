import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  type FileHandle,
  chmod,
  open,
  readFile,
  rename,
  rm,
  writeFile,
} from "node:fs/promises";
import { join } from "node:path";
import { test, vi, type TestContext } from "vitest";
import {
  createConflictFixture,
  other,
  path,
  resolved,
  stageOnly,
} from "./fixtures/conflictResolution.ts";

async function mergeFixture(
  context: TestContext,
  options?: Parameters<typeof createConflictFixture>[0],
) {
  const fixture = await createConflictFixture(options);
  context.onTestFinished(fixture.close);
  return fixture;
}

test("Git が実際に付けた短い競合マーカーがある間は解消を受け付けない", async (context) => {
  const { service, session, conflicts } = await mergeFixture(context, {
    markerSize: 5,
  });
  const before = conflicts();
  const preview = await service.api.conflictFile(session.id, path);
  assert.match(preview.working.text ?? "", /^<<<<< HEAD/m);
  assert.equal(preview.token, undefined);
  assert.equal(conflicts(), before);
});

test("確認後の作業ファイルとHEADの変更、別セッションでの確定、Gitのロックを拒否し、現在の対象を確認すれば他のステージを保って解消できる", async (context) => {
  const {
    service,
    session,
    another,
    sessionGit,
    git,
    conflicts,
    index,
    file,
    checkOriginal,
  } = await mergeFixture(context);
  const originalConflicts = conflicts();
  const otherStages = sessionGit("ls-files", "--unmerged", "-z", "--", other);
  const anotherStages = git(another.cwd, "ls-files", "--unmerged", "-z");
  const preview = async () => {
    const result = await service.api.conflictFile(session.id, path);
    assert.ok(result.token);
    return result.token;
  };
  const stage = (token: string) =>
    service.api.stageConflict(session.id, path, token);

  assert.deepEqual((await service.api.conflictPaths(session.id)).paths, [
    path,
    other,
  ]);
  await writeFile(file, resolved);
  await writeFile(join(another.cwd, path), resolved);
  const old = await preview();
  await assert.rejects(
    service.api.stageConflict(another.id, path, old),
    /変わりました/,
  );
  assert.equal(git(another.cwd, "ls-files", "--unmerged", "-z"), anotherStages);
  await writeFile(file, "確認後の作業\n");
  await assert.rejects(stage(old), /変わりました/);
  assert.equal(await readFile(file, "utf8"), "確認後の作業\n");
  assert.equal(conflicts(), originalConflicts);

  await writeFile(file + ".new", resolved);
  const originalText = await preview();
  await rename(file + ".new", file);
  await assert.rejects(stage(originalText), /変わりました/);
  assert.equal(conflicts(), originalConflicts);

  const head = sessionGit("rev-parse", "HEAD").trim();
  const incoming = sessionGit("rev-parse", "MERGE_HEAD").trim();
  const beforeHeadChange = await preview();
  sessionGit("update-ref", "HEAD", incoming, head);
  await assert.rejects(stage(beforeHeadChange), /変わりました/);
  sessionGit("update-ref", "HEAD", head, incoming);

  const stagesBeforeChange = sessionGit(
    "ls-files",
    "--unmerged",
    "-z",
    "--",
    path,
  );
  const baseBlob = sessionGit("rev-parse", `:1:${path}`).trim();
  const oldIncoming = sessionGit("rev-parse", `:3:${path}`).trim();
  const beforeStageChange = await preview();
  function replaceStages(input: string) {
    execFileSync("git", ["update-index", "-z", "--index-info"], {
      cwd: session.cwd,
      input: `0 ${"0".repeat(head.length)}\t${path}\0` + input,
    });
  }
  replaceStages(
    stagesBeforeChange.replace(oldIncoming + " 3", baseBlob + " 3"),
  );
  await assert.rejects(stage(beforeStageChange), /変わりました/);
  replaceStages(stagesBeforeChange);

  service.api.archive(session.id, true);
  await assert.rejects(stage(await preview()), /アーカイブ済み/);
  service.api.archive(session.id, false);

  const accepted = await preview();
  await writeFile(index + ".lock", "another Git process");
  await assert.rejects(stage(accepted), /EEXIST/);
  assert.equal(await readFile(index + ".lock", "utf8"), "another Git process");
  await rm(index + ".lock");

  await writeFile(join(session.cwd, stageOnly), "追加のステージ\n");
  sessionGit("add", "--", stageOnly);
  const staged = sessionGit("ls-files", "--stage", "-z", "--", stageOnly);
  await stage(accepted);
  assert.equal(sessionGit("show", `:${path}`), resolved);
  assert.equal(await readFile(file, "utf8"), resolved);
  assert.equal(conflicts(), otherStages);
  assert.equal(
    sessionGit("ls-files", "--stage", "-z", "--", stageOnly),
    staged,
  );
  assert.equal(sessionGit("rev-parse", "HEAD").trim(), head);
  assert.equal(sessionGit("rev-parse", "MERGE_HEAD").trim(), incoming);
  await assert.rejects(stage(accepted), /変わりました/);
  await checkOriginal();
});

test("削除側の版が欠けた競合で作業ファイルの削除を確認して、そのパスだけを解消する", async (context) => {
  const { service, session, sessionGit, file, checkOriginal } =
    await mergeFixture(context, { deleteIncoming: true });
  await rm(file);
  const preview = await service.api.conflictFile(session.id, path);
  assert.deepEqual(
    preview.stages.map(({ number }) => number),
    [1, 2],
  );
  assert.equal(preview.working.kind, "missing");
  assert.ok(preview.token);
  const otherStages = sessionGit("ls-files", "--unmerged", "-z", "--", other);
  await service.api.stageConflict(session.id, path, preview.token);
  assert.equal(sessionGit("ls-files", "--unmerged", "-z"), otherStages);
  assert.equal(sessionGit("ls-files", "--stage", "-z", "--", path), "");
  await checkOriginal();
});

test("変換フィルターのある競合は本文の比較を保ち、Groveから解消しない", async (context) => {
  const { service, session, sessionGit, file, conflicts } =
    await mergeFixture(context);
  const before = conflicts();
  await writeFile(file, resolved);
  await writeFile(
    join(session.cwd, ".gitattributes"),
    "*.txt filter=transform\n",
  );
  sessionGit("config", "filter.transform.clean", "cat");
  const preview = await service.api.conflictFile(session.id, path);
  assert.equal(preview.working.text, resolved);
  assert.deepEqual(
    preview.stages.map(({ text }) => text),
    ["元の内容\n", "現在の側\n", "取り込み側\n"],
  );
  assert.equal(preview.token, undefined);
  assert.equal(conflicts(), before);
});

test("インデックスを書き込んでいる途中の外部保存を検出し、同じ確認の再実行を拒否する", async (context) => {
  const { service, session, file, index, conflicts } =
    await mergeFixture(context);
  const unresolved = conflicts();
  await writeFile(file, resolved);
  const preview = await service.api.conflictFile(session.id, path);
  assert.ok(preview.token);
  const token = preview.token;
  const handle = await open(file, "r");
  const prototype: FileHandle = Object.getPrototypeOf(handle);
  await handle.close();
  const sync = prototype.sync;
  const externalText = "同期中に保存した内容\n";
  const interception = vi
    .spyOn(prototype, "sync")
    .mockImplementationOnce(async function (this: FileHandle) {
      await sync.call(this);
      await writeFile(file, externalText);
    });
  try {
    await assert.rejects(
      service.api.stageConflict(session.id, path, token),
      /変わりました/,
    );
  } finally {
    interception.mockRestore();
  }
  assert.equal(conflicts(), unresolved);
  assert.equal(await readFile(file, "utf8"), externalText);
  await assert.rejects(readFile(index + ".lock"), { code: "ENOENT" });
  await assert.rejects(
    service.api.stageConflict(session.id, path, token),
    /変わりました/,
  );
});

test("マージ後に属性を変えても、Git が残した短いラベル付きマーカーのある本文をステージしない", async (context) => {
  const { service, session, conflicts } = await mergeFixture(context, {
    markerSize: 3,
  });
  const before = conflicts();
  await writeFile(
    join(session.cwd, ".gitattributes"),
    "*.txt conflict-marker-size=7\n",
  );
  const preview = await service.api.conflictFile(session.id, path);
  assert.match(preview.working.text ?? "", /^<<< HEAD/m);
  assert.equal(preview.token, undefined);
  assert.equal(conflicts(), before);
});

test("実行権を追跡しないリポジトリでは Git のステージと同じモードで競合を解消する", async (context) => {
  const { service, session, another, sessionGit, git, file } =
    await mergeFixture(context, { executable: true });
  sessionGit("config", "core.filemode", "false");
  for (const filePath of [file, join(another.cwd, path)]) {
    await writeFile(filePath, resolved);
    await chmod(filePath, 0o644);
  }
  const preview = await service.api.conflictFile(session.id, path);
  assert.ok(preview.working.kind === "text");
  assert.equal(preview.working.mode, "100644");
  assert.equal(preview.stagedMode, "100755");
  assert.ok(preview.token);
  await service.api.stageConflict(session.id, path, preview.token);
  git(another.cwd, "add", "--", path);
  assert.equal(
    sessionGit("ls-files", "--stage", "-z", "--", path),
    git(another.cwd, "ls-files", "--stage", "-z", "--", path),
  );
});

test("本文の読み込み中に clean フィルターが追加されても起動せず、競合を解消しない", async (context) => {
  const { service, session, sessionGit, file, conflicts } =
    await mergeFixture(context);
  const original = conflicts();
  const contents = resolved.replaceAll("\n", "\r\n");
  await writeFile(file, contents);
  sessionGit("config", "filter.trap.clean", "touch filter-ran && cat");
  const handle = await open(file, "r");
  const prototype: FileHandle = Object.getPrototypeOf(handle);
  await handle.close();
  const read = prototype.read;
  const interception = vi
    .spyOn(prototype, "read")
    .mockImplementationOnce(async function (
      this: FileHandle,
      ...args: Parameters<FileHandle["read"]>
    ) {
      await writeFile(
        join(session.cwd, ".gitattributes"),
        "*.txt filter=trap\n",
      );
      return Reflect.apply(read, this, args);
    });
  try {
    const preview = await service.api.conflictFile(session.id, path);
    assert.equal(preview.working.text, contents);
    assert.ok(interception.mock.calls.length);
    if (preview.token)
      await assert.rejects(
        service.api.stageConflict(session.id, path, preview.token),
        /変わりました/,
      );
  } finally {
    interception.mockRestore();
  }
  await assert.rejects(readFile(join(session.cwd, "filter-ran")), {
    code: "ENOENT",
  });
  assert.equal(conflicts(), original);
});

test("各ステージに元からある Markdown の見出しの区切りを残して競合を解消できる", async (context) => {
  const heading = "Heading\n=======\n\n";
  const { service, session, sessionGit, file } = await mergeFixture(context, {
    preamble: heading,
  });
  const contents = heading + resolved;
  await writeFile(file, contents);
  const preview = await service.api.conflictFile(session.id, path);
  for (const stage of preview.stages)
    assert.ok(stage.text?.startsWith(heading));
  assert.ok(preview.token);
  await service.api.stageConflict(session.id, path, preview.token);
  assert.equal(sessionGit("show", `:${path}`), contents);
});

test("マージ後に属性が変わっても、長さ12の閉じマーカーだけが残る本文を解消しない", async (context) => {
  const { service, session, file, conflicts } = await mergeFixture(context, {
    markerSize: 12,
  });
  const marker = (await readFile(file, "utf8")).match(/^>{12} incoming$/m)?.[0];
  assert.ok(marker);
  const before = conflicts();
  await writeFile(
    join(session.cwd, ".gitattributes"),
    "*.txt conflict-marker-size=7\n",
  );
  await writeFile(file, resolved + marker + "\n");
  assert.equal(
    (await service.api.conflictFile(session.id, path)).token,
    undefined,
  );
  assert.equal(conflicts(), before);
});

test("最後のファイル照合中にアーカイブが完了したら競合解消を中止する", async (context) => {
  const { service, session, file, index, conflicts } =
    await mergeFixture(context);
  const prior = conflicts();
  await writeFile(file, resolved);
  const preview = await service.api.conflictFile(session.id, path);
  assert.ok(preview.token);
  const token = preview.token;
  const handle = await open(file, "r");
  const prototype: FileHandle = Object.getPrototypeOf(handle);
  await handle.close();
  const read = prototype.read;
  let reads = 0;
  const interception = vi
    .spyOn(prototype, "read")
    .mockImplementation(async function (
      this: FileHandle,
      ...args: Parameters<FileHandle["read"]>
    ) {
      if (++reads === 2) service.api.archive(session.id, true);
      return Reflect.apply(read, this, args);
    });
  try {
    await assert.rejects(
      service.api.stageConflict(session.id, path, token),
      /アーカイブ済み/,
    );
  } finally {
    interception.mockRestore();
  }
  assert.equal(reads, 2);
  assert.equal(service.store.get(session.id).archived, 1);
  assert.equal(conflicts(), prior);
  await assert.rejects(readFile(index + ".lock"), { code: "ENOENT" });
});
