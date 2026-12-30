import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import {
  mkdirSync,
  mkdtempSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, vi } from "vitest";
import { Service } from "../src/service.ts";
import { dispatchDesktopRequest } from "../src/platform/desktopRequests.ts";
import { testGitIdentity } from "./fixtures/gitIdentity.ts";

const textDigest = (text: string) =>
  createHash("sha256").update(text).digest("hex");

function setup(onTestFinished: (cleanup: () => Promise<void>) => void) {
  const root = mkdtempSync(join(tmpdir(), "grove-local-work-items-"));
  vi.stubEnv("ADE_WORKTREES", join(root, "worktrees"));
  const repo = join(root, "repo");
  mkdirSync(repo);
  const git = (cwd: string, ...args: string[]) =>
    execFileSync("git", args, { cwd, encoding: "utf8" });
  git(repo, "init", "-q", "--template=");
  const unchanged = "残りの内容\n".repeat(20);
  const before = "変更前\n" + unchanged;
  const after = "初回レビュー\n" + unchanged;
  const oldPath = "改名前.txt";
  const path = "改名後.txt";
  writeFileSync(join(repo, oldPath), before);
  writeFileSync(join(repo, "same.txt"), "同じ内容\n");
  git(repo, "add", ".");
  git(repo, ...testGitIdentity, "commit", "-qm", "開始版");
  const open = () => new Service(join(root, "app.sqlite"), () => {});
  let app = open();
  async function close() {
    await app.shutdown();
    app.store.db.close();
  }
  onTestFinished(async () => {
    await close();
    vi.unstubAllEnvs();
    rmSync(root, { recursive: true, force: true });
  });
  async function reopen() {
    await close();
    app = open();
  }
  const invoke = async (method: string, ...args: unknown[]): Promise<unknown> =>
    dispatchDesktopRequest(
      {
        ...app.api,
        flushDraftStorage() {},
        async reloadRenderer() {},
        setDialogLanguage() {},
        async pluginCatalog() {
          return "";
        },
        async choose() {
          return undefined;
        },
        async terminal() {},
        input() {},
        terminalDrained() {},
      },
      method,
      args,
    );
  async function review() {
    const session = await app.api.create(repo, "作業項目のレビュー");
    renameSync(join(session.cwd, oldPath), join(session.cwd, path));
    writeFileSync(join(session.cwd, path), after);
    const { rev: target } = await app.api.inspect(session.id);
    const files = await app.api.changes(session.id, session.base, target, true);
    const file = files.find((file) => file.path === path);
    assert(file?.version);
    assert.equal(file.status, "R");
    return {
      session,
      selected: {
        base: session.base,
        target,
        path,
        oldPath,
        status: file.status,
        version: file.version,
        beforeVersion: textDigest(before),
        afterVersion: textDigest(after),
      },
    };
  }
  return {
    git,
    invoke,
    reopen,
    review,
    before,
    after,
    oldPath,
    path,
    create: (title: string) => app.api.create(repo, title),
    inspect: (id: string) => app.api.inspect(id),
    diff: (
      id: string,
      base: string,
      target: string,
      path: string,
      oldPath: string,
    ) => app.api.diff(id, base, target, path, oldPath),
    changes: (id: string, base: string, target: string) =>
      app.api.changes(id, base, target, true),
    sql: (statement: string) => app.store.db.exec(statement),
    list: (id: string) => app.api.localWorkItems(id),
  };
}

test("レビューで改名を作業項目に記録し、さらに改名して再起動した後も当時の差分を開く", async ({
  onTestFinished,
}) => {
  const { git, invoke, reopen, review, before, after, path, oldPath } =
    setup(onTestFinished);
  const { session, selected } = await review();
  const item = randomUUID();
  const link = randomUUID();
  git(session.cwd, "add", "--", path);
  const stage = git(session.cwd, "ls-files", "--stage");
  await invoke("saveLocalWorkItem", session.id, {
    kind: "create",
    operationId: randomUUID(),
    itemId: item,
    title: "改名後の呼び出しを確認",
    link: { id: link, selection: selected },
  });
  renameSync(join(session.cwd, path), join(session.cwd, "最新の名前.txt"));
  writeFileSync(join(session.cwd, "最新の名前.txt"), "後から書いた内容\n");
  await reopen();

  const items = await invoke("localWorkItems", session.id);
  assert(Array.isArray(items));
  assert.equal(items.length, 1);
  assert.equal(items[0].title, "改名後の呼び出しを確認");
  assert.deepEqual(await invoke("localWorkItemDiff", session.id, item, link), {
    kind: "diff",
    before,
    after,
  });
  assert.equal(git(session.cwd, "ls-files", "--stage"), stage);
  assert.deepEqual(
    items[0].links.map(
      ({ path, oldPath }: { path: string; oldPath: string }) => [oldPath, path],
    ),
    [[oldPath, path]],
  );
});

