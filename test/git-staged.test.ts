import { errorWithMessage } from "./errorWithMessage.ts";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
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

async function checkout(
  { onTestFinished }: TestContext,
  files: Record<string, string>,
  objectFormat: "sha1" | "sha256" = "sha1",
) {
  const root = mkdtempSync(join(tmpdir(), "grove-staged-review-"));
  const repository = join(root, "repo");
  mkdirSync(repository);
  vi.stubEnv("ADE_WORKTREES", join(root, "trees"));
  const service = new Service(join(root, "sessions.sqlite"), () => {});
  onTestFinished(async () => {
    await service.shutdown();
    service.store.db.close();
    vi.unstubAllEnvs();
    rmSync(root, { recursive: true, force: true });
  });
  const git = (cwd: string, ...args: string[]) =>
    execFileSync("git", ["--literal-pathspecs", ...args], {
      cwd,
      encoding: "utf8",
    });
  git(
    repository,
    "init",
    "-qb",
    "main",
    "--template=",
    `--object-format=${objectFormat}`,
  );
  for (const [path, content] of Object.entries(files))
    writeFileSync(join(repository, path), content);
  git(repository, "add", "--all");
  git(repository, ...testGitIdentity, "commit", "-qm", "開始版");
  const session = await service.api.create(repository, "ステージ済みの差分");
  const handlers = {
    ...service.api,
    flushDraftStorage: () => {},
    reloadRenderer: async () => {},
    setDialogLanguage: () => {},
    pluginCatalog: async () => "",
    choose: async () => undefined,
    terminal: async () => {},
    input: () => {},
    terminalDrained: () => {},
  };
  const invoke = (operation: string, ...args: unknown[]) =>
    dispatchDesktopRequest(handlers, operation, args);
  const index = (cwd: string) =>
    readFileSync(
      git(
        cwd,
        "rev-parse",
        "--path-format=absolute",
        "--git-path",
        "index",
      ).trim(),
    );
  return { repository, service, session, invoke, git, index };
}

test("取得時の HEAD とインデックスの差分を開き、再ステージは一覧の更新後に反映する", async (context) => {
  const {
    repository,
    service,
    session: { id, cwd },
    invoke,
    git,
    index,
  } = await checkout(
    context,
    {
      "rates [.].txt": "開始時の料金\n",
      "old\tname.txt": "改名する本文\n",
      "removed.txt": "削除前\n",
    },
    "sha256",
  );
  const path = "rates [.].txt";
  const sibling = await service.api.create(repository, "別件");
  const originalIndex = index(repository);
  const siblingIndex = index(sibling.cwd);
  writeFileSync(join(cwd, path), "現在の HEAD の料金\n");
  git(cwd, "add", "--", path);
  git(cwd, ...testGitIdentity, "commit", "-qm", "現在のレビュー起点");
  const head = git(cwd, "rev-parse", "HEAD").trim();
  const writeStage = (content: string) => {
    writeFileSync(join(cwd, path), content);
    git(cwd, "add", "--", path);
    writeFileSync(join(cwd, path), "現在の HEAD の料金\n");
  };
  writeStage("最初のステージ\n");
  git(cwd, "mv", "--", "old\tname.txt", "new\nname.txt");
  git(cwd, "rm", "--cached", "-q", "--", "removed.txt");
  git(cwd, "update-index", "--split-index");
  const firstRequest = randomUUID();
  const before = index(cwd);
  expect(await invoke("gitStagedChanges", id, firstRequest)).toEqual({
    head,
    renameDetectionUnavailable: false,
    files: [
      { path: "new\nname.txt", oldPath: "old\tname.txt", status: "R" },
      { path, oldPath: path, status: "M" },
      { path: "removed.txt", oldPath: "removed.txt", status: "D" },
    ],
  });
  expect(
    await invoke("gitStagedFile", id, firstRequest, "new\nname.txt"),
  ).toEqual({ before: "改名する本文\n", after: "改名する本文\n" });
  expect(
    await invoke("gitStagedFile", id, firstRequest, "removed.txt"),
  ).toEqual({ before: "削除前\n", after: "" });
  expect(
    await invoke("gitStagedFile", sibling.id, firstRequest, path),
  ).toBeNull();
  await expect(
    invoke("gitStagedFile", id, firstRequest, "not-listed.txt"),
  ).rejects.toThrow(errorWithMessage("表示できません"));
  expect(index(cwd)).toEqual(before);

  writeStage("新しいステージ\n");
  const restaged = index(cwd);
  expect(await invoke("gitStagedFile", id, firstRequest, path)).toEqual({
    before: "現在の HEAD の料金\n",
    after: "最初のステージ\n",
  });
  const nextRequest = randomUUID();
  await invoke("gitStagedChanges", id, nextRequest);
  await invoke("gitStagedCancel", id, firstRequest);
  expect(await invoke("gitStagedFile", id, firstRequest, path)).toBeNull();
  expect(await invoke("gitStagedFile", id, nextRequest, path)).toEqual({
    before: "現在の HEAD の料金\n",
    after: "新しいステージ\n",
  });
  await invoke("gitStagedCancel", id, nextRequest);
  expect(await invoke("gitStagedFile", id, nextRequest, path)).toBeNull();
  expect(index(cwd)).toEqual(restaged);
  expect(index(repository)).toEqual(originalIndex);
  expect(index(sibling.cwd)).toEqual(siblingIndex);
  expect(git(cwd, "rev-parse", "HEAD").trim()).toBe(head);
  expect(readFileSync(join(cwd, path), "utf8")).toBe("現在の HEAD の料金\n");
});

