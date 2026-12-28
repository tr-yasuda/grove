import { execFileSync, spawnSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { expect, it, vi, type TestContext } from "vitest";
import { Service } from "../src/service.ts";
import { testGitIdentity } from "./fixtures/gitIdentity.ts";

async function checkout({ onTestFinished }: TestContext) {
  const root = mkdtempSync(join(tmpdir(), "grove-replace-"));
  const repo = join(root, "repo");
  mkdirSync(repo);
  vi.stubEnv("ADE_WORKTREES", join(root, "trees"));
  vi.stubEnv("GIT_CONFIG_GLOBAL", "/dev/null");
  const database = join(root, "sessions.db");
  let service = new Service(database, () => {});
  async function close() {
    await service.shutdown();
    service.store.db.close();
  }
  onTestFinished(async () => {
    await close();
    vi.unstubAllEnvs();
    rmSync(root, { force: true, recursive: true });
  });
  const git = (...args: string[]) => execFileSync("git", args, { cwd: repo });
  git("init", "-q");
  writeFileSync(join(repo, "registered.txt"), "ready\n");
  git("add", ".");
  git(...testGitIdentity, "commit", "-qm", "base");
  const session = await service.api.create(repo, "置換");
  return {
    service,
    session,
    root,
    repo,
    database,
    restart: async () => {
      await close();
      service = new Service(database, () => {});
      return service.api;
    },
  };
}

async function preview(service: Service, id: string) {
  const { matches } = await service.api.searchText(id, "以前");
  return service.api.previewTextReplacement(id, {
    query: "以前",
    replacement: "以後",
    rows: matches.map(({ path, line, version, identity }) => ({
      path,
      line,
      version,
      identity,
    })),
  });
}

it("検索で選んだ複数ファイルと行だけをプレビュー後に置換する", async (context) => {
  const {
    service: { api },
    session: { id, cwd },
  } = await checkout(context);
  const fileA = "一致 [1] $台帳.txt";
  const fileB = "another.txt";
  const originalA = "\uFEFF🚀 明細.[4] 明細.[4]\r\n対象外 明細.[4]\r末尾\n";
  const originalB = "開始\n明細.[4]";
  writeFileSync(join(cwd, fileA), originalA, { mode: 0o755 });
  writeFileSync(join(cwd, fileB), originalB);
  const git = (...args: string[]) => execFileSync("git", args, { cwd });
  git("add", "--", fileA);
  const index = git("diff", "--cached", "--binary");

  const query = "明細.[4]";
  const replacement = "新$&";
  const { matches } = await api.searchText(id, query);
  const rows = matches
    .filter(({ path, line }) => path === fileB || line === 1)
    .map(({ path, line, version, identity }) => ({
      path,
      line,
      version,
      identity,
    }));
  const preview = await api.previewTextReplacement(id, {
    query,
    replacement,
    rows,
  });
  expect(preview.files).toEqual(
    expect.arrayContaining([
      {
        path: fileA,
        changes: [
          {
            line: 1,
            before: "🚀 明細.[4] 明細.[4]",
            after: "🚀 新$& 新$&",
            count: 2,
          },
        ],
      },
      {
        path: fileB,
        changes: [{ line: 2, before: "明細.[4]", after: "新$&", count: 1 }],
      },
    ]),
  );
  expect(readFileSync(join(cwd, fileA), "utf8")).toBe(originalA);
  expect(readFileSync(join(cwd, fileB), "utf8")).toBe(originalB);

  const result = await api.applyTextReplacement(id, preview.key);
  expect(result.files).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ path: fileA, state: "applied" }),
      expect.objectContaining({ path: fileB, state: "applied" }),
    ]),
  );
  expect(readFileSync(join(cwd, fileA), "utf8")).toBe(
    "\uFEFF🚀 新$& 新$&\r\n対象外 明細.[4]\r末尾\n",
  );
  expect(readFileSync(join(cwd, fileB), "utf8")).toBe("開始\n新$&");
  expect(git("diff", "--cached", "--binary")).toEqual(index);
});

