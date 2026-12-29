import { execFileSync } from "node:child_process";
import {
  link,
  mkdir,
  mkdtemp,
  rename,
  rm,
  symlink,
  unlink,
  writeFile,
} from "node:fs/promises";
import * as fsPromises from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { expect, it, vi } from "vitest";
import * as gitFiles from "../src/modules/git/files.ts";
import { withWorktreeLock } from "../src/modules/git/serialize.ts";
import { deferred } from "./deferred.ts";
import { dispatchDesktopRequest } from "../src/platform/desktopRequests.ts";
import { Service } from "../src/service.ts";
import { testGitIdentity } from "./fixtures/gitIdentity.ts";

vi.mock("node:fs/promises", async (importOriginal) => {
  const fs = await importOriginal<typeof fsPromises>();
  return { ...fs, open: vi.fn(fs.open) };
});

const roots = ["billing/sql", "orders/sql"];
const migration = "billing/sql/V2__add_invoices.sql";
const requestId = "bb5b80b9-eedd-46b7-a3af-1a742720f405";

function git(cwd: string, ...args: string[]) {
  return execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
}

async function put(cwd: string, path: string, content: string) {
  await mkdir(dirname(join(cwd, path)), { recursive: true });
  await writeFile(join(cwd, path), content);
}

async function fixture(
  run: (options: {
    cwd: string;
    repo: string;
    scratch: string;
    service: Service;
    session: string;
    compare: (
      override?: { base?: string; roots?: string[] },
      id?: string,
    ) => Promise<unknown>;
  }) => Promise<void>,
) {
  const scratch = await mkdtemp(join(tmpdir(), "grove-flyway-review-"));
  const repo = join(scratch, "repo");
  vi.stubEnv("ADE_WORKTREES", join(scratch, "trees"));
  const service = new Service(":memory:", () => {});
  try {
    await put(repo, migration, "select 1;\n");
    await put(repo, "billing/sql/V11__remove.sql", "select 11;\n");
    await put(repo, "orders/sql/R__order_totals.sql", "select 4;\n");
    await put(repo, "orders/sql/a1-reference.md", "Orders migrations\n");
    await put(repo, "orders/sql/V1__notes.md", "Order migration notes\n");
    git(repo, "init", "-qb", "main", "--template=");
    git(repo, "add", ".");
    git(repo, ...testGitIdentity, "commit", "-qm", "Base migrations");
    const base = git(repo, "rev-parse", "HEAD");
    const { id, cwd } = await service.api.create(
      repo,
      "SQL マイグレーションのレビュー",
    );
    const handlers = {
      ...service.api,
      flushDraftStorage: () => {},
      reloadRenderer: async () => {},
      setDialogLanguage: () => {},
      pluginCatalog: async () => "[]",
      choose: async () => undefined,
      terminal: async () => {},
      input: () => {},
      terminalDrained: () => {},
    };
    await run({
      cwd,
      repo,
      scratch,
      service,
      session: id,
      compare: (override = {}, session = id) =>
        dispatchDesktopRequest(handlers, "compareFlywayMigrations", [
          session,
          { base, roots, ...override },
          requestId,
        ]),
    });
  } finally {
    await service.shutdown();
    service.store.db.close();
    vi.unstubAllEnvs();
    await rm(scratch, { recursive: true, force: true });
  }
}

it("比較元と保存済み作業ツリーの SQL 本文をレビューできる", async () => {
  await fixture(async ({ cwd, repo, compare }) => {
    await put(cwd, migration, "select 2;\n");
    const head = git(cwd, "rev-parse", "HEAD");
    expect(await compare()).toEqual({
      kind: "compared",
      changes: [
        {
          migration: { kind: "versioned", version: "2" },
          status: "modified",
          before: {
            description: "add invoices",
            sql: { path: migration, text: "select 1;\n" },
          },
          after: {
            description: "add invoices",
            sql: { path: migration, text: "select 2;\n" },
          },
          sqlChanged: true,
          configChanged: false,
        },
      ],
      collisions: [],
    });
    expect(git(cwd, "rev-parse", "HEAD")).toBe(head);
    expect(git(cwd, "diff", "--cached")).toBe("");
    expect(git(repo, "status", "--porcelain")).toBe("");
  });
});