test("別セッションの版と混ぜたパス、未変更パス、種類違いを作業項目に記録できない", async ({
  onTestFinished,
}) => {
  const { create, inspect, changes, invoke, review, list, path } =
    setup(onTestFinished);
  const { session, selected } = await review();
  const second = await create("別のセッション");
  writeFileSync(join(second.cwd, path), "他のセッションの本文\n");
  const { rev: foreign } = await inspect(second.id);
  const [foreignFile] = await changes(second.id, second.base, foreign);
  assert(foreignFile.version);
  for (const selection of [
    {
      ...selected,
      target: foreign,
      status: foreignFile.status,
      oldPath: path,
      version: foreignFile.version,
      beforeVersion: textDigest(""),
      afterVersion: textDigest("他のセッションの本文\n"),
    },
    { ...selected, beforeVersion: textDigest("置換された元の内容") },
    { ...selected, afterVersion: textDigest("置換された変更後の内容") },
    { ...selected, path: "same.txt", afterVersion: textDigest("同じ内容\n") },
    {
      ...selected,
      oldPath: "same.txt",
      beforeVersion: textDigest("同じ内容\n"),
    },
    { ...selected, oldPath: "same.txt", path: "same.txt", status: "M" },
    { ...selected, status: "M" },
    { ...selected, version: "古い表示" },
  ]) {
    assert.deepEqual(
      await invoke("saveLocalWorkItem", session.id, {
        kind: "create",
        operationId: randomUUID(),
        itemId: randomUUID(),
        title: "記録できない差分",
        link: { id: randomUUID(), selection },
      }),
      { kind: "selection-unavailable" },
    );
  }
  assert.deepEqual(list(session.id), []);
  const itemId = randomUUID();
  const linkId = randomUUID();
  await invoke("saveLocalWorkItem", session.id, {
    kind: "create",
    operationId: randomUUID(),
    itemId,
    title: "表示した改名",
    link: { id: linkId, selection: selected },
  });
  assert.deepEqual(
    await invoke("localWorkItemDiff", second.id, itemId, linkId),
    { kind: "unavailable" },
  );
  assert.deepEqual(list(second.id), []);
});

