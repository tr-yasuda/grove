import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { expect, it, vi, type TestContext } from "vitest";
import { fileTextVersion } from "../src/modules/editor/location.ts";
import * as javaSources from "../src/modules/java/jpaSources.ts";
import * as gitFiles from "../src/modules/git/files.ts";
import { dispatchDesktopRequest } from "../src/platform/desktopRequests.ts";
import { Service } from "../src/service.ts";
import { testGitIdentity } from "./fixtures/gitIdentity.ts";
import {
  hqlEntityJava,
  hqlEntityPath,
  hqlQueriesJava,
  hqlQueriesPath,
} from "./fixtures/hqlNavigation.ts";
import { jdkCompilerAvailable } from "./fixtures/jdkCompiler.ts";

async function writeSource(root: string, path: string, source: string) {
  await mkdir(dirname(join(root, path)), { recursive: true });
  await writeFile(join(root, path), source);
}

async function project(context: TestContext) {
  const scratch = await mkdtemp(join(tmpdir(), "grove-hql-"));
  const original = join(scratch, "repo");
  vi.stubEnv("ADE_WORKTREES", join(scratch, "trees"));
  const service = new Service(join(scratch, "sessions.sqlite"), () => {});
  context.onTestFinished(async () => {
    await service.shutdown();
    service.store.db.close();
    vi.unstubAllEnvs();
    await rm(scratch, { recursive: true, force: true });
  });
  await writeSource(original, hqlQueriesPath, hqlQueriesJava);
  await writeSource(original, hqlEntityPath, hqlEntityJava);
  const git = (...args: string[]) =>
    execFileSync("git", args, { cwd: original });
  git("init", "-q");
  git("add", ".");
  git(...testGitIdentity, "commit", "-qm", "Initial");
  const session = await service.create(original, "Hibernate");
  const handlers: Parameters<typeof dispatchDesktopRequest>[0] = {
    ...service.api,
    choose: async () => undefined,
    terminal: async () => {},
    input: () => {},
    terminalDrained: () => {},
    flushDraftStorage: () => {},
    reloadRenderer: async () => {},
    setDialogLanguage: () => {},
    pluginCatalog: async () => "",
  };
  return {
    session,
    service,
    original,
    invoke: (operation: string, ...args: unknown[]) =>
      dispatchDesktopRequest(handlers, operation, args),
  };
}

it.skipIf(!jdkCompilerAvailable())(
  "Hibernate の名前付き HQL から JPA 名でクラスとフィールドを開く",
  async (context) => {
    const { session, invoke } = await project(context);
    const result = await invoke(
      "searchHqlDeclarations",
      session.id,
      randomUUID(),
      {
        path: hqlQueriesPath,
        source: hqlQueriesJava,
      },
    );
    const version = expect.stringMatching(/^[a-f0-9]{64}$/);
    expect(result).toEqual({
      kind: "hql",
      queries: [
        {
          name: "Book.search",
          line: 3,
          entity: {
            name: "CatalogBook",
            path: hqlEntityPath,
            line: 8,
            version,
          },
          attributes: [
            { name: "title", path: hqlEntityPath, line: 11, version },
          ],
        },
      ],
      snapshot: {
        path: hqlQueriesPath,
        directory: "catalog/src/main/java",
        purpose: "hql",
        version,
      },
    });
    if (
      !result ||
      typeof result !== "object" ||
      !("kind" in result) ||
      result.kind !== "hql" ||
      !("queries" in result) ||
      !Array.isArray(result.queries) ||
      !("snapshot" in result)
    )
      throw Error("HQL の検索結果がありません。");
    const { entity, attributes } = result.queries[0];
    for (const { path, line, version } of [entity, ...attributes]) {
      expect(
        await invoke("readWorktreeLocation", {
          session: session.id,
          path,
          line,
          version,
          javaSnapshot: result.snapshot,
        }),
      ).toEqual({ content: hqlEntityJava });
    }
  },
  20_000,
);

const getterEntity = `package shop;
import jakarta.persistence.*;
@Entity(name = "CatalogBook")
@Access(AccessType.PROPERTY)
class Book {
  private Long id;
  private String name;
  @Id public Long getId() { return id; }
  public void setId(Long id) { this.id = id; }
  @Column(name = "book_title")
  public String getTitle() { return external.CatalogFormat.title(name); }
  protected void setTitle(String value) { this.name = external.CatalogFormat.title(value); }
  @Transient public String getTemporary() { return name; }
  public void setTemporary(String value) {}
  public String getOnlyGetter() { return name; }
  public ExternalTitle getUnresolved() { return null; }
  public void setUnresolved(ExternalTitle value) {}
  String title;
}
`;