test("初回コミット前は空の版と比較し、追加予定のファイルは実際のステージ後に表示する", async (context) => {
  const {
    session: { id, cwd },
    invoke,
    git,
  } = await checkout(context, { "base.txt": "以前の版" });
  git(cwd, "switch", "--orphan", "first");
  const request = randomUUID();
  expect(await invoke("gitStagedChanges", id, request)).toEqual({
    head: null,
    renameDetectionUnavailable: false,
    files: [],
  });
  writeFileSync(join(cwd, "intent-only.txt"), "追加予定の本文\n");
  writeFileSync(join(cwd, "draft.txt"), "\uFEFF最初の本文\r\n");
  git(cwd, "add", "-N", "--", "intent-only.txt");
  git(cwd, "add", "--", "draft.txt");
  const refreshed = randomUUID();
  expect(await invoke("gitStagedChanges", id, refreshed)).toEqual({
    head: null,
    renameDetectionUnavailable: false,
    files: [{ path: "draft.txt", oldPath: "draft.txt", status: "A" }],
  });
  expect(await invoke("gitStagedFile", id, refreshed, "draft.txt")).toEqual({
    before: "",
    after: "\uFEFF最初の本文\r\n",
  });
  await expect(
    invoke("gitStagedFile", id, refreshed, "intent-only.txt"),
  ).rejects.toThrow(errorWithMessage("表示できません"));
});

test("改名を照合できないときに追加と削除を確認でき、欠けた本文の取得を試みない", async (context) => {
  const oldPath = "old-name.txt";
  const newPath = "new-name.txt";
  const common = "変わらない明細\n".repeat(12);
  const original = "以前の見出し\n" + common;
  const renamed = "更新した見出し\n" + common;
  const {
    session: { id, cwd },
    git,
    invoke,
    index,
  } = await checkout(context, { [oldPath]: original });
  git(cwd, "mv", "--", oldPath, newPath);
  writeFileSync(join(cwd, newPath), renamed);
  git(cwd, "add", "--", newPath);
  const first = randomUUID();
  expect(await invoke("gitStagedChanges", id, first)).toMatchObject({
    renameDetectionUnavailable: false,
    files: [{ path: newPath, oldPath, status: "R" }],
  });
  const headOid = git(cwd, "rev-parse", "HEAD").trim();
  const blob = git(cwd, "rev-parse", "HEAD:" + oldPath).trim();
  const objectPath = `objects/${blob.slice(0, 2)}/${blob.slice(2)}`;
  const objectFile = git(
    cwd,
    "rev-parse",
    "--path-format=absolute",
    "--git-path",
    objectPath,
  ).trim();
  rmSync(objectFile);
  const savedIndex = index(cwd);
  const read = vi.spyOn(gitCli, "gitReadLocal");
  context.onTestFinished(() => read.mockRestore());
  const request = randomUUID();
  expect(await invoke("gitStagedChanges", id, request)).toEqual({
    head: headOid,
    renameDetectionUnavailable: true,
    files: [
      { path: newPath, oldPath: newPath, status: "A" },
      { path: oldPath, oldPath, status: "D" },
    ],
  });
  await expect(invoke("gitStagedFile", id, request, oldPath)).rejects.toThrow(
    errorWithMessage("本文を読み取れません"),
  );
  expect(
    read.mock.calls.some(
      ([, args]) =>
        args[0] === "cat-file" && args[1] === "blob" && args[2] === blob,
    ),
  ).toBe(false);
  expect(await invoke("gitStagedFile", id, request, newPath)).toEqual({
    before: "",
    after: renamed,
  });
  expect(index(cwd)).toEqual(savedIndex);
});

