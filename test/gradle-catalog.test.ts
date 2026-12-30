import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, expect, test, vi } from "vitest";
import * as checkoutFiles from "../src/modules/git/files.ts";
import { deferred } from "./deferred.ts";
import { fileTextVersion } from "../src/modules/editor/location.ts";
import { dispatchDesktopRequest } from "../src/platform/desktopRequests.ts";
import { Service } from "../src/service.ts";
import { testGitIdentity } from "./fixtures/gitIdentity.ts";

const path = "app/build.gradle.kts";
const catalogPath = "gradle/libs.versions.toml";
const source = "dependencies { implementation(libs.http.client) }\n";
const catalog = '[libraries]\nhttp-client = "com.example:http-client:1.0"\n';

async function fixture() {
  const scratch = await mkdtemp(join(tmpdir(), "grove-gradle-catalog-"));
  vi.stubEnv("ADE_WORKTREES", join(scratch, "trees"));
  const repository = join(scratch, "repo");
  const write = async (root: string, path: string, content: string) => {
    const target = join(root, path);
    await mkdir(dirname(target), { recursive: true });
    await writeFile(target, content);
  };
  await write(repository, "settings.gradle.kts", 'include("app")\n');
  await write(repository, path, source);
  await write(repository, catalogPath, catalog);
  const git = (...args: string[]) =>
    execFileSync("git", args, { cwd: repository });
  git("init", "-q");
  git("add", ".");
  git(...testGitIdentity, "commit", "-qm", "Initial");
  const service = new Service(join(scratch, "profile.sqlite"), () => {});
  const session = await service.api.create(repository, "依存を読む");
  const cwd = service.store.get(session.id).cwd;
  const dispatch = (method: string, args: unknown[]) =>
    dispatchDesktopRequest(
      {
        ...service.api,
        choose: async () => undefined,
        flushDraftStorage: () => {},
        reloadRenderer: async () => {},
        setDialogLanguage: () => {},
        pluginCatalog: async () => "",
        terminal: async () => {},
        input: () => {},
        terminalDrained: () => {},
      },
      method,
      args,
    );
  return {
    cwd,
    dispatch,
    write: (path: string, content: string) => write(cwd, path, content),
    search: (
      path = "app/build.gradle.kts",
      sourceText = source,
      line = 1,
      column = 41,
    ) =>
      dispatch("gradleCatalog", [
        session.id,
        path,
        fileTextVersion(sourceText),
        line,
        column,
      ]),
    cleanup: async () => {
      await service.shutdown();
      await rm(scratch, { recursive: true, force: true });
    },
  };
}

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

test("サブプロジェクトの Gradle スクリプトから既定カタログの別名宣言へ移動する", async () => {
  const { search, dispatch, cleanup } = await fixture();
  try {
    const result = await search();
    expect(result).toMatchObject({
      kind: "found",
      declaration: {
        key: "http-client",
        location: { path: catalogPath, line: 2, column: 1 },
      },
    });
    if (result?.kind !== "found" || !("declaration" in result))
      throw Error("宣言を取得できませんでした。");
    expect(
      await dispatch("readWorktreeLocation", [result.declaration.location]),
    ).toEqual({
      content: catalog,
    });
  } finally {
    await cleanup();
  }
});

test("プラグイン別名からプラグインと版キーの宣言へ移動する", async () => {
  const { search, write, dispatch, cleanup } = await fixture();
  try {
    const script = "plugins { alias(libs.plugins.http.client) apply false }\n";
    const withPlugin = [
      "[versions]",
      'http-base = "1.0"',
      "[plugins]",
      'http-client = { id = "example.http", version.ref = "http_base" }',
    ].join("\n");
    await write(path, script);
    await write(catalogPath, withPlugin);
    const result = await search(path, script, 1, 35);
    expect(result).toMatchObject({
      kind: "found",
      section: "plugins",
      declaration: {
        key: "http-client",
        location: { path: catalogPath, line: 4, column: 1 },
      },
      version: {
        kind: "found",
        key: "http-base",
        location: { path: catalogPath, line: 2, column: 1 },
      },
    });
    for (const location of [
      result.declaration.location,
      result.version.location,
    ])
      expect(await dispatch("readWorktreeLocation", [location])).toEqual({
        content: withPlugin,
      });
  } finally {
    await cleanup();
  }
});

