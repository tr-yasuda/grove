import { randomUUID } from "node:crypto";
import { execFileSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test, vi, type TestContext } from "vitest";
import * as gitCli from "../src/modules/git/cli.ts";
import { dispatchDesktopRequest } from "../src/platform/desktopRequests.ts";
import { Service } from "../src/service.ts";
import { deferred } from "./deferred.ts";
import { testGitIdentity } from "./fixtures/gitIdentity.ts";

function fixture(context: TestContext, objectFormat: "sha1" | "sha256") {
  const scratch = mkdtempSync(join(tmpdir(), "grove-stash-"));
  vi.stubEnv("ADE_WORKTREES", join(scratch, "trees"));
  const repository = join(scratch, "repo");
  mkdirSync(repository);
  const git = (cwd: string, ...args: string[]) =>
    execFileSync("git", args, { cwd, encoding: "utf8" });
  git(
    repository,
    "init",
    "-qb",
    "main",
    "--template=",
    `--object-format=${objectFormat}`,
  );
  writeFileSync(join(repository, "rules.txt"), "base rule\n");
  git(repository, "add", "--", "rules.txt");
  git(repository, ...testGitIdentity, "commit", "-qm", "Base rules");
  const service = new Service(join(scratch, "sessions.sqlite"), () => {});
  context.onTestFinished(async () => {
    await service.shutdown();
    service.store.db.close();
    vi.unstubAllEnvs();
    rmSync(scratch, { recursive: true, force: true });
  });
  const handlers = {
    ...service.api,
    flushDraftStorage: () => {},
    reloadRenderer: async () => {},
    setDialogLanguage: () => {},
    pluginCatalog: async () => "",
    choose: async () => repository,
    terminal: async () => {},
    input: () => {},
    terminalDrained: () => {},
  };
  const invoke = (operation: string, ...args: unknown[]) =>
    dispatchDesktopRequest(handlers, operation, args);
  return { repository, git, service, invoke };
}

test("セッションから同じリポジトリの stash 一覧を新しい順に取得する", async (context) => {
  const { repository, git, service, invoke } = fixture(context, "sha256");
  const writer = await service.api.create(repository, "書き手");
  const reader = await service.api.create(repository, "確認する");

  expect(await invoke("gitStashList", reader.id)).toEqual([]);

  writeFileSync(join(repository, "rules.txt"), "saved in main\n");
  git(repository, ...testGitIdentity, "stash", "push", "-qm", "main draft");
  const oldest = git(repository, "rev-parse", "refs/stash").trim();
  writeFileSync(join(writer.cwd, "rules.txt"), "saved in linked worktree\n");
  git(writer.cwd, ...testGitIdentity, "stash", "push", "-qm", "linked draft");
  const newest = git(writer.cwd, "rev-parse", "refs/stash").trim();

  const entries = await invoke("gitStashList", reader.id);
  expect(entries).toEqual([
    {
      oid: newest,
      selector: "stash@{0}",
      subject: expect.stringContaining("linked draft"),
      createdAt: expect.stringMatching(/^\d{4}-\d{2}-\d{2}T/),
    },
    {
      oid: oldest,
      selector: "stash@{1}",
      subject: "On main: main draft",
      createdAt: expect.stringMatching(/^\d{4}-\d{2}-\d{2}T/),
    },
  ]);
  expect(await invoke("gitStashList", writer.id)).toEqual(entries);
});