test("書き込みが途中で失敗すると全体を戻し、同じ要求を再試行しても作業項目や参照を重複させない", async ({
  onTestFinished,
}) => {
  const { invoke, review, list, sql, inspect, changes, reopen } =
    setup(onTestFinished);
  const { session, selected } = await review();
  const itemId = randomUUID();
  const create = {
    kind: "create",
    operationId: randomUUID(),
    itemId,
    title: "二つのファイルを確認",
    link: { id: randomUUID(), selection: selected },
  };
  const save = (operation: object) =>
    invoke("saveLocalWorkItem", session.id, operation);
  sql(`CREATE TRIGGER fail_work_item_receipt BEFORE INSERT ON local_work_item_operations
    BEGIN SELECT RAISE(ABORT, '書き込み失敗'); END`);
  await assert.rejects(save(create), /書き込み失敗/);
  assert.deepEqual(list(session.id), []);
  sql("DROP TRIGGER fail_work_item_receipt");
  await save(create);
  await reopen();
  await save(create);
  await assert.rejects(save({ ...create, title: "別の目的" }), /同じ操作 ID/);
  assert.deepEqual(
    list(session.id).map((item) => item.title),
    [create.title],
  );

  const addedPath = "additional.txt";
  writeFileSync(join(session.cwd, addedPath), "別のファイルの記録\n");
  const { rev: target } = await inspect(session.id);
  const file = (await changes(session.id, session.base, target)).find(
    (entry) => entry.path === addedPath,
  );
  assert(file?.version);
  const link = {
    kind: "link",
    itemId,
    operationId: randomUUID(),
    link: {
      id: randomUUID(),
      selection: {
        base: session.base,
        target,
        ...file,
        version: file.version,
        beforeVersion: textDigest(""),
        afterVersion: textDigest("別のファイルの記録\n"),
      },
    },
  };
  await Promise.all([save(link), save(link)]);
  await save({
    ...link,
    operationId: randomUUID(),
    link: { ...link.link, id: randomUUID() },
  });
  assert.deepEqual(
    list(session.id)[0].links.map(({ path }) => path),
    [selected.path, addedPath],
  );
  const done = {
    kind: "status",
    operationId: randomUUID(),
    itemId,
    statusVersion: 0,
    done: true,
  };
  await save(done);
  assert.deepEqual(
    await save({
      ...link,
      operationId: randomUUID(),
      link: { ...link.link, id: randomUUID() },
    }),
    { kind: "completed" },
  );
  await save({
    ...done,
    operationId: randomUUID(),
    statusVersion: 1,
    done: false,
  });
  await reopen();
  await save(done);
  assert.deepEqual(await save({ ...done, operationId: randomUUID() }), {
    kind: "stale-state",
  });
  assert.equal(list(session.id)[0].done, false);
  assert.equal(list(session.id)[0].statusVersion, 2);
});

test("記録後に Git の置換参照が作られても元の本文を返す", async ({
  onTestFinished,
}) => {
  const { git, invoke, review, reopen, before, after } = setup(onTestFinished);
  const { session, selected } = await review();
  const item = randomUUID();
  const link = randomUUID();
  await invoke("saveLocalWorkItem", session.id, {
    kind: "create",
    operationId: randomUUID(),
    itemId: item,
    title: "当時の本文",
    link: { id: link, selection: selected },
  });
  const baselineBlob = git(
    session.cwd,
    "rev-parse",
    `${selected.base}:${selected.oldPath}`,
  ).trim();
  const replacement = join(session.cwd, "unexpected.txt");
  writeFileSync(replacement, "置換した本文\n");
  const replacementBlob = git(
    session.cwd,
    "hash-object",
    "-w",
    replacement,
  ).trim();
  const targetBlob = git(
    session.cwd,
    "rev-parse",
    `${selected.target}:${selected.path}`,
  ).trim();
  git(session.cwd, "replace", baselineBlob, replacementBlob);
  git(session.cwd, "replace", targetBlob, replacementBlob);
  await reopen();
  assert.deepEqual(await invoke("localWorkItemDiff", session.id, item, link), {
    kind: "diff",
    before,
    after,
  });
});

test("通常のレビューで置換後の本文を表示した場合は、置換前の差分を作業項目に割り当てない", async ({
  onTestFinished,
}) => {
  const { git, invoke, review, list, diff, changes, inspect } =
    setup(onTestFinished);
  const { session } = await review();
  const path = "same.txt";
  writeFileSync(join(session.cwd, path), "変更後の本文\n");
  const { rev: target } = await inspect(session.id);
  const file = (await changes(session.id, session.base, target)).find(
    (entry) => entry.path === path,
  );
  assert(file?.version);
  assert.equal(file.status, "M");
  const selected = {
    base: session.base,
    target,
    path,
    oldPath: path,
    status: file.status,
    version: file.version,
    beforeVersion: textDigest("同じ内容\n"),
  };
  const blob = git(session.cwd, "rev-parse", `${target}:${path}`).trim();
  const replacementPath = join(session.cwd, "replaced.txt");
  const replaced = "置換した本文\n";
  writeFileSync(replacementPath, replaced);
  const replacement = git(
    session.cwd,
    "hash-object",
    "-w",
    replacementPath,
  ).trim();
  git(session.cwd, "replace", blob, replacement);
  assert.equal(
    (
      await diff(
        session.id,
        selected.base,
        selected.target,
        selected.path,
        selected.oldPath,
      )
    ).after,
    replaced,
  );
  assert.equal(
    (await changes(session.id, selected.base, selected.target)).find(
      ({ path }) => path === selected.path,
    )?.version,
    selected.version,
  );
  const request = {
    kind: "create",
    operationId: randomUUID(),
    itemId: randomUUID(),
    title: "表示中の本文を確認",
    link: {
      id: randomUUID(),
      selection: { ...selected, afterVersion: textDigest(replaced) },
    },
  };
  assert.deepEqual(await invoke("saveLocalWorkItem", session.id, request), {
    kind: "selection-unavailable",
  });
  assert.deepEqual(list(session.id), []);
});