it("途中で書き込めなくなって再起動しても反映したファイルだけを明示的に復元する", async (context) => {
  const {
    service,
    session: { id, cwd },
    restart,
  } = await checkout(context);
  const first = join(cwd, "a.txt");
  const second = join(cwd, "b.txt");
  writeFileSync(first, "以前\n");
  writeFileSync(second, "以前\n");
  service.store.db.exec(`CREATE TRIGGER fail_second_replacement
    BEFORE UPDATE OF applied ON replacement_files WHEN NEW.path='b.txt'
    BEGIN SELECT RAISE(ABORT, 'simulated storage failure'); END;`);
  const { key } = await preview(service, id);
  expect(await service.api.applyTextReplacement(id, key)).toMatchObject({
    stopped: "b.txt",
    files: [
      { path: "a.txt", state: "applied" },
      { path: "b.txt", state: "unchanged" },
    ],
  });
  const api = await restart();
  await expect(api.applyTextReplacement(id, key)).rejects.toThrow(/失効/);
  const status = await api.textReplacementStatus(id);
  const restoreKey = status?.files[0]?.restoreKey;
  expect(restoreKey).toBeTypeOf("string");
  if (!restoreKey) throw Error("復元するファイルが見つかりません");
  expect(await api.restoreTextReplacement(id, key, restoreKey)).toMatchObject({
    files: [
      { path: "a.txt", state: "restored" },
      { path: "b.txt", state: "unchanged" },
    ],
  });
  expect(readFileSync(first, "utf8")).toBe("以前\n");
  expect(readFileSync(second, "utf8")).toBe("以前\n");
  await expect(api.restoreTextReplacement(id, key, restoreKey)).rejects.toThrow(
    /変わり/,
  );
});

it("別セッションの承認、同じ本文で置き換えられたファイル、外部へのリンクに書き込まない", async (context) => {
  const {
    service,
    session: { id, cwd },
    repo,
    root,
  } = await checkout(context);
  const other = await service.api.create(repo, "別セッション");
  const before = "以前\n";
  const a = join(cwd, "a.txt");
  const b = join(cwd, "b.txt");
  writeFileSync(a, before);
  writeFileSync(b, before);
  writeFileSync(join(other.cwd, "a.txt"), before);
  const first = await preview(service, id);
  await expect(
    service.api.applyTextReplacement(other.id, first.key),
  ).rejects.toThrow(/失効/);

  const sameContent = join(cwd, "other-inode");
  writeFileSync(sameContent, before);
  renameSync(sameContent, b);
  await expect(service.api.applyTextReplacement(id, first.key)).rejects.toThrow(
    /b\.txt/,
  );
  expect(readFileSync(a, "utf8")).toBe(before);
  expect(readFileSync(b, "utf8")).toBe(before);
  expect(readFileSync(join(other.cwd, "a.txt"), "utf8")).toBe(before);
  expect(await service.api.textReplacementStatus(id)).toBeUndefined();

  const planned = await preview(service, id);
  const outside = join(root, "outside.txt");
  writeFileSync(outside, before);
  rmSync(b);
  symlinkSync(outside, b);
  await expect(
    service.api.applyTextReplacement(id, planned.key),
  ).rejects.toThrow(/通常ファイル/);
  expect(readFileSync(outside, "utf8")).toBe(before);
  expect(readFileSync(a, "utf8")).toBe(before);
});

it("置換が1件も反映されなければ前のバッチを復元できる", async (context) => {
  const {
    service,
    session: { id, cwd },
    restart,
  } = await checkout(context);
  const earlier = join(cwd, "earlier.txt");
  writeFileSync(earlier, "以前\n");
  const first = await preview(service, id);
  const receipt = await service.api.applyTextReplacement(id, first.key);
  const restoreKey = receipt.files[0]?.restoreKey;
  expect(restoreKey).toBeTypeOf("string");

  const later = join(cwd, "later.txt");
  writeFileSync(later, "以前\n");
  service.store.db.exec(`CREATE TRIGGER fail_later_replacement
    BEFORE UPDATE OF applied ON replacement_files WHEN NEW.path='later.txt'
    BEGIN SELECT RAISE(ABORT, 'simulated storage failure'); END;`);
  const next = await preview(service, id);
  expect(await service.api.applyTextReplacement(id, next.key)).toMatchObject({
    stopped: "later.txt",
    files: [{ path: "later.txt", state: "unchanged" }],
  });
  const api = await restart();
  expect(await api.textReplacementStatus(id)).toMatchObject({
    key: next.key,
    previous: { key: first.key, files: [{ path: "earlier.txt", restoreKey }] },
  });
  if (!restoreKey) throw Error("復元するファイルが見つかりません");
  await api.restoreTextReplacement(id, first.key, restoreKey);
  expect(readFileSync(earlier, "utf8")).toBe("以前\n");
  expect(readFileSync(later, "utf8")).toBe("以前\n");
});

