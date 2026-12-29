import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { expect, it, type TestContext } from "vitest";
import { searchHqlProject } from "../src/modules/java/hqlProject.ts";
import {
  hqlEntityJava,
  hqlEntityPath,
  hqlQueriesJava,
  hqlQueriesPath,
} from "./fixtures/hqlNavigation.ts";
import { jdkCompilerAvailable } from "./fixtures/jdkCompiler.ts";

async function catalog(context: TestContext, source = hqlQueriesJava) {
  const cwd = await mkdtemp(join(tmpdir(), "grove-hql-entity-"));
  context.onTestFinished(() => rm(cwd, { recursive: true, force: true }));
  execFileSync("git", ["init", "-q"], { cwd });
  const writeSource = async (path: string, text: string) => {
    await mkdir(join(cwd, dirname(path)), { recursive: true });
    await writeFile(join(cwd, path), text);
  };
  await writeSource(hqlQueriesPath, source);
  await writeSource(hqlEntityPath, hqlEntityJava);
  const search = () =>
    searchHqlProject(
      cwd,
      { path: hqlQueriesPath, source },
      new AbortController().signal,
      async () => {},
      "catalog-session",
    );
  return { search, writeSource };
}

it.skipIf(!jdkCompilerAvailable())(
  "エンティティ名の外部定数を解決できない間は、同名かどうかを推測しない",
  async (context) => {
    const { search, writeSource } = await catalog(context);
    await writeSource(
      "catalog/src/main/java/shop/AlternateBook.java",
      `package shop;
import jakarta.persistence.Entity;
import jakarta.persistence.Id;
@Entity(name = external.EntityNames.BOOK)
class AlternateBook {
  @Id Long id;
}
`,
    );
    await expect(search()).resolves.toEqual({ kind: "hqlUnknownEntityName" });

    const namesPath = "catalog/src/main/java/external/EntityNames.java";
    const names = `package external;
public class EntityNames {
  public static final String BOOK = "CatalogBook";
}
`;
    await writeSource(namesPath, names);
    await expect(search()).resolves.toMatchObject({ kind: "hql", queries: [] });

    await writeSource(
      namesPath,
      names.replace('"CatalogBook"', '"ArchivedBook"'),
    );
    await expect(search()).resolves.toMatchObject({
      kind: "hql",
      queries: [
        { entity: { path: hqlEntityPath }, attributes: [{ name: "title" }] },
      ],
    });
  },
  20_000,
);

it.skipIf(!jdkCompilerAvailable())(
  "Unicode エスケープでコメントの範囲が変わるときに別の行へ移動しない",
  async (context) => {
    const { search, writeSource } = await catalog(context);
    const classHeaders = [
      String.raw`// comment \u000a class Book {`,
      String.raw`\u002f\u002f comment
class Book {`,
    ];
    for (const classHeader of classHeaders) {
      await writeSource(
        hqlEntityPath,
        `package shop;
@jakarta.persistence.Entity(name = "CatalogBook")
${classHeader}
  @jakarta.persistence.Id Long id;
  String title;
}
`,
      );
      await expect(search()).resolves.toMatchObject({
        kind: "hql",
        queries: [],
      });
    }

    await writeSource(
      "catalog/src/main/java/shop/AnotherBook.java",
      hqlEntityJava.replace("class Book", "class AnotherBook"),
    );
    await expect(search()).resolves.toMatchObject({ kind: "hql", queries: [] });
  },
  20_000,
);

it.skipIf(!jdkCompilerAvailable())(
  "HQL では大文字小文字だけが異なる属性をそれぞれの宣言行に結び付ける",
  async (context) => {
    const { search, writeSource } = await catalog(
      context,
      hqlQueriesJava.replace(
        "from CatalogBook",
        "select b.title, b.Title from CatalogBook",
      ),
    );
    await writeSource(
      hqlEntityPath,
      hqlEntityJava.replace(
        "String title;",
        'String title;\n  @Column(name = "alt_title") String Title;',
      ),
    );
    await expect(search()).resolves.toMatchObject({
      kind: "hql",
      queries: [
        {
          attributes: [
            { name: "title", path: hqlEntityPath, line: 11 },
            { name: "Title", path: hqlEntityPath, line: 12 },
          ],
        },
      ],
    });
  },
);