it.skipIf(!jdkCompilerAvailable())(
  "Jakarta Persistence のテキストブロックから永続 getter だけを開く",
  async (context) => {
    const { session, service } = await project(context);
    await writeSource(session.cwd, hqlEntityPath, getterEntity);
    const result = await service.api.searchHqlDeclarations(
      session.id,
      randomUUID(),
      {
        path: hqlQueriesPath,
        source: `package shop;
@jakarta.persistence.NamedQuery(name = "Book.find", query = """
  select b.title /* b.temporary */ from CatalogBook as b
  where b.title = 'b.onlyGetter, from Book'
    and b.temporary is null and b.onlyGetter is null and b.name is null
    and b.unresolved is null
  """)
class BookQueries {}
`,
      },
    );
    expect(result.kind).toBe("hql");
    if (result.kind !== "hql") throw Error(result.kind);
    expect(result.queries).toEqual([
      {
        name: "Book.find",
        line: 2,
        entity: {
          name: "CatalogBook",
          line: 5,
          path: hqlEntityPath,
          version: expect.any(String),
        },
        attributes: [
          {
            name: "title",
            line: 11,
            path: hqlEntityPath,
            version: expect.any(String),
          },
        ],
      },
    ]);
  },
  20_000,
);

it.skipIf(!jdkCompilerAvailable())(
  "別モジュールとテストソースを候補から外し、検索後の同名エンティティを検出する",
  async (context) => {
    const { session, service } = await project(context);
    const search = () =>
      service.api.searchHqlDeclarations(session.id, randomUUID(), {
        path: hqlQueriesPath,
        source: hqlQueriesJava,
      });
    for (const path of [
      hqlEntityPath.replace("catalog/", "other/"),
      hqlEntityPath.replace("/main/", "/test/"),
      "catalog/src/main/java/nested/src/main/java/shop/Book.java",
    ])
      await writeSource(session.cwd, path, hqlEntityJava);
    const result = await search();
    expect(result.kind).toBe("hql");
    if (result.kind !== "hql") throw Error(result.kind);
    expect(result.queries.map(({ entity }) => entity.path)).toEqual([
      hqlEntityPath,
    ]);
    const { path, version, line } = result.queries[0].entity;
    const location = {
      session: session.id,
      path,
      version,
      line,
      javaSnapshot: result.snapshot,
    };
    await expect(service.api.readWorktreeLocation(location)).resolves.toEqual({
      content: hqlEntityJava,
    });
    const duplicate = "catalog/src/main/java/archive/Book.java";
    await writeSource(
      session.cwd,
      duplicate,
      hqlEntityJava.replace("package shop;", "package archive;"),
    );
    await expect(
      service.api.readWorktreeLocation(location),
    ).resolves.toBeUndefined();
    await expect(search()).resolves.toMatchObject({ kind: "hql", queries: [] });
    await rm(join(session.cwd, duplicate));
    await writeSource(
      session.cwd,
      hqlQueriesPath,
      "// edited\n" + hqlQueriesJava,
    );
    await expect(
      service.api.readWorktreeLocation(location),
    ).resolves.toBeUndefined();
  },
  20_000,
);

it.skipIf(!jdkCompilerAvailable())(
  "同じ本文がある別セッションとアーカイブされたセッションでは古い HQL の候補を開かない",
  async (context) => {
    const { session, service, original } = await project(context);
    const result = await service.api.searchHqlDeclarations(
      session.id,
      randomUUID(),
      {
        path: hqlQueriesPath,
        source: hqlQueriesJava,
      },
    );
    expect(result.kind).toBe("hql");
    if (result.kind !== "hql") throw Error(result.kind);
    const { path, version, line } = result.queries[0].entity;
    const location = {
      session: session.id,
      path,
      version,
      line,
      javaSnapshot: result.snapshot,
    };
    const other = await service.create(original, "Same catalog");
    await expect(
      service.api.readWorktreeLocation({
        ...location,
        session: other.id,
      }),
    ).resolves.toBeUndefined();
    const verify = javaSources.verifyJavaSourceSnapshot;
    const spy = vi
      .spyOn(javaSources, "verifyJavaSourceSnapshot")
      .mockImplementation(async (...args) => {
        const matches = await verify(...args);
        expect(matches).toBe(true);
        service.api.archive(session.id, true);
        return matches;
      });
    try {
      await expect(
        service.api.readWorktreeLocation(location),
      ).resolves.toBeUndefined();
      expect(spy).toHaveBeenCalledOnce();
    } finally {
      spy.mockRestore();
    }
    await expect(
      service.api.readWorktreeLocation(location),
    ).resolves.toBeUndefined();
    await expect(
      service.api.searchHqlDeclarations(session.id, randomUUID(), {
        path: hqlQueriesPath,
        source: hqlQueriesJava,
      }),
    ).resolves.toEqual({ kind: "cancelled" });
  },
  20_000,
);

