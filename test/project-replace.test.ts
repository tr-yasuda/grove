import { errorWithMessage } from "./errorWithMessage.ts";
import { execFileSync, spawnSync } from "node:child_process";
import {
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { expect, it } from "vitest";
import type { Service } from "../src/service.ts";
import { replacementSession } from "./fixtures/replacement.ts";

async function searchRows(api: Service["api"], id: string, query: string) {
  const { matches } = await api.searchText(id, query);
  return matches.map(({ path, line, version, identity }) => ({
    path,
    line,
    version,
    identity,
  }));
}

async function preview(service: Service, id: string) {
  const query = "以前";
  return service.api.previewTextReplacement(id, {
    query,
    replacement: "以後",
    rows: await searchRows(service.api, id, query),
  });
}

it("検索で選んだ複数ファイルと行だけをプレビュー後に置換する", async (context) => {
  const {
    service: { api },
    session: { id, cwd },
  } = await replacementSession(context);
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
  const rows = (await searchRows(api, id, query)).filter(
    ({ path, line }) => path === fileB || line === 1,
  );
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

it("置換前後が同じなら前のプレビューを失効させて適用を拒否する", async (context) => {
  const {
    service: { api },
    session: { id, cwd },
  } = await replacementSession(context);
  const path = join(cwd, "same.txt");
  writeFileSync(path, "以前");
  const query = "以前";
  const rows = await searchRows(api, id, query);
  const plan = await api.previewTextReplacement(id, {
    query,
    rows,
    replacement: "以後",
  });
  await expect(
    api.previewTextReplacement(id, { query, rows, replacement: query }),
  ).rejects.toThrow(errorWithMessage("置換前後の文字列が同じ"));
  await expect(api.applyTextReplacement(id, plan.key)).rejects.toThrow(
    errorWithMessage("失効"),
  );
  expect(readFileSync(path, "utf8")).toBe(query);
});

it("選択した行の本文の版やファイル識別子が食い違うと置換を止める", async (context) => {
  const {
    service: { api },
    session: { id, cwd },
  } = await replacementSession(context);
  const path = join(cwd, "rows.txt");
  writeFileSync(path, "以前\n対象外\n以前\n");
  const query = "以前";
  const [first] = await searchRows(api, id, query);
  const current = "以前\n追加の本文\n以前\n";
  writeFileSync(path, current);
  const [latest, last] = await searchRows(api, id, query);
  const request = { query, replacement: "" };
  for (const rows of [
    [first, last],
    [{ ...last, version: first.version }],
    [latest, { ...last, version: first.version }],
    [latest, { ...last, identity: first.identity }],
    [latest, { ...last, line: 2 }],
  ]) {
    await expect(
      api.previewTextReplacement(id, { ...request, rows }),
    ).rejects.toThrow(errorWithMessage("検索し直してください"));
  }
  expect(readFileSync(path, "utf8")).toBe(current);
  expect(await api.textReplacementStatus(id)).toBeUndefined();
  const preview = await api.previewTextReplacement(id, {
    ...request,
    rows: [last],
  });
  expect(preview.files).toEqual([
    {
      path: "rows.txt",
      changes: [{ line: 3, before: "以前", after: "", count: 1 }],
    },
  ]);
  await api.applyTextReplacement(id, preview.key);
  expect(readFileSync(path, "utf8")).toBe("以前\n追加の本文\n\n");
});

it("プレビュー後に Git の除外対象になったファイルには置換を書き込まない", async (context) => {
  const {
    service: { api },
    session: { id, cwd },
  } = await replacementSession(context);
  const query = "以前";
  const earlier = join(cwd, "a.txt");
  const excluded = join(cwd, "excluded.txt");
  writeFileSync(earlier, "以前\n");
  writeFileSync(excluded, "以前\n");
  const rows = await searchRows(api, id, query);
  const request = { query, replacement: "以後", rows };
  const { key } = await api.previewTextReplacement(id, request);
  writeFileSync(join(cwd, ".gitignore"), "excluded.txt\n");
  expect((await searchRows(api, id, query)).map(({ path }) => path)).toEqual([
    "a.txt",
  ]);
  await expect(api.applyTextReplacement(id, key)).rejects.toThrow(
    errorWithMessage(/excluded\.txt/),
  );
  await expect(api.previewTextReplacement(id, request)).rejects.toThrow(
    errorWithMessage(/excluded\.txt/),
  );
  expect(readFileSync(earlier, "utf8")).toBe("以前\n");
  expect(readFileSync(excluded, "utf8")).toBe("以前\n");
  expect(await api.textReplacementStatus(id)).toBeUndefined();
});

it("長い行の抜粋で両端の絵文字を保ち、省略した一致も置換する", async (context) => {
  const {
    service: { api },
    session: { id, cwd },
  } = await replacementSession(context);
  const name = "long.txt";
  const path = join(cwd, name);
  const left = "左".repeat(71);
  const right = "右".repeat(948);
  const nearby = "近".repeat(72);
  const beginning = "先".repeat(1021);
  writeFileSync(
    path,
    `頭🚀${left}以前${right}🧪末尾の以前\n以前${beginning}🐈末尾\n頭${nearby}以前\n`,
  );
  const query = "以前";
  const plan = await api.previewTextReplacement(id, {
    query,
    replacement: "以後",
    rows: await searchRows(api, id, query),
  });
  expect(plan.files).toEqual([
    {
      path: name,
      changes: [
        {
          line: 1,
          before: `…🚀${left}以前${right}🧪…`,
          after: `…🚀${left}以後${right}🧪…`,
          count: 2,
          excerpt: true,
        },
        {
          line: 2,
          before: `以前${beginning}🐈…`,
          after: `以後${beginning}🐈…`,
          count: 1,
          excerpt: true,
        },
        {
          line: 3,
          before: `…${nearby}以前`,
          after: `…${nearby}以後`,
          count: 1,
          excerpt: true,
        },
      ],
    },
  ]);
  await api.applyTextReplacement(id, plan.key);
  expect(readFileSync(path, "utf8")).toBe(
    `頭🚀${left}以後${right}🧪末尾の以後\n以後${beginning}🐈末尾\n頭${nearby}以後\n`,
  );
});

const previewTail = `${"a".repeat(1022)}端`;
const truncatedTail = `${"a".repeat(1022)}…`;

it.for([
  {
    label: "置換前後とも",
    query: "x",
    replacement: "y",
    before: previewTail,
    after: previewTail,
    excerpt: {},
  },
  {
    label: "置換前だけ",
    query: "x",
    replacement: "y!",
    before: previewTail,
    after: truncatedTail,
    excerpt: { excerpt: true },
  },
  {
    label: "置換後だけ",
    query: "x!",
    replacement: "y",
    before: truncatedTail,
    after: previewTail,
    excerpt: { excerpt: true },
  },
])(
  "$label 上限に収まる行は、上限を超えた側だけを省略する",
  async ({ query, replacement, before, after, excerpt }, context) => {
    const {
      service: { api },
      session: { id, cwd },
    } = await replacementSession(context);
    const name = "near-limit.txt";
    writeFileSync(join(cwd, name), `${query}${previewTail}\n`);
    const plan = await api.previewTextReplacement(id, {
      query,
      replacement,
      rows: await searchRows(api, id, query),
    });
    expect(plan.files).toEqual([
      {
        path: name,
        changes: [
          {
            line: 1,
            before: `${query}${before}`,
            after: `${replacement}${after}`,
            count: 1,
            ...excerpt,
          },
        ],
      },
    ]);
  },
);

it("置換後のファイルは UTF-8 で 8 MiB までプレビューできる", async (context) => {
  const {
    service: { api },
    session: { id, cwd },
  } = await replacementSession(context);
  const query = "x";
  const name = "limit.txt";
  const path = join(cwd, name);
  const original = `x\n${"a".repeat(8 * 1024 * 1024 - 4)}`;
  writeFileSync(path, original);
  const rows = await searchRows(api, id, query);
  await expect(
    api.previewTextReplacement(id, { query, replacement: "界", rows }),
  ).resolves.toMatchObject({
    files: [
      {
        path: name,
        changes: [{ line: 1, before: "x", after: "界", count: 1 }],
      },
    ],
  });
  await expect(
    api.previewTextReplacement(id, { query, replacement: "界a", rows }),
  ).rejects.toThrow(errorWithMessage(/8 MiB/));
  expect(readFileSync(path, "utf8") === original).toBe(true);
  expect(await api.textReplacementStatus(id)).toBeUndefined();
});

it("複数ファイルの置換前後の合計が 32 MiB を超えたら選択を減らす", async (context) => {
  const {
    service: { api },
    session: { id, cwd },
  } = await replacementSession(context);
  const query = "x";
  const original = `x\n${"a".repeat(8 * 1024 * 1024 - 2)}`;
  for (const name of ["a.txt", "b.txt"])
    writeFileSync(join(cwd, name), original);
  writeFileSync(join(cwd, "c.txt"), "x\n");
  const rows = await searchRows(api, id, query);
  const request = { query, replacement: "y" };
  expect(rows.map(({ path }) => path)).toEqual(["a.txt", "b.txt", "c.txt"]);
  await expect(
    api.previewTextReplacement(id, { ...request, rows }),
  ).rejects.toThrow(errorWithMessage(/32 MiB/));
  await expect(
    api.previewTextReplacement(id, { ...request, rows: rows.slice(0, 2) }),
  ).resolves.toMatchObject({ files: [{ path: "a.txt" }, { path: "b.txt" }] });
  expect(readFileSync(join(cwd, "c.txt"), "utf8")).toBe("x\n");
  expect(await api.textReplacementStatus(id)).toBeUndefined();
});

it("復元の保存に失敗した場合は置換後の本文を保ち、障害を解除すれば同じ本文を復元できる", async (context) => {
  const {
    service,
    session: { id, cwd },
  } = await replacementSession(context);
  const { api, store } = service;
  const path = join(cwd, "chapter.txt");
  writeFileSync(path, "以前\n");
  const { key } = await preview(service, id);
  const applied = await api.applyTextReplacement(id, key);
  const restoreKey = applied.files[0]?.restoreKey;
  if (!restoreKey) throw Error("復元するファイルが見つかりません。");
  store.db
    .exec(`CREATE TRIGGER fail_restore BEFORE UPDATE OF restored ON replacement_files
    BEGIN SELECT RAISE(ABORT, '復元の障害注入'); END;`);
  expect(await api.restoreTextReplacement(id, key, restoreKey)).toMatchObject({
    stopped: "chapter.txt",
    files: [{ path: "chapter.txt", state: "applied", restoreKey }],
  });
  expect(readFileSync(path, "utf8")).toBe("以後\n");
  store.db.exec("DROP TRIGGER fail_restore");
  const restored = await api.restoreTextReplacement(id, key, restoreKey);
  expect(restored.stopped).toBeUndefined();
  expect(restored.files).toMatchObject([
    { path: "chapter.txt", state: "restored" },
  ]);
  expect(readFileSync(path, "utf8")).toBe("以前\n");
});

it("途中で書き込めなくなって再起動しても反映したファイルだけを明示的に復元する", async (context) => {
  const {
    service,
    session: { id, cwd },
    restart,
  } = await replacementSession(context);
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
  await expect(api.applyTextReplacement(id, key)).rejects.toThrow(
    errorWithMessage(/失効/),
  );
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
    errorWithMessage(/変わり/),
  );
});

it("別セッションの承認、同じ本文で置き換えられたファイル、外部へのリンクに書き込まない", async (context) => {
  const {
    service,
    session: { id, cwd },
    repo,
    root,
  } = await replacementSession(context);
  const other = await service.api.create(repo, "別セッション");
  const before = "以前\n";
  const a = join(cwd, "a.txt");
  const b = join(cwd, "b.txt");
  writeFileSync(a, before);
  writeFileSync(b, before);
  writeFileSync(join(other.cwd, "a.txt"), before);
  const request = {
    query: "以前",
    replacement: "以後",
    rows: await searchRows(service.api, id, "以前"),
  };
  const first = await service.api.previewTextReplacement(id, request);
  await expect(
    service.api.applyTextReplacement(other.id, first.key),
  ).rejects.toThrow(errorWithMessage(/失効/));

  const sameContent = join(cwd, "other-inode");
  writeFileSync(sameContent, before);
  renameSync(sameContent, b);
  await expect(service.api.applyTextReplacement(id, first.key)).rejects.toThrow(
    errorWithMessage(/b\.txt/),
  );
  await expect(service.api.previewTextReplacement(id, request)).rejects.toThrow(
    errorWithMessage("b.txt"),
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
  ).rejects.toThrow(errorWithMessage(/通常ファイル/));
  expect(readFileSync(outside, "utf8")).toBe(before);
  expect(readFileSync(a, "utf8")).toBe(before);
});

it("置換が1件も反映されなければ前のバッチを復元できる", async (context) => {
  const {
    service,
    session: { id, cwd },
    restart,
  } = await replacementSession(context);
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
    } = await replacementSession(context);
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
    ).rejects.toThrow(errorWithMessage(/変わり/));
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
      } = await replacementSession(context);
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
    } = await replacementSession(context);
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
      } = await replacementSession(context);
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
  } = await replacementSession(context);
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
  ).rejects.toThrow(errorWithMessage(/失効/));
  expect(readFileSync(join(cwd, "target.txt"), "utf8")).toBe("以前\n");
});

it("作業ツリーを移動したあとも退避した本文を現在のファイルを読まずに取得できる", async (context) => {
  const {
    service,
    session: { id, cwd },
  } = await replacementSession(context);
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
  } = await replacementSession(context);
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