test("バイナリと上限を超える本文を拒否し、サブモジュールはコミット ID を表示する", async (context) => {
  const {
    session: { id, cwd },
    invoke,
    git,
  } = await checkout(context, { "base.txt": "初期版" });
  const head = git(cwd, "rev-parse", "HEAD").trim();
  writeFileSync(join(cwd, "opaque.dat"), Buffer.from([0, 1, 2]));
  writeFileSync(join(cwd, "large.txt"), "x".repeat(8 * 1024 * 1024 + 1));
  git(cwd, "add", "--", "opaque.dat", "large.txt");
  git(cwd, "update-index", "--add", "--cacheinfo", `160000,${head},module`);
  const request = randomUUID();
  await invoke("gitStagedChanges", id, request);
  await expect(
    invoke("gitStagedFile", id, request, "opaque.dat"),
  ).rejects.toThrow(errorWithMessage("バイナリ"));
  await expect(
    invoke("gitStagedFile", id, request, "large.txt"),
  ).rejects.toThrow(errorWithMessage("8 MiB"));
  expect(await invoke("gitStagedFile", id, request, "module")).toEqual({
    before: "",
    after: `Subproject commit ${head}\n`,
  });
});

test("競合中のパスをステージ済みの本文として開かず、同じ一覧の別ファイルを読める", async (context) => {
  const {
    repository,
    session: { id, cwd },
    invoke,
    git,
  } = await checkout(context, {
    "conflict.txt": "元の本文\n",
    "independent.txt": "確認前\n",
  });
  git(repository, "switch", "-qc", "incoming");
  writeFileSync(join(repository, "conflict.txt"), "取り込む内容\n");
  git(repository, ...testGitIdentity, "commit", "-qam", "取り込む変更");
  writeFileSync(join(cwd, "conflict.txt"), "現在の内容\n");
  git(cwd, ...testGitIdentity, "commit", "-qam", "現在の変更");
  expect(() => git(cwd, ...testGitIdentity, "merge", "incoming")).toThrow(
    errorWithMessage(/Command failed/),
  );
  writeFileSync(join(cwd, "independent.txt"), "別ファイルのステージ\n");
  git(cwd, "add", "--", "independent.txt");
  const stages = git(cwd, "ls-files", "--unmerged");
  expect(stages).toContain("conflict.txt");
  const request = randomUUID();
  expect(await invoke("gitStagedChanges", id, request)).toMatchObject({
    files: [
      { path: "conflict.txt", oldPath: "conflict.txt", status: "U" },
      { path: "independent.txt", oldPath: "independent.txt", status: "M" },
    ],
  });
  await expect(
    invoke("gitStagedFile", id, request, "conflict.txt"),
  ).rejects.toThrow(errorWithMessage("表示できません"));
  expect(await invoke("gitStagedFile", id, request, "independent.txt")).toEqual(
    {
      before: "確認前\n",
      after: "別ファイルのステージ\n",
    },
  );
  expect(git(cwd, "ls-files", "--unmerged")).toBe(stages);
});