it("複数ルートを重複なく比較し、版の数値順、改名、追加、削除と設定だけの変更を表示する", async () => {
  await fixture(async ({ cwd, compare }) => {
    await rename(
      join(cwd, migration),
      join(cwd, "orders/sql/V002.0__create_invoices.SQL"),
    );
    await put(cwd, "orders/sql/V10__create_receipts.sql", "select 10;\n");
    await put(
      cwd,
      "orders/sql/R__order_totals.sql.conf",
      "executeInTransaction=false\n",
    );
    await unlink(join(cwd, "billing/sql/V11__remove.sql"));
    await put(cwd, "orders/sql/R__invoice_totals.sql", "select 5;\n");
    await put(cwd, "billing/sql/V1.01.01__before_2.sql", "select 1;\n");
    const result = await compare({
      roots: ["orders/sql", ...roots, "billing"],
    });
    expect(result).toEqual({
      kind: "compared",
      changes: [
        {
          migration: { kind: "versioned", version: "1.1.1" },
          status: "added",
          after: {
            description: "before 2",
            sql: {
              path: "billing/sql/V1.01.01__before_2.sql",
              text: "select 1;\n",
            },
          },
        },
        {
          migration: { kind: "versioned", version: "2" },
          status: "renamed",
          sqlChanged: false,
          configChanged: false,
          before: {
            description: "add invoices",
            sql: { path: migration, text: "select 1;\n" },
          },
          after: {
            description: "create invoices",
            sql: {
              path: "orders/sql/V002.0__create_invoices.SQL",
              text: "select 1;\n",
            },
          },
        },
        {
          migration: { kind: "versioned", version: "10" },
          status: "added",
          after: {
            description: "create receipts",
            sql: {
              path: "orders/sql/V10__create_receipts.sql",
              text: "select 10;\n",
            },
          },
        },
        {
          migration: { kind: "versioned", version: "11" },
          status: "removed",
          before: {
            description: "remove",
            sql: { path: "billing/sql/V11__remove.sql", text: "select 11;\n" },
          },
        },
        {
          migration: { kind: "repeatable", description: "invoice totals" },
          status: "added",
          after: {
            description: "invoice totals",
            sql: {
              path: "orders/sql/R__invoice_totals.sql",
              text: "select 5;\n",
            },
          },
        },
        {
          migration: { kind: "repeatable", description: "order totals" },
          status: "modified",
          sqlChanged: false,
          configChanged: true,
          before: {
            description: "order totals",
            sql: {
              path: "orders/sql/R__order_totals.sql",
              text: "select 4;\n",
            },
          },
          after: {
            description: "order totals",
            sql: {
              path: "orders/sql/R__order_totals.sql",
              text: "select 4;\n",
            },
            config: {
              path: "orders/sql/R__order_totals.sql.conf",
              text: "executeInTransaction=false\n",
            },
          },
        },
      ],
      collisions: [],
    });
  });
});

it("同じ版や説明が別ルートに複数あると改名と結び付けず両側の候補を示す", async () => {
  await fixture(async ({ cwd, compare }) => {
    await put(cwd, "orders/sql/V002.0__collision.sql", "select 2;\n");
    await put(cwd, "billing/sql/R__order totals.sql", "select 3;\n");
    await put(cwd, "orders/sql/V10__new.sql", "select 10;\n");
    const result = await compare();
    expect(result).toEqual({
      kind: "compared",
      changes: [
        {
          migration: { kind: "versioned", version: "10" },
          status: "added",
          after: {
            description: "new",
            sql: { path: "orders/sql/V10__new.sql", text: "select 10;\n" },
          },
        },
      ],
      collisions: [
        {
          migration: { kind: "versioned", version: "2" },
          before: [
            {
              description: "add invoices",
              sql: { path: migration, text: "select 1;\n" },
            },
          ],
          after: [
            {
              description: "add invoices",
              sql: { path: migration, text: "select 1;\n" },
            },
            {
              description: "collision",
              sql: {
                path: "orders/sql/V002.0__collision.sql",
                text: "select 2;\n",
              },
            },
          ],
        },
        {
          migration: { kind: "repeatable", description: "order totals" },
          before: [
            {
              description: "order totals",
              sql: {
                path: "orders/sql/R__order_totals.sql",
                text: "select 4;\n",
              },
            },
          ],
          after: [
            {
              description: "order totals",
              sql: {
                path: "billing/sql/R__order totals.sql",
                text: "select 3;\n",
              },
            },
            {
              description: "order totals",
              sql: {
                path: "orders/sql/R__order_totals.sql",
                text: "select 4;\n",
              },
            },
          ],
        },
      ],
    });
  });
});

it("指定ルートが片側にしかないと、確認できた別のルートの結果を返さない", async () => {
  await fixture(async ({ cwd, compare }) => {
    await put(cwd, migration, "select 2;\n");
    await put(cwd, "new/sql/V3__new.sql", "select 3;\n");
    expect(await compare({ roots: [...roots, "new/sql"] })).toEqual({
      kind: "missing",
      side: "base",
      path: "new/sql",
    });
    await rename(join(cwd, "orders/sql"), join(cwd, "orders/sql-moved"));
    expect(await compare()).toEqual({
      kind: "missing",
      side: "worktree",
      path: "orders/sql",
    });
  });
});