it.skipIf(!jdkCompilerAvailable())(
  "別の NamedQuery、Java 定数、文字列の連結、複数の FROM から宣言を推測しない",
  async (context) => {
    const { session, service } = await project(context);
    const source = String.raw`package shop;
@interface NamedQuery { String name(); String query(); }
@NamedQuery(name = "Book.fake", query = "from CatalogBook b")
@org.hibernate.annotations.NamedQuery(name = "Book.dynamic", query = BookQueries.QUERY)
@org.hibernate.annotations.NamedQuery(name = "Book.concatenated", query = "from " + "CatalogBook b")
@org.hibernate.annotations.NamedQuery(name = "Book.unicode", query = "from \u0022 + \u0022CatalogBook b")
@org.hibernate.annotations.NamedQuery(name = "Book.duplicate", query = "from CatalogBook b", query = "from VirtualBook v")
@org.hibernate.annotations.NamedQuery(name = "Book.noclass", query = "from VirtualBook v")
@org.hibernate.annotations.NamedQuery(name = "Book.duplicateName", name = "Book.secondName", query = "from CatalogBook b")
@org.hibernate.annotations.NamedQuery(name = "Book.joined", query = "from CatalogBook b join b.tags t")
@org.hibernate.annotations.NamedQuery(name = "Book.native", query = "from books b where b.book_title = :p")
class BookQueries { static final String QUERY = "from CatalogBook b"; }
@jakarta.persistence.Entity(name = "VirtualBook") interface VirtualBook {}
`;
    await expect(
      service.api.searchHqlDeclarations(session.id, randomUUID(), {
        path: hqlQueriesPath,
        source,
      }),
    ).resolves.toMatchObject({ kind: "hql", queries: [] });
  },
  20_000,
);

it.for(["追加", "変更", "再照合時に追加"])(
  "宣言を開くまでにエンティティが%sされたら移動を止める",
  async (change, context) => {
    const { session, service } = await project(context);
    const version = fileTextVersion(hqlEntityJava);
    const location = {
      session: session.id,
      path: hqlEntityPath,
      line: 8,
      version,
      javaSnapshot: {
        path: hqlQueriesPath,
        directory: "catalog/src/main/java",
        purpose: "hql" as const,
        version: javaSources.javaSourceSnapshotVersion(
          [
            {
              path: hqlEntityPath,
              fileName: "Book.java",
              content: hqlEntityJava,
              version,
            },
            {
              path: hqlQueriesPath,
              fileName: "BookQueries.java",
              content: hqlQueriesJava,
              version: fileTextVersion(hqlQueriesJava),
            },
          ],
          session.id,
        ),
      },
    };
    await expect(service.api.readWorktreeLocation(location)).resolves.toEqual({
      content: hqlEntityJava,
    });
    const checked = gitFiles.checked;
    let queryReads = 0;
    const spy = vi
      .spyOn(gitFiles, "checked")
      .mockImplementation(async (cwd, path) => {
        const candidate = await checked(cwd, path);
        if (
          path === hqlQueriesPath &&
          ++queryReads === (change === "再照合時に追加" ? 2 : 1)
        ) {
          await writeSource(
            cwd,
            change !== "変更"
              ? "catalog/src/main/java/other/Book.java"
              : hqlEntityPath,
            hqlEntityJava.replace("package shop;", "package other;"),
          );
        }
        return candidate;
      });
    try {
      await expect(
        service.api.readWorktreeLocation(location),
      ).resolves.toBeUndefined();
      expect(spy).toHaveBeenCalledWith(session.cwd, hqlQueriesPath);
    } finally {
      spy.mockRestore();
    }
    await rm(join(session.cwd, hqlEntityPath));
    await expect(
      service.api.readWorktreeLocation(location),
    ).resolves.toBeUndefined();
  },
);