test("同名のライブラリやプラグインがあってもバンドルの宣言へ移動する", async () => {
  const { search, write, dispatch, cleanup } = await fixture();
  try {
    const groovyPath = "app/build.gradle";
    const script = "def bundled = libs.bundles.http.client\n";
    const withBundle = [
      "[libraries]",
      'http-client = "example:client:1.0"',
      "[plugins]",
      'http-client = "example.http:1.0"',
      "[bundles]",
      'http-client = ["http-client"]',
    ].join("\n");
    await write(groovyPath, script);
    await write(catalogPath, withBundle);
    const result = await search(groovyPath, script, 1, 33);
    expect(result).toMatchObject({
      kind: "found",
      section: "bundles",
      declaration: {
        key: "http-client",
        location: { path: catalogPath, line: 6, column: 1 },
      },
    });
    expect(result.version).toBeUndefined();
    expect(
      await dispatch("readWorktreeLocation", [result.declaration.location]),
    ).toEqual({ content: withBundle });
    expect(
      await dispatch("readWorktreeLocation", [
        { ...result.declaration.location, line: 4 },
      ]),
    ).toBeUndefined();
  } finally {
    await cleanup();
  }
});

test("別名を宣言する行と正規化した version.ref の宣言行を区別する", async () => {
  const { search, write, cleanup } = await fixture();
  try {
    await write(
      catalogPath,
      [
        "[versions]",
        'http-base = { strictly = "[1.0,2.0)", prefer = "1.3" }',
        "",
        "[libraries]",
        '  "http_client".module = "com.example:http-client"',
        '  "http_client".version.ref = "http_base"',
      ].join("\r\n"),
    );
    expect(await search()).toMatchObject({
      kind: "found",
      declaration: { key: "http_client", location: { line: 5, column: 3 } },
      version: {
        kind: "found",
        key: "http-base",
        location: { line: 2, column: 1 },
      },
    });
  } finally {
    await cleanup();
  }
});

test.each([
  ['http-base = "1.0"\nhttp_base = "2.0"', "ambiguous"],
  ['other = "2.0"', "missing"],
  ["http-base = 42", "unsupported"],
])(
  "version.ref の宣言が %s の場合もライブラリの宣言は開ける",
  async (versions, kind) => {
    const { search, write, cleanup } = await fixture();
    try {
      await write(
        catalogPath,
        "[versions]\n" +
          versions +
          '\n[libraries]\nhttp-client = { module = "com.example:http-client", version.ref = "http-base" }\n',
      );
      expect(await search()).toMatchObject({
        kind: "found",
        declaration: { key: "http-client" },
        version: { kind, key: "http-base" },
      });
    } finally {
      await cleanup();
    }
  },
);

test("入れ子ビルドの設定が追加された後は外側で検索した宣言を開かない", async () => {
  const { search, write, dispatch, cleanup } = await fixture();
  try {
    const outer = await search();
    expect(outer.kind).toBe("found");
    await write("app/settings.gradle", "rootProject.name = 'nested'\n");
    expect(
      await dispatch("readWorktreeLocation", [outer.declaration.location]),
    ).toBeUndefined();
    expect(await search()).toEqual({
      kind: "missingCatalog",
      path: "app/gradle/libs.versions.toml",
    });
    await write("app/gradle/libs.versions.toml", "\n" + catalog);
    expect(await search()).toMatchObject({
      kind: "found",
      declaration: {
        location: { path: "app/gradle/libs.versions.toml", line: 3 },
      },
    });
    await write("buildSrc/build.gradle", source);
    expect(await search("buildSrc/build.gradle")).toEqual({
      kind: "unknownBuild",
    });
  } finally {
    await cleanup();
  }
});

test("別名の検索後に参照元かカタログが変わると行を開けない", async () => {
  const { search, write, dispatch, cleanup } = await fixture();
  try {
    const found = await search();
    expect(found.kind).toBe("found");
    await write(catalogPath, "\n" + catalog);
    expect(
      await dispatch("readWorktreeLocation", [found.declaration.location]),
    ).toBeUndefined();
    await write(catalogPath, catalog);
    await write(path, source.replace("libs.http.client", "libs.http.other"));
    expect(await search()).toEqual({ kind: "stale" });
    expect(
      await dispatch("readWorktreeLocation", [found.declaration.location]),
    ).toBeUndefined();
  } finally {
    await cleanup();
  }
});