test("ファイルを選び直すと古い本文の取得を取り消し、新しい選択の本文だけを返す", async (context) => {
  const {
    session: { id, cwd },
    invoke,
    git,
  } = await checkout(context, {
    "first.txt": "以前の一件目\n",
    "next.txt": "以前の二件目\n",
  });
  writeFileSync(join(cwd, "first.txt"), "ステージした一件目\n");
  writeFileSync(join(cwd, "next.txt"), "ステージした二件目\n");
  git(cwd, "add", "--", "first.txt", "next.txt");
  const request = randomUUID();
  await invoke("gitStagedChanges", id, request);
  const began = deferred<void>();
  const release = deferred<void>();
  const gitRead = gitCli.gitReadLocal;
  let delay = true;
  const hook = vi
    .spyOn(gitCli, "gitReadLocal")
    .mockImplementation(async (directory, args, options) => {
      const output = await gitRead(directory, args, options);
      if (delay && args[0] === "cat-file" && args[1] === "blob") {
        delay = false;
        began.resolve();
        await release.promise;
      }
      return output;
    });
  context.onTestFinished(() => {
    release.resolve();
    hook.mockRestore();
  });
  const earlier = Promise.resolve(
    invoke("gitStagedFile", id, request, "first.txt"),
  ).catch((error: unknown) => error);
  await began.promise;
  const selected = invoke("gitStagedFile", id, request, "next.txt");
  release.resolve();
  expect(await earlier).toMatchObject({ name: "AbortError" });
  expect(await selected).toEqual({
    before: "以前の二件目\n",
    after: "ステージした二件目\n",
  });
});

test("ステージ一覧の取得中に HEAD が変わったら、更新した一覧からだけ本文を開ける", async (context) => {
  const {
    session: { id, cwd },
    invoke,
    git,
  } = await checkout(context, { "staged.txt": "最初の HEAD\n" });
  writeFileSync(join(cwd, "staged.txt"), "ステージ済み\n");
  git(cwd, "add", "--", "staged.txt");
  const gitRead = gitCli.gitReadLocal;
  let moveHead = true;
  const hook = vi
    .spyOn(gitCli, "gitReadLocal")
    .mockImplementation(async (directory, args, options) => {
      const output = await gitRead(directory, args, options);
      if (moveHead && args.includes("diff-index")) {
        moveHead = false;
        git(cwd, ...testGitIdentity, "commit", "-qm", "一覧取得中に移動");
      }
      return output;
    });
  context.onTestFinished(() => hook.mockRestore());
  const invalid = randomUUID();
  await expect(invoke("gitStagedChanges", id, invalid)).rejects.toThrow(
    errorWithMessage("一覧の取得中に HEAD が変わりました"),
  );
  expect(await invoke("gitStagedFile", id, invalid, "staged.txt")).toBeNull();
  writeFileSync(join(cwd, "staged.txt"), "新しい本文\n");
  git(cwd, "add", "--", "staged.txt");
  const refreshed = randomUUID();
  expect(await invoke("gitStagedChanges", id, refreshed)).toMatchObject({
    head: git(cwd, "rev-parse", "HEAD").trim(),
  });
  expect(await invoke("gitStagedFile", id, refreshed, "staged.txt")).toEqual({
    before: "ステージ済み\n",
    after: "新しい本文\n",
  });
});

test("一覧を開き直すと取得中だった一覧を取り消し、古い要求で本文を開けない", async (context) => {
  const {
    session: { id, cwd },
    invoke,
    git,
  } = await checkout(context, { "staged.txt": "元の本文\n" });
  writeFileSync(join(cwd, "staged.txt"), "ステージされた本文\n");
  git(cwd, "add", "--", "staged.txt");
  const started = deferred<void>();
  const gitRead = gitCli.gitReadLocal;
  let watching = true;
  const hook = vi
    .spyOn(gitCli, "gitReadLocal")
    .mockImplementation((directory, args, options) => {
      const read = gitRead(directory, args, options);
      if (watching && args.includes("diff-index")) {
        watching = false;
        started.resolve();
      }
      return read;
    });
  context.onTestFinished(() => hook.mockRestore());
  const first = randomUUID();
  const obsolete = Promise.resolve(invoke("gitStagedChanges", id, first)).catch(
    (error: unknown) => error,
  );
  await started.promise;
  const second = randomUUID();
  const current = invoke("gitStagedChanges", id, second);
  expect(await obsolete).toMatchObject({ name: "AbortError" });
  expect(await current).toMatchObject({
    renameDetectionUnavailable: false,
    files: [{ path: "staged.txt", oldPath: "staged.txt", status: "M" }],
  });
  expect(await invoke("gitStagedFile", id, first, "staged.txt")).toBeNull();
  expect(await invoke("gitStagedFile", id, second, "staged.txt")).toEqual({
    before: "元の本文\n",
    after: "ステージされた本文\n",
  });
  expect(
    hook.mock.calls.filter(([, args]) => args.includes("--no-renames")),
  ).toHaveLength(0);
});