it.skipIf(!jdkCompilerAvailable())(
  "未解決の import で同名アノテーションに誤解決せず、完全修飾した宣言を照合する",
  async (context) => {
    const { session, service } = await project(context);
    const entity = `package shop;
import custom.Entity;
import jakarta.persistence.*;
@Entity(name = "OtherBook") class OtherBook { @Id Long id; }
@jakarta.persistence.Entity(name = "CatalogBook")
class Book { @Id Long id; String title; }
`;
    await writeSource(session.cwd, hqlEntityPath, entity);
    const explicit = `package shop;
import custom.NamedQuery;
import jakarta.persistence.*;
@NamedQuery(name = "Wrong", query = "from CatalogBook b")
@jakarta.persistence.NamedQuery(name = "Real", query = "from CatalogBook b where b.title like :pattern")
@jakarta.persistence.NamedQuery(name = "WrongEntity", query = "from OtherBook b")
class BookQueries {}
`;
    const wildcard = `package shop;
import jakarta.persistence.*;
import custom.*;
@NamedQuery(name = "Wrong", query = "from CatalogBook b")
@jakarta.persistence.NamedQuery(name = "Real", query = "from CatalogBook b where b.title like :pattern")
class BookQueries {}
`;
    for (const source of [explicit, wildcard]) {
      const result = await service.api.searchHqlDeclarations(
        session.id,
        randomUUID(),
        {
          path: hqlQueriesPath,
          source,
        },
      );
      expect(result.kind).toBe("hql");
      if (result.kind !== "hql") throw Error(result.kind);
      expect(
        result.queries.map(({ name, entity, attributes }) => [
          name,
          entity.name,
          attributes.map((attribute) => attribute.name),
        ]),
      ).toEqual([["Real", "CatalogBook", ["title"]]]);
    }
  },
  20_000,
);

it.skipIf(!jdkCompilerAvailable())(
  "明示インポートと Hibernate のオプションが付いたクエリから宣言を開く",
  async (context) => {
    const { session, service } = await project(context);
    const source = `package shop;
import custom.*;
import org.hibernate.annotations.NamedQuery;
import org.hibernate.annotations.FlushModeType;
import jakarta.persistence.CacheStoreMode;
@NamedQuery(name = "Book.search", query = "from CatalogBook b where b.title ilike :pattern",
    flushMode = FlushModeType.AUTO, cacheStoreMode = CacheStoreMode.REFRESH)
@jakarta.persistence.Entity
class BookQueries { @jakarta.persistence.Id Long id; }
`;
    const result = await service.api.searchHqlDeclarations(
      session.id,
      randomUUID(),
      {
        path: hqlQueriesPath,
        source,
      },
    );
    expect(result.kind).toBe("hql");
    if (result.kind !== "hql") throw Error(result.kind);
    expect(
      result.queries.map(({ name, entity, attributes }) => [
        name,
        entity.name,
        attributes.map((attribute) => attribute.name),
      ]),
    ).toEqual([["Book.search", "CatalogBook", ["title"]]]);
  },
  20_000,
);

it("対象の Java ソースルートがない場合と UTF-8 のファイル上限を超える場合は検索を止める", async (context) => {
  const { session, service } = await project(context);
  for (const [path, source, kind] of [
    [
      "catalog/src/test/java/BookQueries.java",
      hqlQueriesJava,
      "hqlOutsideRoot",
    ],
    [
      "missing/src/main/java/BookQueries.java",
      hqlQueriesJava,
      "projectMissingDirectory",
    ],
    [hqlQueriesPath, "あ".repeat(175_000), "tooLarge"],
  ]) {
    await expect(
      service.api.searchHqlDeclarations(session.id, randomUUID(), {
        path,
        source,
      }),
    ).resolves.toEqual({ kind });
  }
});

it.skipIf(!jdkCompilerAvailable())(
  "継承のあるクラスはエンティティ行を開け、断定できない属性にはリンクしない",
  async (context) => {
    const { session, service } = await project(context);
    await writeSource(
      session.cwd,
      hqlEntityPath,
      hqlEntityJava.replace(
        "public class Book {",
        "public class Book extends Base {",
      ) + "class Base {}\n",
    );
    const result = await service.api.searchHqlDeclarations(
      session.id,
      randomUUID(),
      {
        path: hqlQueriesPath,
        source: hqlQueriesJava,
      },
    );
    expect(result.kind).toBe("hql");
    if (result.kind !== "hql") throw Error(result.kind);
    expect(
      result.queries.map(({ entity, attributes }) => [entity.name, attributes]),
    ).toEqual([["CatalogBook", []]]);
  },
  20_000,
);

