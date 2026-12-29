import { execFileSync } from "node:child_process";
import {
  mkdir,
  mkdtemp,
  realpath,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { expect, it, vi, type TestContext } from "vitest";
import {
  fileTextVersion,
  readWorktreeLocation,
} from "../src/modules/editor/location.ts";
import { withWorktreeLock } from "../src/modules/git/serialize.ts";
import * as java from "../src/modules/java/java.ts";
import { searchJpaProject } from "../src/modules/java/jpaProject.ts";
import { jdkCompilerAvailable } from "./fixtures/jdkCompiler.ts";

const hasJdkCompiler = jdkCompilerAvailable();

async function orderProject(context: TestContext) {
  const { repository, git, write } = await initProject(context);
  const source = "package store;\nclass Order {}\n";
  const primary = "active/src/main/java/store/Order.java";
  const backup = "backup/src/main/java/store/Order.java";
  const nonmatching = "other/src/main/java/store/Order.java";
  const xml = "active/src/main/resources/META-INF/extension.xml";
  const savedXml =
    '<entity-mappings xmlns="https://jakarta.ee/xml/ns/persistence/orm"><entity class="store.Order"/></entity-mappings>';
  const draft = savedXml.replace(
    'class="store.Order"',
    'class="store.Order" name="DraftName" metadata-complete="true"',
  );
  for (const [path, content] of [
    [primary, source],
    [backup, source],
    [nonmatching, source.replace("store", "elsewhere")],
    [xml, savedXml],
  ])
    await write(path, content);
  git("add", ".");
  return { repository, source, primary, backup, xml, draft };
}

it("JPA の対象フォルダーがない場合と Java を解析できない場合を区別する", async (context) => {
  const { repository, xml, draft } = await orderProject(context);
  await expect(
    searchJpaProject(repository, {
      path: xml,
      source: draft,
      directory: "nonexistent",
    }),
  ).resolves.toEqual({ kind: "projectMissingDirectory" });
  const unavailable = vi
    .spyOn(java, "javaJpaProjectDeclarations")
    .mockRejectedValueOnce(Error("JDK unavailable"));
  try {
    await expect(
      searchJpaProject(repository, { path: xml, source: draft }),
    ).resolves.toMatchObject({
      kind: "project",
      javaUnavailable: true,
      declarations: [{ kind: "entity", owner: "store.Order", candidates: [] }],
    });
  } finally {
    unavailable.mockRestore();
  }
});

it.skipIf(!hasJdkCompiler)(
  "作業ツリーの宣言を未保存本文と合わせ、同じ完全修飾名の Java ソースをパスで区別する",
  async (context) => {
    const { repository, source, primary, backup, xml, draft } =
      await orderProject(context);
    const search = searchJpaProject(
      repository,
      { path: xml, source: draft },
      context.signal,
    );
    context.onTestFinished(async () => {
      await Promise.allSettled([search]);
    });
    const result = await search;
    expect(result).toMatchObject({
      kind: "project",
      declarations: [
        {
          path: xml,
          line: 1,
          owner: "store.Order",
          kind: "entity",
          name: "DraftName",
          metadataComplete: true,
          candidates: [
            { path: primary, line: 2, version: fileTextVersion(source) },
            { path: backup, line: 2, version: fileTextVersion(source) },
          ],
        },
      ],
    });
    if (result.kind !== "project")
      throw Error("作業ツリーの結果がありません。");
    const location = {
      session: "test",
      ...result.declarations[0].candidates[0],
    };
    await expect(readWorktreeLocation(repository, location)).resolves.toEqual({
      content: source,
    });
  },
);

it.skipIf(!hasJdkCompiler)(
  "先に受け付けた保存を待って JPA の候補行を更新し、保存前の位置を開かない",
  async (context) => {
    const { repository, source, primary, backup, xml, draft } =
      await orderProject(context);
    const location = {
      session: "test",
      path: primary,
      line: 2,
      version: fileTextVersion(source),
    };
    await expect(readWorktreeLocation(repository, location)).resolves.toEqual({
      content: source,
    });
    const updated = `// edit\n${source}`;
    let saved = false;
    const queuedSave = withWorktreeLock(repository, async () => {
      await writeFile(join(repository, primary), updated);
      saved = true;
    });
    const queuedSearch = searchJpaProject(
      repository,
      { path: xml, source: draft },
      context.signal,
      async () => {
        expect(saved).toBe(true);
      },
    );
    const operations = [queuedSave, queuedSearch] as const;
    context.onTestFinished(async () => {
      await Promise.allSettled(operations);
    });
    const [, result] = await Promise.all(operations);
    expect(result).toMatchObject({
      kind: "project",
      declarations: [
        {
          candidates: [
            { path: primary, line: 3, version: fileTextVersion(updated) },
            { path: backup, line: 2, version: fileTextVersion(source) },
          ],
        },
      ],
    });
    await expect(
      readWorktreeLocation(repository, location),
    ).resolves.toBeUndefined();
  },
);

async function initProject({ onTestFinished }: TestContext) {
  const repository = await realpath(
    await mkdtemp(join(tmpdir(), "grove-jpa-project-")),
  );
  onTestFinished(() => rm(repository, { recursive: true, force: true }));
  const git = (...args: string[]) =>
    execFileSync("git", args, { cwd: repository });
  git("init", "-q");
  async function write(path: string, content: string) {
    await mkdir(dirname(join(repository, path)), { recursive: true });
    await writeFile(join(repository, path), content);
  }
  return { repository, git, write };
}

function mappings(classes: string[]) {
  return [
    '<entity-mappings xmlns="https://jakarta.ee/xml/ns/persistence/orm">',
    ...classes.map((name) => `  <entity class="store.${name}"/>`),
    "</entity-mappings>",
  ].join("\n");
}

it("範囲外・無視済みの宣言を除き、読めないファイルや構文エラーがあっても見つかった宣言を返す", async (context) => {
  const { repository, git, write } = await initProject(context);
  const active = "current.xml";
  await write(active, mappings(["UnsuppliedBuffer"]));
  await write(".gitignore", "active/ignored.xml\n");
  await write("active/ignored.xml", mappings(["IgnoredOrder"]));
  await write("archive/orm.xml", mappings(["ArchivedOrder"]));
  await write(
    "active/package-info.java",
    "@jakarta.persistence.Entity class PackageInfo {}",
  );
  await write(
    "active/module-info.java",
    "@jakarta.persistence.Entity class ModuleInfo {}",
  );
  await write("active/deleted.xml", mappings(["DeletedOrder"]));
  await write(
    "active/malformed.xml",
    '<entity-mappings xmlns="https://jakarta.ee/xml/ns/persistence/orm"/>trailing text',
  );
  await write("active/oversized.xml", " ".repeat(512 * 1024 + 1));
  await write("active/settings.xml", "<settings/>");
  const mappingPath = "active/resources/orm.xml";
  const mapping = mappings(["ReadyOrder"]);
  await write(mappingPath, mapping);
  git("add", "active/deleted.xml", mappingPath);
  await rm(join(repository, "active/deleted.xml"));
  await symlink("active", join(repository, "linked"));

  await expect(
    searchJpaProject(repository, {
      path: active,
      directory: "linked/resources",
    }),
  ).resolves.toEqual({ kind: "projectMissingDirectory" });
  await expect(
    searchJpaProject(repository, { path: active, directory: "active" }),
  ).resolves.toEqual({
    kind: "project",
    javaUnavailable: false,
    skipped: 3,
    declarations: [
      {
        kind: "entity",
        line: 2,
        owner: "store.ReadyOrder",
        member: "",
        name: "",
        path: mappingPath,
        version: fileTextVersion(mapping),
        candidates: [],
      },
    ],
  });
  const entireTree = {
    kind: "project",
    javaUnavailable: false,
    skipped: 4,
    declarations: [
      { path: mappingPath, owner: "store.ReadyOrder" },
      { path: "archive/orm.xml", owner: "store.ArchivedOrder" },
    ],
  };
  await expect(
    searchJpaProject(repository, { path: active }),
  ).resolves.toMatchObject(entireTree);
  const oversizedBuffer = `<!--${"é".repeat(256 * 1024)}-->\n${mappings(["UnsavedOrder"])}`;
  await expect(
    searchJpaProject(repository, { path: active, source: oversizedBuffer }),
  ).resolves.toMatchObject(entireTree);
});

it("対象が 1,024 ファイルまでは検索でき、1 件増えたときは範囲を絞って再検索できる", async (context) => {
  const { repository, write } = await initProject(context);
  const path = "active/orm.xml";
  const source = mappings(["Order"]);
  await write(path, source);
  await mkdir(join(repository, "archive"));
  for (let index = 0; index < 1_023; index++)
    await writeFile(
      join(repository, "archive", `settings-${index}.xml`),
      "<settings/>",
    );
  const expected = {
    kind: "project",
    skipped: 0,
    declarations: [{ path, line: 2, owner: "store.Order" }],
  };
  await expect(
    searchJpaProject(repository, { path, source }),
  ).resolves.toMatchObject(expected);

  await write("archive/extra.xml", "<settings/>");
  await expect(searchJpaProject(repository, { path, source })).resolves.toEqual(
    { kind: "projectTooLarge" },
  );
  await expect(
    searchJpaProject(repository, { path, source, directory: "active" }),
  ).resolves.toMatchObject(expected);
});

it("合計 16 MiB までは検索でき、同じファイルの未保存編集で合計を超えると再検索を求める", async (context) => {
  const { repository, write } = await initProject(context);
  const path = "active/orm.xml";
  const source = mappings(["Order"]);
  const fileLimit = 512 * 1024;
  const filler = "<settings/>".padEnd(fileLimit);
  await write(path, source);
  await mkdir(join(repository, "archive"));
  for (let index = 0; index < 31; index++)
    await writeFile(
      join(repository, "archive", `settings-${index}.xml`),
      filler,
    );
  await write("archive/extra.xml", "<settings/>");
  const boundary = source.padEnd(fileLimit - "<settings/>".length);
  await expect(
    searchJpaProject(repository, { path, source: boundary }),
  ).resolves.toMatchObject({
    kind: "project",
    skipped: 0,
    declarations: [{ path, line: 2, owner: "store.Order" }],
  });
  await expect(
    searchJpaProject(repository, { path, source: boundary + " " }),
  ).resolves.toEqual({ kind: "projectTooLarge" });
  await expect(
    searchJpaProject(repository, {
      path,
      source: boundary + " ",
      directory: "active",
    }),
  ).resolves.toMatchObject({
    kind: "project",
    skipped: 0,
    declarations: [{ path, line: 2, owner: "store.Order" }],
  });
});

it("作業ツリー全体の 1,024 宣言は表示でき、1 件増えたときは対象ディレクトリを絞るまで一覧を返さない", async (context) => {
  const { repository, write } = await initProject(context);
  const path = "active/orm.xml";
  const source = mappings(
    Array.from({ length: 512 }, (_, index) => `ActiveOrder${index}`),
  );
  await write(path, source);
  await write(
    "archive/orm.xml",
    mappings(
      Array.from({ length: 512 }, (_, index) => `ArchivedOrder${index}`),
    ),
  );
  const atLimit = await searchJpaProject(repository, { path, source });
  expect(atLimit.kind).toBe("project");
  if (atLimit.kind !== "project")
    throw Error("宣言一覧を取得できませんでした。");
  expect(atLimit.declarations).toHaveLength(1_024);
  expect(atLimit.declarations.at(-1)).toMatchObject({
    line: 513,
    owner: "store.ArchivedOrder511",
  });

  await write("archive/extra.xml", mappings(["LastOrder"]));
  await expect(searchJpaProject(repository, { path, source })).resolves.toEqual(
    { kind: "projectTooMany" },
  );
  const narrowed = await searchJpaProject(repository, {
    path,
    source,
    directory: "active",
  });
  expect(narrowed.kind).toBe("project");
  if (narrowed.kind !== "project")
    throw Error("宣言一覧を取得できませんでした。");
  expect(narrowed.declarations).toHaveLength(512);
  expect(narrowed.declarations.at(-1)).toMatchObject({
    path,
    line: 513,
    owner: "store.ActiveOrder511",
  });
});

it.skipIf(!hasJdkCompiler)(
  "XML のクラス名に結び付く候補が 2,048 件を超えたときは範囲を絞って再検索できる",
  { timeout: 15_000 },
  async (context) => {
    const { repository, write } = await initProject(context);
    const classes = Array.from({ length: 512 }, (_, index) => `Order${index}`);
    const java = [
      "package store;",
      ...classes.map((name) => `class ${name} {}`),
    ].join("\n");
    const xml = "active/resources/orm.xml";
    const source = mappings(classes.slice(0, 510));
    const persistence = "active/resources/persistence.xml";
    await write(xml, source);
    await write(
      persistence,
      `<persistence xmlns="https://jakarta.ee/xml/ns/persistence">
  <persistence-unit name="orders">
    <class>store.Order510</class>
    <class>store.Order511</class>
    <class>store.MissingOrder</class>
  </persistence-unit>
</persistence>`,
    );
    const candidateFiles = ["api", "billing", "reporting", "web"].map(
      (module) => `active/${module}/Orders.java`,
    );
    for (const path of [...candidateFiles, "archive/Orders.java"])
      await write(path, java);

    await expect(
      searchJpaProject(repository, { path: xml, source }),
    ).resolves.toEqual({ kind: "projectTooMany" });
    const narrowed = await searchJpaProject(repository, {
      path: xml,
      source,
      directory: "active",
    });
    expect(narrowed.kind).toBe("project");
    if (narrowed.kind !== "project")
      throw Error("宣言一覧を取得できませんでした。");
    expect(narrowed.javaUnavailable).toBe(false);
    expect(narrowed.skipped).toBe(0);
    expect(
      narrowed.declarations.reduce(
        (count, row) => count + row.candidates.length,
        0,
      ),
    ).toBe(2_048);
    expect(
      narrowed.declarations.filter((row) => row.path === persistence),
    ).toMatchObject([
      { kind: "persistence-unit", name: "orders", candidates: [] },
      {
        kind: "class",
        name: "store.Order510",
        candidates: candidateFiles.map((path) => ({
          path,
          line: 512,
          version: fileTextVersion(java),
        })),
      },
      {
        kind: "class",
        name: "store.Order511",
        candidates: candidateFiles.map((path) => ({
          path,
          line: 513,
          version: fileTextVersion(java),
        })),
      },
      { kind: "class", name: "store.MissingOrder", candidates: [] },
    ]);
  },
);

it("解析を取り消すと、残った XML の一覧を成功結果として返さない", async (context) => {
  const { repository, write } = await initProject(context);
  const path = "orm.xml";
  const source = mappings(["Order"]);
  await write(path, source);
  await write("Order.java", "package store;\nclass Order {}\n");
  const cancelled = Error("検索を中止しました。");
  const controller = new AbortController();
  const javaParser = vi
    .spyOn(java, "javaJpaProjectDeclarations")
    .mockImplementationOnce(async () => {
      controller.abort(cancelled);
      throw cancelled;
    });
  try {
    await expect(
      searchJpaProject(repository, { path, source }, controller.signal),
    ).rejects.toBe(cancelled);
  } finally {
    javaParser.mockRestore();
  }
});