it.skipIf(process.platform !== "linux")(
  "置換後にファイルの拡張属性が追加された場合は復元しない",
  async (context) => {
    const {
      service,
      session: { id, cwd },
    } = await checkout(context);
    const path = join(cwd, "record.txt");
    writeFileSync(path, "以前\n");
    const plan = await preview(service, id);
    const result = await service.api.applyTextReplacement(id, plan.key);
    const restoreKey = result.files[0]?.restoreKey;
    if (!restoreKey) throw Error("復元するファイルが見つかりません");
    execFileSync("python3", [
      "-c",
      "import os,sys;os.setxattr(sys.argv[1], 'user.grove_test', b'saved')",
      path,
    ]);
    await expect(
      service.api.restoreTextReplacement(id, plan.key, restoreKey),
    ).rejects.toThrow(/変わり/);
    expect(readFileSync(path, "utf8")).toBe("以後\n");
    expect(
      execFileSync(
        "python3",
        [
          "-c",
          "import os,sys;sys.stdout.buffer.write(os.getxattr(sys.argv[1], 'user.grove_test'))",
          path,
        ],
        { encoding: "utf8" },
      ),
    ).toBe("saved");
  },
);

for (const fault of ["before", "after"] as const) {
  it.skipIf(process.platform !== "linux")(
    `rename の ${fault === "before" ? "直前" : "直後"}で強制終了しても一時ファイルを Git に含めない`,
    async (context) => {
      const {
        session: { id, cwd },
        database,
        restart,
      } = await checkout(context);
      const first = join(cwd, "a.txt");
      const second = join(cwd, "b.txt");
      writeFileSync(first, "以前\n");
      writeFileSync(second, "以前\n");
      const child = spawnSync(
        process.execPath,
        [join(import.meta.dirname, "fixtures/replace-crash.ts"), database, id],
        {
          encoding: "utf8",
          env: {
            ...process.env,
            GROVE_REPLACEMENT_FAULT_MODE: fault,
            GROVE_REPLACEMENT_FAULT_FILE: "b.txt",
          },
        },
      );
      expect(child.signal, child.stderr).toBe("SIGKILL");
      expect(readFileSync(first, "utf8")).toBe("以後\n");
      expect(readFileSync(second, "utf8")).toBe(
        fault === "before" ? "以前\n" : "以後\n",
      );
      expect(
        readdirSync(dirname(cwd)).some((path) =>
          path.startsWith(".grove-replace-"),
        ),
      ).toBe(true);
      const api = await restart();
      const snapshot = await api.inspect(id);
      expect(snapshot.files).toEqual(["a.txt", "b.txt", "registered.txt"]);
      const status = await api.textReplacementStatus(id);
      expect(status?.files).toMatchObject([
        { path: "a.txt", state: "applied" },
        fault === "before"
          ? { path: "b.txt", state: "unchanged" }
          : { path: "b.txt", state: "applied", durabilityUnconfirmed: true },
      ]);
      expect(status?.files[0]?.restoreKey).toBeTypeOf("string");
      expect(status?.files[1]?.restoreKey).toBeUndefined();
      const backupKey = status?.files[1]?.backupKey;
      const backup =
        status && backupKey
          ? await api.readTextReplacementBackup(id, status.key, backupKey)
          : undefined;
      expect(backup).toEqual(
        fault === "after"
          ? { path: "b.txt", before: "以前\n", current: "以後\n" }
          : undefined,
      );
      expect(
        readdirSync(dirname(cwd)).some((path) =>
          path.startsWith(".grove-replace-"),
        ),
      ).toBe(false);
    },
  );
}