it("ルート内のリンクとハードリンクから部分結果を返さない", async () => {
  await fixture(async ({ cwd, scratch, compare }) => {
    const path = "orders/sql/V4__unavailable.sql";
    const outside = join(scratch, "outside.sql");
    const target = join(cwd, path);
    await writeFile(outside, "select 4;\n");
    await symlink(outside, target);
    expect(await compare()).toEqual({ kind: "input", side: "worktree", path });
    await unlink(target);
    await link(outside, target);
    expect(await compare()).toEqual({ kind: "input", side: "worktree", path });
  });
});

it("SQL を開く権限が拒否されたら別ルートの差分を含む部分結果も返さない", async () => {
  await fixture(async ({ cwd, compare }) => {
    const path = "orders/sql/V4__denied.sql";
    await put(cwd, migration, "select 2;\n");
    await put(cwd, path, "select 4;\n");
    const actual = await vi.importActual<typeof fsPromises>("node:fs/promises");
    const permissionError = Object.assign(new Error("open denied"), {
      code: "EACCES",
    });
    await vi.mocked(fsPromises.open).withImplementation(
      async (file, flags, mode) => {
        if (String(file).endsWith("/V4__denied.sql")) throw permissionError;
        return actual.open(file, flags, mode);
      },
      async () => {
        expect(await compare()).toEqual({
          kind: "input",
          side: "worktree",
          path,
        });
      },
    );
  });
});

it("比較元で選択したディレクトリーから移行ソースへのリンクをたどらない", async () => {
  await fixture(async ({ cwd, compare }) => {
    const path = "orders/sql/linked";
    await symlink("../../billing/sql", join(cwd, path));
    git(cwd, "add", path);
    git(cwd, ...testGitIdentity, "commit", "-qm", "Link to a second location");
    const base = git(cwd, "rev-parse", "HEAD");
    await unlink(join(cwd, path));
    expect(await compare({ base })).toEqual({
      kind: "input",
      side: "base",
      path,
    });
  });
});

it.each([
  ["U10__undo.sql", "select 10;\n"],
  ["B20__baseline.sql", "select 10;\n"],
  ["beforeMigrate.sql", "select 10;\n"],
  ["V10__custom.ddl", "select 10;\n"],
  ["V3__orphan.sql.conf", "executeInTransaction=false\n"],
  ["V3__unsupported.sql.CONF", "executeInTransaction=false\n"],
  ["V3__binary.sql", "\0"],
  ["flyway.toml", "[flyway]\n"],
])(
  "既定の SQL 比較に取り込めない %s があると理由と場所を返す",
  async (name, content) => {
    await fixture(async ({ cwd, compare }) => {
      const path = `orders/sql/${name}`;
      await put(cwd, path, content);
      expect(await compare()).toEqual({
        kind: "unsupported",
        side: "worktree",
        path,
      });
    });
  },
);

it("確認上限を超えた比較元と作業ツリーを差分なしと扱わない", async () => {
  await fixture(async ({ cwd, compare }) => {
    const path = "orders/sql/V3__large.sql";
    await put(cwd, path, "x".repeat(8 * 1024 * 1024 + 1));
    expect(await compare()).toEqual({
      kind: "limited",
      side: "worktree",
      path,
    });
    git(cwd, "add", path);
    git(cwd, ...testGitIdentity, "commit", "-qm", "Large migration");
    const base = git(cwd, "rev-parse", "HEAD");
    await unlink(join(cwd, path));
    expect(await compare({ base })).toEqual({
      kind: "limited",
      side: "base",
      path,
    });
  });
});

it.each(["ファイル", "ディレクトリー"] as const)(
  "読み取り済みの %s が別ルートの取得中に変わったら結果を破棄する",
  async (target) => {
    await fixture(async ({ cwd, compare }) => {
      const orderScript = "orders/sql/R__order_totals.sql";
      const uniqueBodies = new Map([
        ["select 'billing';\n", migration],
        ["select 'orders';\n", orderScript],
      ]);
      for (const [body, path] of uniqueBodies) await put(cwd, path, body);
      let firstPath: string | undefined;
      let changedPath: string | undefined;
      const read = gitFiles.readExactBytes;
      const intercepted = vi
        .spyOn(gitFiles, "readExactBytes")
        .mockImplementation(async (file, size, earlyEnd) => {
          const bytes = await read(file, size, earlyEnd);
          const path = uniqueBodies.get(bytes.toString());
          if (!path) return bytes;
          if (!firstPath) firstPath = path;
          else if (target === "ファイル") {
            changedPath = firstPath;
            await writeFile(join(cwd, changedPath), "select 8;\n");
          } else {
            changedPath = dirname(firstPath);
            await put(cwd, `${changedPath}/V12__new.sql`, "select 12;\n");
          }
          return bytes;
        });
      try {
        const result = await compare();
        expect(changedPath).toBeDefined();
        expect(result).toEqual({
          kind: "changed",
          side: "worktree",
          path: changedPath,
        });
      } finally {
        intercepted.mockRestore();
      }
    });
  },
);