test("記録した Git オブジェクトが見つからない場合は現在の作業ファイルを返さず、復旧後に同じ参照を読める", async ({
  onTestFinished,
}) => {
  const { git, invoke, review, before, after } = setup(onTestFinished);
  const { session, selected } = await review();
  const itemId = randomUUID();
  const linkId = randomUUID();
  await invoke("saveLocalWorkItem", session.id, {
    kind: "create",
    operationId: randomUUID(),
    itemId,
    title: "当時の本文を読み直す",
    link: { id: linkId, selection: selected },
  });
  const oid = git(
    session.cwd,
    "rev-parse",
    `${selected.target}:${selected.path}`,
  ).trim();
  const objects = git(
    session.cwd,
    "rev-parse",
    "--path-format=absolute",
    "--git-path",
    "objects",
  ).trim();
  const object = join(objects, oid.slice(0, 2), oid.slice(2));
  const read = () => invoke("localWorkItemDiff", session.id, itemId, linkId);
  renameSync(object, object + ".held");
  try {
    writeFileSync(join(session.cwd, selected.path), "作業ツリーの新しい本文\n");
    assert.deepEqual(await read(), { kind: "unavailable" });
  } finally {
    renameSync(object + ".held", object);
  }
  assert.deepEqual(await read(), { kind: "diff", before, after });
});

test("保存と同時に届いた確認は記録の確定を待ち、同じ操作 ID で別の題名を受け付けない", async ({
  onTestFinished,
}) => {
  const { invoke, review, list, reopen, create } = setup(onTestFinished);
  const { session, selected } = await review();
  const other = await create("別セッションでの確認");
  const operationId = randomUUID();
  const request = {
    kind: "create",
    operationId,
    itemId: randomUUID(),
    title: "受付の照会",
    link: { id: randomUUID(), selection: selected },
  };
  const confirm = (id: string) =>
    invoke("localWorkItemSaveResult", id, operationId);
  const [, receipt] = await Promise.all([
    invoke("saveLocalWorkItem", session.id, request),
    confirm(session.id),
    assert.rejects(
      invoke("saveLocalWorkItem", session.id, {
        ...request,
        title: "別の変更",
      }),
      /同じ操作 ID/,
    ),
  ]);
  const items = list(session.id);
  assert.equal(items.length, 1);
  assert.equal(items[0].title, request.title);
  assert.deepEqual(receipt, items[0]);
  await reopen();
  assert.deepEqual(await confirm(session.id), items[0]);
  assert.equal(await confirm(other.id), undefined);
});

test("受付の保存が失敗したときは保留中の照会にも未保存と返し、復旧後に保存し直せる", async ({
  onTestFinished,
}) => {
  const { invoke, review, list, sql } = setup(onTestFinished);
  const { session, selected } = await review();
  const operationId = randomUUID();
  const request = {
    kind: "create",
    operationId,
    itemId: randomUUID(),
    title: "復旧の確認",
    link: { id: randomUUID(), selection: selected },
  };
  const save = () => invoke("saveLocalWorkItem", session.id, request);
  const confirm = () =>
    invoke("localWorkItemSaveResult", session.id, operationId);
  sql(
    "CREATE TRIGGER failed_receipt BEFORE INSERT ON local_work_item_operations BEGIN SELECT RAISE(ABORT, '受付失敗'); END",
  );
  const [, receipt] = await Promise.all([
    assert.rejects(save(), /受付失敗/),
    confirm(),
  ]);
  assert.equal(receipt, undefined);
  assert.deepEqual(list(session.id), []);
  sql("DROP TRIGGER failed_receipt");
  await save();
  assert.deepEqual(await confirm(), list(session.id)[0]);
});