it.skipIf(!jdkCompilerAvailable())(
  "クエリの構文エラーと別ファイルの不完全な候補を区別する",
  async (context) => {
    const { session, service } = await project(context);
    const search = (source: string) =>
      service.api.searchHqlDeclarations(session.id, randomUUID(), {
        path: hqlQueriesPath,
        source,
      });
    await expect(search("class {")).resolves.toEqual({ kind: "syntax" });
    const other = "catalog/src/main/java/shop/Another.java";
    await writeSource(session.cwd, other, "class {");
    await expect(search(hqlQueriesJava)).resolves.toEqual({
      kind: "hqlIncomplete",
    });
    await writeSource(session.cwd, other, " ".repeat(512 * 1024 + 1));
    await expect(search(hqlQueriesJava)).resolves.toEqual({
      kind: "hqlIncomplete",
    });
  },
  20_000,
);

it("モジュールの Java ファイルが上限を超えた場合に検索を止める", async (context) => {
  const { session, service } = await project(context);
  const sourceDirectory = join(session.cwd, dirname(hqlQueriesPath));
  await Promise.all(
    Array.from({ length: 1023 }, (_, index) =>
      writeFile(join(sourceDirectory, `Generated${index}.java`), ""),
    ),
  );
  await expect(
    service.api.searchHqlDeclarations(session.id, randomUUID(), {
      path: hqlQueriesPath,
      source: hqlQueriesJava,
    }),
  ).resolves.toEqual({ kind: "hqlScopeTooLarge" });
});

it.skipIf(!jdkCompilerAvailable())(
  "クエリ一件でも宣言先が 512 件を超える場合は途中の候補を表示しない",
  async (context) => {
    const { session, service } = await project(context);
    const fields = Array.from({ length: 512 }, (_, index) => `field${index}`);
    await writeSource(
      session.cwd,
      hqlEntityPath,
      hqlEntityJava.replace(
        "  String title;",
        `  String ${fields.join(", ")};`,
      ),
    );
    const query = `select ${fields.map((name) => `b.${name}`).join(", ")} from CatalogBook b`;
    const source = hqlQueriesJava.replace(
      "from CatalogBook b where b.title ilike :pattern",
      query,
    );
    await expect(
      service.api.searchHqlDeclarations(session.id, randomUUID(), {
        path: hqlQueriesPath,
        source,
      }),
    ).resolves.toEqual({ kind: "hqlTooMany" });
  },
  20_000,
);

it.skipIf(!jdkCompilerAvailable())(
  "未解決のワイルドカードが同名のエンティティ定義を隠しても既知の候補に決め打ちしない",
  async (context) => {
    const { session, service } = await project(context);
    const possibleDuplicate = "catalog/src/main/java/archives/Archive.java";
    const source = `package archives;
import jakarta.persistence.*;
import external.formats.*;
@Entity(name = "CatalogBook")
class Archive { @Id Long id; }
`;
    const search = () =>
      service.api.searchHqlDeclarations(session.id, randomUUID(), {
        path: hqlQueriesPath,
        source: hqlQueriesJava,
      });
    await writeSource(session.cwd, possibleDuplicate, source);
    await expect(search()).resolves.toMatchObject({ kind: "hql", queries: [] });
    await writeSource(
      session.cwd,
      possibleDuplicate,
      source.replace('"CatalogBook"', '"ArchivedBook"'),
    );
    const result = await search();
    expect(result.kind).toBe("hql");
    if (result.kind !== "hql") throw Error(result.kind);
    expect(result.queries.map(({ entity }) => entity.path)).toEqual([
      hqlEntityPath,
    ]);
  },
  20_000,
);

it.skipIf(!jdkCompilerAvailable())(
  "移動先がないクエリを含めて 512 件を超えた場合は検索を止める",
  async (context) => {
    const { session, service } = await project(context);
    const additionalQueries = Array.from(
      { length: 512 },
      (_, index) =>
        `@NamedQuery(name = "missing.${index}", query = "from MissingBook")`,
    ).join("\n");
    const source = hqlQueriesJava.replace(
      "@NamedQuery(",
      `${additionalQueries}\n@NamedQuery(`,
    );
    await expect(
      service.api.searchHqlDeclarations(session.id, randomUUID(), {
        path: hqlQueriesPath,
        source,
      }),
    ).resolves.toEqual({ kind: "hqlTooMany" });
  },
  20_000,
);