test("同じファイルのステージ済みと未ステージの差分、未追跡ファイルの追加内容を個別に読める", async (context) => {
  const { repository, git, service, invoke } = fixture(context, "sha1");
  const reader = await service.api.create(repository, "stash の内容を確認");
  const read = vi.spyOn(gitCli, "gitReadLocal");
  context.onTestFinished(() => read.mockRestore());
  const file = "rules.txt";
  const untracked = "補足\t[2026].txt";
  writeFileSync(join(repository, file), "staged rule\n");
  git(repository, "add", "--", file);
  writeFileSync(join(repository, file), "unstaged rule\n");
  writeFileSync(join(repository, untracked), "untracked memo\n");
  git(repository, ...testGitIdentity, "stash", "push", "-qum", "review later");
  const oid = git(repository, "rev-parse", "refs/stash").trim();
  const request = randomUUID();

  expect(await invoke("gitStashChanges", reader.id, oid, request)).toEqual({
    staged: [{ path: file, oldPath: file, status: "M" }],
    unstaged: [{ path: file, oldPath: file, status: "M" }],
    untracked: [{ path: untracked, oldPath: untracked, status: "A" }],
  });
  expect(
    await invoke("gitStashFile", reader.id, oid, "staged", file, request),
  ).toEqual({
    before: "base rule\n",
    after: "staged rule\n",
  });
  expect(
    await invoke("gitStashFile", reader.id, oid, "unstaged", file, request),
  ).toEqual({
    before: "staged rule\n",
    after: "unstaged rule\n",
  });
  expect(
    await invoke(
      "gitStashFile",
      reader.id,
      oid,
      "untracked",
      untracked,
      request,
    ),
  ).toEqual({ before: "", after: "untracked memo\n" });
  expect(read.mock.calls.filter(([, args]) => args[0] === "diff")).toHaveLength(
    3,
  );
});

test("別の作業ツリーで追加や削除があっても番号が繰り上がった別の stash を読まない", async (context) => {
  const { repository, git, service, invoke } = fixture(context, "sha256");
  const writer = await service.api.create(repository, "stash の作成側");
  const reader = await service.api.create(repository, "stash の閲覧側");
  const file = "rules.txt";

  writeFileSync(join(repository, file), "old saved rule\n");
  git(repository, ...testGitIdentity, "stash", "push", "-qm", "old stash");
  const oldOid = git(repository, "rev-parse", "refs/stash").trim();
  writeFileSync(join(writer.cwd, file), "new saved rule\n");
  git(writer.cwd, ...testGitIdentity, "stash", "push", "-qm", "new stash");
  const newOid = git(writer.cwd, "rev-parse", "refs/stash").trim();
  const request = randomUUID();
  git(repository, "replace", oldOid, newOid);

  expect(await invoke("gitStashChanges", reader.id, oldOid, request)).toEqual({
    staged: [],
    unstaged: [{ path: file, oldPath: file, status: "M" }],
    untracked: [],
  });
  expect(
    await invoke("gitStashFile", reader.id, oldOid, "unstaged", file, request),
  ).toEqual({
    before: "base rule\n",
    after: "old saved rule\n",
  });
  git(writer.cwd, "stash", "drop", "-q", "stash@{1}");
  const missingRequest = randomUUID();
  expect(
    await invoke("gitStashChanges", reader.id, oldOid, missingRequest),
  ).toBeNull();
  expect(
    await invoke("gitStashChanges", reader.id, newOid, request),
  ).not.toBeNull();
  expect(
    await invoke("gitStashFile", reader.id, oldOid, "unstaged", file, request),
  ).toBeNull();
  expect(
    await invoke("gitStashFile", reader.id, newOid, "unstaged", file, request),
  ).toEqual({
    before: "base rule\n",
    after: "new saved rule\n",
  });
});

test("元の作業ツリーにだけある diff.orderFile に依存せず stash の差分を取得する", async (context) => {
  const { repository, git, service, invoke } = fixture(context, "sha1");
  const reader = await service.api.create(repository, "stash の閲覧側");
  const file = "rules.txt";
  writeFileSync(join(repository, file), "saved rule\n");
  git(repository, ...testGitIdentity, "stash", "push", "-qm", "saved stash");
  const oid = git(repository, "rev-parse", "refs/stash").trim();
  const request = randomUUID();
  writeFileSync(join(repository, "diff-order.txt"), "rules.txt\n");
  git(repository, "config", "diff.orderFile", "diff-order.txt");

  expect(await invoke("gitStashChanges", reader.id, oid, request)).toEqual({
    staged: [],
    unstaged: [{ path: file, oldPath: file, status: "M" }],
    untracked: [],
  });
  expect(
    await invoke("gitStashFile", reader.id, oid, "unstaged", file, request),
  ).toEqual({
    before: "base rule\n",
    after: "saved rule\n",
  });
});