it.skipIf(process.platform !== "linux")(
  "rename 後の同期失敗を再起動後にも報告する",
  async (context) => {
    const {
      session: { id, cwd },
      database,
      restart,
    } = await checkout(context);
    const path = join(cwd, "one.txt");
    writeFileSync(path, "以前\n");
    const child = spawnSync(
      process.execPath,
      [join(import.meta.dirname, "fixtures/replace-crash.ts"), database, id],
      {
        encoding: "utf8",
        env: {
          ...process.env,
          GROVE_REPLACEMENT_FAULT_MODE: "sync",
          GROVE_REPLACEMENT_FAULT_DIRECTORY: cwd,
        },
      },
    );
    expect(child.status, child.stderr).toBe(0);
    expect(readFileSync(path, "utf8")).toBe("以後\n");
    const api = await restart();
    expect(await api.textReplacementStatus(id)).toMatchObject({
      stopped: "one.txt",
      files: [
        { path: "one.txt", state: "applied", durabilityUnconfirmed: true },
      ],
    });
  },
);

for (const fault of ["restore-mkdir", "restore-open"] as const) {
  it.skipIf(process.platform !== "linux")(
    `復元用${fault === "restore-mkdir" ? "ディレクトリー" : "ファイル"}の作成直後に停止しても復元をやり直せる`,
    async (context) => {
      const {
        service,
        session: { id, cwd },
        database,
        restart,
      } = await checkout(context);
      const path = join(cwd, "one.txt");
      writeFileSync(path, "以前\n");
      const { key } = await preview(service, id);
      const result = await service.api.applyTextReplacement(id, key);
      const restoreKey = result.files[0]?.restoreKey;
      if (!restoreKey) throw Error("復元するファイルが見つかりません");
      const child = spawnSync(
        process.execPath,
        [join(import.meta.dirname, "fixtures/replace-crash.ts"), database, id],
        {
          encoding: "utf8",
          env: { ...process.env, GROVE_REPLACEMENT_FAULT_MODE: fault },
        },
      );
      expect(child.signal, child.stderr).toBe("SIGKILL");
      expect(readFileSync(path, "utf8")).toBe("以後\n");
      const api = await restart();
      await expect(
        api.restoreTextReplacement(id, key, restoreKey),
      ).resolves.toMatchObject({
        files: [{ path: "one.txt", state: "restored" }],
      });
      expect(readFileSync(path, "utf8")).toBe("以前\n");
    },
  );
}

it("戻る操作は指定したプレビューだけを失効させる", async (context) => {
  const {
    service,
    session: { id, cwd },
  } = await checkout(context);
  writeFileSync(join(cwd, "target.txt"), "以前\n");
  const older = await preview(service, id);
  const newer = await preview(service, id);
  service.api.cancelTextReplacementPreview(id, older.key);
  await expect(
    service.api.applyTextReplacement(id, newer.key),
  ).resolves.toMatchObject({
    files: [{ path: "target.txt", state: "applied" }],
  });

  writeFileSync(join(cwd, "target.txt"), "以前\n");
  const cancelled = await preview(service, id);
  service.api.cancelTextReplacementPreview(id, cancelled.key);
  await expect(
    service.api.applyTextReplacement(id, cancelled.key),
  ).rejects.toThrow(/失効/);
  expect(readFileSync(join(cwd, "target.txt"), "utf8")).toBe("以前\n");
});

it("長い行の表示を制限しても行全体の一致箇所を置換する", async (context) => {
  const {
    service,
    session: { id, cwd },
  } = await checkout(context);
  const name = "dense.txt";
  const path = join(cwd, name);
  const count = 1024 * 1024;
  writeFileSync(path, "x".repeat(count) + "\r\n終わり");
  const { matches } = await service.api.searchText(id, "x");
  const plan = await service.api.previewTextReplacement(id, {
    query: "x",
    replacement: "y",
    rows: matches.map(({ path, line, version, identity }) => ({
      path,
      line,
      version,
      identity,
    })),
  });
  const [change] = plan.files[0].changes;
  expect(change).toMatchObject({ line: 1, count, excerpt: true });
  expect(change.before.length).toBeLessThan(1100);
  expect(change.after.length).toBeLessThan(1100);
  await service.api.applyTextReplacement(id, plan.key);
  expect(readFileSync(path, "utf8")).toBe("y".repeat(count) + "\r\n終わり");
});

it("作業ツリーを移動したあとも退避した本文を現在のファイルを読まずに取得できる", async (context) => {
  const {
    service,
    session: { id, cwd },
  } = await checkout(context);
  writeFileSync(join(cwd, "target.txt"), "以前\n");
  const plan = await preview(service, id);
  await service.api.applyTextReplacement(id, plan.key);
  renameSync(cwd, cwd + "-moved");
  const result = await service.api.textReplacementStatus(id);
  const backupKey = result?.files[0].backupKey;
  expect(result?.files[0].state).toBe("unavailable");
  if (!backupKey) throw Error("退避内容が見つかりません");
  await expect(
    service.api.readTextReplacementBackup(id, plan.key, backupKey),
  ).resolves.toEqual({
    path: "target.txt",
    before: "以前\n",
    current: undefined,
  });
});