test("HEAD の照合中に一覧を閉じると取消になり、初回コミット前の一覧を返さない", async (context) => {
  const {
    session: { id },
    invoke,
  } = await checkout(context, { "tracked.txt": "元の本文\n" });
  const started = deferred<void>();
  const gitReadText = gitCli.gitReadLocalText;
  const hook = vi
    .spyOn(gitCli, "gitReadLocalText")
    .mockImplementation((cwd, args, options) => {
      const read = gitReadText(cwd, args, options);
      if (args[0] === "rev-parse" && args.includes("--quiet"))
        started.resolve();
      return read;
    });
  context.onTestFinished(() => hook.mockRestore());
  const request = randomUUID();
  const pending = Promise.resolve(
    invoke("gitStagedChanges", id, request),
  ).catch((error: unknown) => error);
  await started.promise;
  await invoke("gitStagedCancel", id, request);
  expect(await pending).toMatchObject({ name: "AbortError" });
  expect(await invoke("gitStagedFile", id, request, "tracked.txt")).toBeNull();
});

test("壊れたインデックスで改名の有無にかかわらず一覧を取得できなければ失敗を返す", async (context) => {
  const {
    session: { id, cwd },
    invoke,
    git,
  } = await checkout(context, { "tracked.txt": "元の本文\n" });
  const indexPath = git(
    cwd,
    "rev-parse",
    "--path-format=absolute",
    "--git-path",
    "index",
  ).trim();
  const validIndex = readFileSync(indexPath);
  writeFileSync(indexPath, "incomplete");
  const request = randomUUID();
  await expect(invoke("gitStagedChanges", id, request)).rejects.toThrow(
    errorWithMessage(" -M "),
  );
  expect(await invoke("gitStagedFile", id, request, "tracked.txt")).toBeNull();
  expect(readFileSync(indexPath, "utf8")).toBe("incomplete");
  writeFileSync(indexPath, validIndex);
  expect(await invoke("gitStagedChanges", id, randomUUID())).toMatchObject({
    files: [],
  });
});

test.skipIf(process.platform !== "linux")(
  "UTF-8 に変換できないパスを一覧で識別し、別のファイルの本文として開かない",
  async (context) => {
    const {
      session: { id, cwd },
      service: { api },
      invoke,
      git,
    } = await checkout(context, { "base.txt": "元の本文\n" });
    writeFileSync(
      Buffer.concat([Buffer.from(cwd + "/opaque-"), Buffer.from([0xff])]),
      "開けないパス\n",
    );
    writeFileSync(join(cwd, "opaque-\\xff"), "似たパスの本文\n");
    git(cwd, "add", "--all");
    const request = randomUUID();
    expect(await invoke("gitStagedChanges", id, request)).toMatchObject({
      files: [
        { path: "opaque-\\xff", oldPath: "opaque-\\xff", status: "A" },
        {
          path: "",
          oldPath: "",
          status: "A",
          unsupportedLabel: expect.stringContaining("\\xff"),
        },
      ],
    });
    await expect(api.gitStagedFile(id, request, "")).rejects.toThrow(
      errorWithMessage("表示できません"),
    );
    expect(await invoke("gitStagedFile", id, request, "opaque-\\xff")).toEqual({
      before: "",
      after: "似たパスの本文\n",
    });
  },
);