test("同じセッションで別のファイルを選ぶと以前の本文取得を取り消す", async (context) => {
  const { repository, git, service, invoke } = fixture(context, "sha1");
  const reader = await service.api.create(repository, "ファイルを確認");
  writeFileSync(join(repository, "rules.txt"), "saved rule\n");
  writeFileSync(join(repository, "extra.txt"), "saved extra\n");
  git(repository, "add", "--", "rules.txt", "extra.txt");
  git(repository, ...testGitIdentity, "stash", "push", "-qm", "saved patch");
  const oid = git(repository, "rev-parse", "refs/stash").trim();
  const request = randomUUID();
  await invoke("gitStashChanges", reader.id, oid, request);

  const readStarted = deferred<void>();
  const original = gitCli.gitReadLocal;
  let delayNextBlob = true;
  const read = vi
    .spyOn(gitCli, "gitReadLocal")
    .mockImplementation(async (cwd, args, options) => {
      if (delayNextBlob && args[0] === "cat-file" && args[1] === "blob") {
        delayNextBlob = false;
        readStarted.resolve();
        const signal = options?.signal;
        if (!signal) throw Error("差分取得の中断を監視できません。");
        return new Promise((_, reject) => {
          signal.addEventListener("abort", () => reject(signal.reason), {
            once: true,
          });
        });
      }
      return original(cwd, args, options);
    });
  context.onTestFinished(() => read.mockRestore());

  const earlier = Promise.resolve(
    invoke("gitStashFile", reader.id, oid, "staged", "rules.txt", request),
  ).catch((error: unknown) => error);
  await readStarted.promise;
  expect(
    await invoke(
      "gitStashFile",
      reader.id,
      oid,
      "staged",
      "extra.txt",
      request,
    ),
  ).toEqual({
    before: "",
    after: "saved extra\n",
  });
  expect(await earlier).toMatchObject({ name: "AbortError" });
});

test("改名が多い stash から複数ファイルを開いても改名の照合をやり直さない", async (context) => {
  const { repository, git, service, invoke } = fixture(context, "sha256");
  const renames = Array.from({ length: 80 }, (_, index) => ({
    oldPath: `old-${index}.txt`,
    path: `new-${index}.txt`,
    before: `rule ${index}: first unchanged record\nrule ${index}: second unchanged record\nrule ${index}: third unchanged record\nprevious rate\n`,
  }));
  for (const rename of renames)
    writeFileSync(join(repository, rename.oldPath), rename.before);
  git(repository, "add", "--", ".");
  git(repository, ...testGitIdentity, "commit", "-qm", "Initial local rules");
  git(repository, "config", "diff.renameLimit", "100");
  const reader = await service.api.create(repository, "改名の確認");
  for (const rename of renames) {
    renameSync(join(repository, rename.oldPath), join(repository, rename.path));
    writeFileSync(
      join(repository, rename.path),
      rename.before.replace("previous rate", "updated rate"),
    );
  }
  git(repository, "add", "--", ".");
  git(repository, ...testGitIdentity, "stash", "push", "-qm", "Updated paths");
  const oid = git(repository, "rev-parse", "refs/stash").trim();
  const request = randomUUID();
  const read = vi.spyOn(gitCli, "gitReadLocal");
  context.onTestFinished(() => read.mockRestore());

  expect(
    await invoke("gitStashChanges", reader.id, oid, request),
  ).toMatchObject({
    staged: expect.arrayContaining(
      renames.map(({ path, oldPath }) => ({ path, oldPath, status: "R" })),
    ),
  });
  for (const rename of [renames[0], renames[37], renames[79]])
    expect(
      await invoke(
        "gitStashFile",
        reader.id,
        oid,
        "staged",
        rename.path,
        request,
      ),
    ).toEqual({
      before: rename.before,
      after: rename.before.replace("previous rate", "updated rate"),
    });
  expect(read.mock.calls.filter(([, args]) => args[0] === "diff")).toHaveLength(
    2,
  );

  git(repository, "config", "diff.renameLimit", "1");
  git(repository, "stash", "drop", "-q", "stash@{0}");
  const rename = renames[0];
  expect(
    await invoke(
      "gitStashFile",
      reader.id,
      oid,
      "staged",
      rename.path,
      request,
    ),
  ).toBeNull();
  git(
    repository,
    ...testGitIdentity,
    "stash",
    "store",
    "-m",
    "Restored paths",
    oid,
  );
  expect(
    await invoke(
      "gitStashFile",
      reader.id,
      oid,
      "staged",
      rename.path,
      request,
    ),
  ).toBeNull();

  const refreshed = randomUUID();
  expect(
    await invoke("gitStashChanges", reader.id, oid, refreshed),
  ).toMatchObject({
    staged: expect.arrayContaining([
      { path: rename.path, oldPath: rename.path, status: "A" },
      { path: rename.oldPath, oldPath: rename.oldPath, status: "D" },
    ]),
  });
  expect(
    await invoke(
      "gitStashFile",
      reader.id,
      oid,
      "staged",
      rename.path,
      refreshed,
    ),
  ).toEqual({
    before: "",
    after: rename.before.replace("previous rate", "updated rate"),
  });
});