it("改名で離れたすべての箇所を見せ、未変更の依存先が変わったら一件も書き込まない", async (context) => {
  const {
    service: { api },
    session: { id, cwd },
  } = await checkout(context);
  const path = "source.ts";
  const dependency = "dependency.ts";
  const original = `\uFEFFconst oldName = 1; /* ${" ".repeat(1100)} */ oldName;\r\n`;
  writeFileSync(join(cwd, path), original);
  writeFileSync(join(cwd, dependency), "export {};\n");
  writeFileSync(join(cwd, "tsconfig.json"), "{}");
  const [inventory, config, source, related] = await Promise.all([
    api.symbolRenameInventory(id),
    api.readSymbolConfig(id, "tsconfig.json"),
    api.readSymbolSource(id, path),
    api.readSymbolSource(id, dependency),
  ]);
  if (
    config.status !== "file" ||
    source.status !== "file" ||
    related.status !== "file"
  )
    throw Error("改名の対象と設定を読み込めませんでした。");
  const edits = [...original.matchAll(/oldName/g)].map(({ index }) => ({
    start: index,
    before: "oldName",
    after: "newName",
  }));
  const input = {
    inventory: inventory.version,
    configs: [{ path: "tsconfig.json", version: config.version }],
    sources: [
      { path, version: source.version },
      { path: dependency, version: related.version },
    ],
    files: [{ path, edits }],
  };
  const plan = await api.previewSymbolRename(id, input);
  expect(plan.files).toMatchObject([
    {
      path,
      changes: [
        {
          line: 1,
          column: edits[0].start + 1,
          before: expect.stringContaining("const oldName"),
          after: expect.stringContaining("const newName"),
          count: 1,
        },
        {
          line: 1,
          column: edits[1].start + 1,
          before: expect.stringContaining("*/ oldName;"),
          after: expect.stringContaining("*/ newName;"),
          count: 1,
        },
      ],
    },
  ]);
  writeFileSync(join(cwd, dependency), "export const later = 2;\n");
  expect(await api.applySymbolRename(id, plan.key)).toEqual({
    status: "stale",
  });
  expect(readFileSync(join(cwd, path), "utf8")).toBe(original);
  expect(await api.textReplacementStatus(id)).toBeUndefined();

  const current = await api.readSymbolSource(id, dependency);
  if (current.status !== "file") throw Error("依存先を読み込めませんでした。");
  const refreshed = await api.previewSymbolRename(id, {
    ...input,
    sources: [
      { path, version: source.version },
      { path: dependency, version: current.version },
    ],
  });
  const receipt = await api.applySymbolRename(id, refreshed.key);
  if (receipt.status !== "recorded" || !receipt.result.files[0].restoreKey)
    throw Error("改名結果を復元記録で確認できません。");
  expect(receipt.result.files[0]).toMatchObject({ path, state: "applied" });
  expect(readFileSync(join(cwd, path), "utf8")).toBe(
    original.replaceAll("oldName", "newName"),
  );
  await api.restoreTextReplacement(
    id,
    refreshed.key,
    receipt.result.files[0].restoreKey,
  );
  expect(readFileSync(join(cwd, path), "utf8")).toBe(original);

  const restored = await api.readSymbolSource(id, path);
  if (restored.status !== "file")
    throw Error("復元したファイルを読み込めませんでした。");
  const beforeMove = await api.previewSymbolRename(id, {
    ...input,
    sources: [
      { path, version: restored.version },
      { path: dependency, version: current.version },
    ],
  });
  renameSync(cwd, cwd + "-moved");
  expect(await api.applySymbolRename(id, beforeMove.key)).toEqual({
    status: "notStarted",
  });
  expect(readFileSync(join(cwd + "-moved", path), "utf8")).toBe(original);
  expect((await api.textReplacementStatus(id))?.key).toBe(refreshed.key);
  renameSync(cwd + "-moved", cwd);
  expect(await api.applySymbolRename(id, beforeMove.key)).toEqual({
    status: "stale",
  });
});