it("保存待ちと取消をセッションごとに扱い、別の作業ツリーの比較を止めない", async () => {
  await fixture(async ({ cwd, repo, service, session, compare }) => {
    const other = await service.api.create(repo, "別セッション");
    const release = deferred<void>();
    const isSaving = deferred<void>();
    const save = withWorktreeLock(cwd, async () => {
      isSaving.resolve();
      await release.promise;
      await put(cwd, migration, "select 20;\n");
    });
    await isSaving.promise;
    const pending = compare();
    try {
      await put(other.cwd, migration, "select 3;\n");
      expect(await compare({}, other.id)).toMatchObject({
        kind: "compared",
        changes: [{ after: { sql: { text: "select 3;\n" } } }],
      });
      service.api.cancelFlywayMigrationReview(other.id, requestId);
      service.api.cancelFlywayMigrationReview(
        session,
        "aced06ef-559e-45ee-bf08-30f330a664c3",
      );
    } finally {
      release.resolve();
      await save;
    }
    expect(await pending).toMatchObject({
      kind: "compared",
      changes: [{ after: { sql: { text: "select 20;\n" } } }],
    });
    const cancelled = compare();
    service.api.cancelFlywayMigrationReview(session, requestId);
    expect(await cancelled).toEqual({ kind: "cancelled" });
    expect(await compare({}, "aced06ef-559e-45ee-bf08-30f330a664c3")).toEqual({
      kind: "input",
      side: "worktree",
    });
  });
});

it("リポジトリ全体を指定しても隠しフォルダーを除外し、日本語の説明と版の順を保つ", async () => {
  await fixture(async ({ cwd, compare }) => {
    await put(cwd, "docs/README.md", "Notes\n");
    await put(cwd, ".generated/V002.0__copy.sql", "select 20;\n");
    git(cwd, "add", ".");
    git(
      cwd,
      ...testGitIdentity,
      "commit",
      "-qm",
      "Documentation and generated files",
    );
    const base = git(cwd, "rev-parse", "HEAD");
    expect(await compare({ base, roots: ["docs"] })).toEqual({
      kind: "compared",
      changes: [],
      collisions: [],
    });
    await put(cwd, "orders/sql/V02.01__注文_照合.sql", "select 4;\n");
    await put(cwd, "orders/sql/V2_0_01__注文_集計.sql", "select 3;\n");
    await put(cwd, "orders/sql/V2__注文.sql", "select 2;\n");
    await unlink(join(cwd, migration));
    expect(await compare({ base, roots: [".", "orders/sql"] })).toMatchObject({
      kind: "compared",
      changes: [
        {
          migration: { version: "2" },
          status: "renamed",
          after: { description: "注文" },
        },
        {
          migration: { version: "2.0.1" },
          status: "added",
          after: { description: "注文 集計" },
        },
        {
          migration: { version: "2.1" },
          status: "added",
          after: { description: "注文 照合" },
        },
      ],
      collisions: [],
    });
  });
});

it("読めない Git 比較元や入れ子のリポジトリで結果を返さない", async () => {
  await fixture(async ({ cwd, compare }) => {
    expect(await compare({ base: "0".repeat(40) })).toEqual({
      kind: "input",
      side: "base",
    });
    await mkdir(join(cwd, "orders/sql/nested/.git"), { recursive: true });
    expect(await compare()).toEqual({
      kind: "unsupported",
      side: "worktree",
      path: "orders/sql/nested",
    });
  });
});

it("読み取り中に短くなった SQL を全文として扱わない", async () => {
  await fixture(async ({ cwd, compare }) => {
    const body = "select 'truncate this exact script';\n";
    await put(cwd, migration, body);
    const read = gitFiles.readExactBytes;
    const intercepted = vi
      .spyOn(gitFiles, "readExactBytes")
      .mockImplementation(async (file, size, earlyEnd) => {
        if (size === Buffer.byteLength(body))
          await writeFile(join(cwd, migration), "");
        return read(file, size, earlyEnd);
      });
    try {
      expect(await compare()).toEqual({
        kind: "changed",
        side: "worktree",
        path: migration,
      });
    } finally {
      intercepted.mockRestore();
    }
  });
});

it("入れ子の Git 作業先はその配下を SQL ルートに指定しても読まない", async () => {
  await fixture(async ({ cwd, compare }) => {
    git(join(cwd, "billing"), "init", "-qb", "main", "--template=");
    await put(cwd, migration, "select 200;\n");
    const failure = { kind: "unsupported", side: "worktree", path: "billing" };
    expect(await compare()).toEqual(failure);
    expect(await compare({ roots: ["billing", "orders/sql"] })).toEqual(
      failure,
    );
  });
});