test("stash の切り替えや閉じる操作で前の変更一覧の全コマンドを中断する", async (context) => {
  const { repository, git, service, invoke } = fixture(context, "sha1");
  const current = await service.api.create(repository, "確認側");
  const other = await service.api.create(repository, "別セッション");
  const oids = ["first", "second"].map((name) => {
    writeFileSync(join(repository, "rules.txt"), name);
    writeFileSync(join(repository, "notes.txt"), "notes");
    git(repository, ...testGitIdentity, "stash", "push", "-qum", name);
    return git(repository, "rev-parse", "refs/stash").trim();
  });
  const original = gitCli.gitReadLocal;
  let held:
    | { started: ReturnType<typeof deferred<void>>; signals: AbortSignal[] }
    | undefined;
  const read = vi
    .spyOn(gitCli, "gitReadLocal")
    .mockImplementation(async (cwd, args, options) => {
      if (args[0] === "diff" && held) {
        const readGroup = held;
        const signal = options?.signal;
        if (!signal) throw Error("一覧取得の中断を監視できません。");
        readGroup.signals.push(signal);
        if (readGroup.signals.length === 3) {
          held = undefined;
          readGroup.started.resolve();
        }
        return new Promise((_, reject) => {
          signal.addEventListener("abort", () => reject(signal.reason), {
            once: true,
          });
        });
      }
      return original(cwd, args, options);
    });
  context.onTestFinished(() => read.mockRestore());

  async function startHeld(session: string, oid: string) {
    const request = randomUUID();
    const pending = { started: deferred<void>(), signals: [] as AbortSignal[] };
    held = pending;
    const operation = Promise.resolve(
      invoke("gitStashChanges", session, oid, request),
    ).catch((error: unknown) => error);
    await pending.started.promise;
    return { request, signals: pending.signals, operation };
  }

  const first = await startHeld(current.id, oids[0]);
  const second = await startHeld(other.id, oids[1]);
  const latest = randomUUID();
  const changes = await invoke("gitStashChanges", current.id, oids[0], latest);
  expect(changes).toMatchObject({
    unstaged: [{ path: "rules.txt", status: "M" }],
  });
  expect(first.signals.every((signal) => signal.aborted)).toBe(true);
  expect(second.signals.every((signal) => signal.aborted)).toBe(true);
  expect(await first.operation).toMatchObject({ name: "AbortError" });
  expect(await second.operation).toMatchObject({ name: "AbortError" });
  invoke("gitStashCancel", current.id, first.request);
  expect(
    await invoke(
      "gitStashFile",
      current.id,
      oids[0],
      "unstaged",
      "rules.txt",
      latest,
    ),
  ).toEqual({
    before: "base rule\n",
    after: "first",
  });

  const closing = await startHeld(current.id, oids[1]);
  invoke("gitStashCancel", current.id, closing.request);
  expect(closing.signals.every((signal) => signal.aborted)).toBe(true);
  expect(await closing.operation).toMatchObject({ name: "AbortError" });
});