test("既定カタログの拡張名を設定で変更すると検索済みの宣言は開けない", async () => {
  const { search, write, dispatch, cleanup } = await fixture();
  try {
    const found = await search();
    expect(found.kind).toBe("found");
    await write(
      "settings.gradle.kts",
      `dependencyResolutionManagement {
  defaultLibrariesExtensionName.set("defaults")
  versionCatalogs { create("libs") { from(files("custom.versions.toml")) } }
}
include("app")
`,
    );
    expect(
      await dispatch("readWorktreeLocation", [found.declaration.location]),
    ).toBeUndefined();
    expect(await search()).toEqual({
      kind: "customCatalog",
      path: catalogPath,
    });
  } finally {
    await cleanup();
  }
});

test("移動の読込中に子ビルドができると外側のカタログを開かない", async () => {
  const { search, write, dispatch, cleanup } = await fixture();
  const resume = deferred<void>();
  try {
    const found = await search();
    expect(found.kind).toBe("found");
    const read = checkoutFiles.read;
    const reading = deferred<void>();
    vi.spyOn(checkoutFiles, "read").mockImplementation(async (...args) => {
      if (args[1] === catalogPath && args[2] === undefined) {
        reading.resolve();
        await resume.promise;
      }
      return read(...args);
    });
    const open = dispatch("readWorktreeLocation", [found.declaration.location]);
    await reading.promise;
    await write("app/settings.gradle", "rootProject.name = 'new-build'\n");
    resume.resolve();
    expect(await open).toBeUndefined();
  } finally {
    resume.resolve();
    await cleanup();
  }
});

test("指定した宣言の前後やスクリプト以外のファイルからは検索しない", async () => {
  const { search, write, cleanup } = await fixture();
  try {
    await write("notes.txt", source);
    expect(await search("notes.txt")).toEqual({ kind: "noReference" });
    expect(await search(path, source, 1, 3)).toEqual({ kind: "noReference" });
    expect(await search(path, source, 1, source.length + 1)).toEqual({
      kind: "noReference",
    });
    expect(await search(path, source, 5, 1)).toEqual({ kind: "noReference" });
  } finally {
    await cleanup();
  }
});

test("TOML 構文エラーとライブラリ別名の衝突はカタログを示して移動を止める", async () => {
  const { search, write, cleanup } = await fixture();
  try {
    await write(catalogPath, catalog + "unclosed = {\n");
    expect(await search()).toEqual({
      kind: "invalidCatalog",
      path: catalogPath,
    });
    await write(catalogPath, catalog + 'http_client = "example:wrong:2.0"\n');
    expect(await search()).toEqual({
      kind: "ambiguousAlias",
      path: catalogPath,
    });
  } finally {
    await cleanup();
  }
});

test("ライブラリ行と版キー行は同じカタログ内でも独立して再照合する", async () => {
  const { search, write, dispatch, cleanup } = await fixture();
  try {
    const withVersion = [
      "[versions]",
      'http-base = "1.0"',
      "[libraries]",
      'http-client = { module = "example:client", version.ref = "http-base" }',
    ].join("\n");
    await write(catalogPath, withVersion);
    const found = await search();
    expect(found.version).toMatchObject({
      kind: "found",
      location: { line: 2 },
    });
    expect(
      await dispatch("readWorktreeLocation", [found.version.location]),
    ).toEqual({ content: withVersion });
    expect(
      await dispatch("readWorktreeLocation", [
        {
          ...found.version.location,
          line: 1,
        },
      ]),
    ).toBeUndefined();
  } finally {
    await cleanup();
  }
});

test("カタログとビルド設定のシンボリックリンクから宣言を開かない", async () => {
  const { cwd, search, write, cleanup } = await fixture();
  try {
    await write("gradle/other.versions.toml", catalog);
    await rm(join(cwd, catalogPath));
    await symlink("other.versions.toml", join(cwd, catalogPath));
    expect(await search()).toEqual({ kind: "unreadable", path: catalogPath });
    await rm(join(cwd, "settings.gradle.kts"));
    await write("settings-target.gradle.kts", 'include("app")');
    await symlink(
      "settings-target.gradle.kts",
      join(cwd, "settings.gradle.kts"),
    );
    expect(await search()).toEqual({ kind: "unknownBuild" });
  } finally {
    await cleanup();
  }
});
