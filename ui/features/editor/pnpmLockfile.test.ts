import { expect, test } from "vitest";
import { pnpmPaths, readPnpmLockfile } from "./pnpmLockfile.ts";
import {
  MAX_PNPM_LOCKFILE_CODE_UNITS,
  MAX_PNPM_PATH_RESULTS,
} from "./pnpmPathsProtocol.ts";

function graph(text: string) {
  const parsed = readPnpmLockfile(text);
  if ("error" in parsed) throw new Error(parsed.error);
  return parsed.lockfile;
}

const projectDocument = `lockfileVersion: '9.0'
importers:
  .:
    devDependencies:
      main:
        version: 1.0.0
  packages/app:
    dependencies:
      main:
        version: 2.0.0
snapshots:
  main@1.0.0:
    dependencies:
      target: 1.0.0
  main@2.0.0:
    optionalDependencies:
      target: 2.0.0
  target@1.0.0: {}
  target@2.0.0: {}
`;

test("起動用文書を除き選択したワークスペースを起点にする", () => {
  const lockfile = graph(`---
lockfileVersion: '9.0'
importers:
  .:
    packageManagerDependencies:
      pnpm:
        version: 12.30.1
snapshots:
  pnpm@12.30.1: {}
  target@0.1.0: {}
---
${projectDocument}`);
  expect([...lockfile.importers.keys()]).toEqual([".", "packages/app"]);
  expect(pnpmPaths(lockfile, ".", "pnpm")).toEqual({
    paths: [],
    unresolved: 0,
    limited: false,
    excludedLinks: false,
    legacyPlatformVariants: false,
  });
  expect(pnpmPaths(lockfile, ".", "target")?.paths[0]).toMatchObject([
    { resolved: "main@1.0.0", kind: "development" },
    { resolved: "target@1.0.0", kind: "runtime" },
  ]);
  expect(pnpmPaths(lockfile, "packages/app", "target")?.paths[0]).toMatchObject(
    [
      { resolved: "main@2.0.0", kind: "runtime" },
      { resolved: "target@2.0.0", kind: "optional" },
    ],
  );
});

test("共有先への別経路と peer の組み合わせごとの版を区別する", () => {
  const lockfile = graph(`lockfileVersion: '9.0'
importers:
  .:
    dependencies:
      first:
        version: 1.0.0
      second:
        version: 1.0.0
      third:
        version: 1.0.0
snapshots:
  first@1.0.0:
    dependencies:
      plugin: 1.0.0(host@1.0.0)
  second@1.0.0:
    dependencies:
      plugin: 1.0.0(host@1.0.0)
  third@1.0.0:
    dependencies:
      plugin: 1.0.0(host@2.0.0)
  plugin@1.0.0(host@1.0.0):
    dependencies:
      target: 1.0.0
  plugin@1.0.0(host@2.0.0):
    dependencies:
      target: 2.0.0
  target@1.0.0: {}
  target@2.0.0: {}
`);
  const paths = pnpmPaths(lockfile, ".", "target")?.paths.map((path) =>
    path.map((step) => step.resolved),
  );
  expect(paths).toEqual([
    ["first@1.0.0", "plugin@1.0.0(host@1.0.0)", "target@1.0.0"],
    ["second@1.0.0", "plugin@1.0.0(host@1.0.0)", "target@1.0.0"],
    ["third@1.0.0", "plugin@1.0.0(host@2.0.0)", "target@2.0.0"],
  ]);
  expect(pnpmPaths(lockfile, ".", "target@2.0.0")?.paths).toHaveLength(1);
});

test("workspace リンクと npm の別名をたどり開発専用の参照を除く", () => {
  const lockfile = graph(`lockfileVersion: '9.0'
importers:
  packages/app:
    dependencies:
      lib:
        specifier: workspace:*
        version: link:../lib
  packages/lib:
    dependencies:
      internal-alias:
        specifier: npm:@example/internal@^2
        version: '@example/internal@2.0.0'
    devDependencies:
      dev-helper:
        version: 1.0.0
snapshots:
  '@example/internal@2.0.0':
    dependencies:
      local: link:packages/lib
  dev-helper@1.0.0: {}
`);
  expect(
    pnpmPaths(lockfile, "packages/app", "@example/internal")?.paths,
  ).toEqual([
    [
      { resolved: "lib", kind: "runtime", linkPath: "packages/lib" },
      {
        resolved: "@example/internal@2.0.0",
        kind: "runtime",
        alias: "internal-alias",
      },
    ],
  ]);
  expect(
    pnpmPaths(lockfile, "packages/app", "internal-alias")?.paths,
  ).toHaveLength(1);
  expect(pnpmPaths(lockfile, "packages/app", "dev-helper")?.paths).toHaveLength(
    0,
  );
  expect(pnpmPaths(lockfile, "packages/lib", "dev-helper")?.paths).toHaveLength(
    1,
  );
});

test("循環と見つからない参照が別版への経路を生まない", () => {
  const lockfile = graph(`lockfileVersion: '9.0'
importers:
  .:
    dependencies:
      cycle:
        version: 1.0.0
      wrapper:
        version: 1.0.0(host@2.0.0)
      unresolved:
        version: link:../elsewhere
snapshots:
  cycle@1.0.0:
    dependencies:
      second: 1.0.0
  second@1.0.0:
    dependencies:
      cycle: 1.0.0
      target: 1.0.0
  wrapper@1.0.0:
    dependencies:
      target: 2.0.0
  wrapper@1.0.0(host@1.0.0):
    dependencies:
      target: 3.0.0
  target@1.0.0: {}
  target@2.0.0: {}
  target@3.0.0: {}
`);
  const result = pnpmPaths(lockfile, ".", "target");
  expect(result?.unresolved).toBe(2);
  expect(result?.limited).toBe(false);
  expect(
    result?.paths.map((path) => path.map((step) => step.resolved)),
  ).toEqual([["cycle@1.0.0", "second@1.0.0", "target@1.0.0"]]);
});

test("公開ディレクトリへのリンクを実名と別名で検索し起点への循環を省く", () => {
  const text = `lockfileVersion: '9.0'
importers:
  packages/app:
    dependencies:
      nickname:
        specifier: workspace:@example/lib@*
        version: link:../lib/dist
      target:
        version: 1.0.0
  packages/lib:
    publishDirectory: dist
    dependencies:
      other-name:
        specifier: workspace:app@*
        version: link:../app
      target:
        version: 1.0.0
snapshots:
  target@1.0.0: {}
`;
  const lockfile = graph(text);
  const expectedLink = {
    resolved: "@example/lib",
    linkPath: "packages/lib/dist",
    alias: "nickname",
    kind: "runtime",
  };
  expect(pnpmPaths(lockfile, "packages/app", "@example/lib")?.paths).toEqual([
    [expectedLink],
  ]);
  expect(pnpmPaths(lockfile, "packages/app", "nickname")?.paths).toEqual([
    [expectedLink],
  ]);
  expect(
    pnpmPaths(lockfile, "packages/app", "target")?.paths.map((path) =>
      path.map((step) => step.resolved),
    ),
  ).toEqual([["@example/lib", "target@1.0.0"], ["target@1.0.0"]]);
  expect(pnpmPaths(lockfile, "packages/app", "other-name")?.paths).toEqual([
    [
      expectedLink,
      {
        resolved: "app",
        alias: "other-name",
        linkPath: "packages/app",
        kind: "runtime",
      },
    ],
  ]);

  const conflict = graph(
    text.replace("snapshots:", "  packages/lib/dist: {}\nsnapshots:"),
  );
  expect(pnpmPaths(conflict, "packages/app", "nickname")).toMatchObject({
    paths: [[expectedLink]],
    unresolved: 1,
  });
  const linkDirectoryOff = graph(
    text.replace(
      "publishDirectory: dist",
      "publishDirectory: dist\n    linkDirectory: false",
    ),
  );
  expect(pnpmPaths(linkDirectoryOff, "packages/app", "nickname")).toMatchObject(
    { paths: [[expectedLink]], unresolved: 1 },
  );
});

test.each(["npm:@example/lib@1.0.0", "catalog:", "catalog:tools"])(
  "%s の別名からリンク先の実名でも検索できる",
  (specifier) => {
    const lockfile = graph(`lockfileVersion: '9.0'
catalogs:
  default:
    nickname: {specifier: 'npm:@example/lib@1.0.0', version: 1.0.0}
  tools:
    nickname: {specifier: 'npm:@example/lib@1.0.0', version: 1.0.0}
importers:
  .:
    dependencies:
      nickname: {specifier: '${specifier}', version: 'link:packages/lib'}
  packages/lib: {}
`);
    expect(pnpmPaths(lockfile, ".", "@example/lib")?.paths).toEqual([
      [
        {
          resolved: "@example/lib",
          alias: "nickname",
          linkPath: "packages/lib",
          kind: "runtime",
        },
      ],
    ]);
  },
);

test("ロックファイルに記録された非 importer リンクを終点まで表示する", () => {
  const lockfile = graph(`lockfileVersion: '9.0'
importers:
  .:
    dependencies:
      sibling: {version: 'link:../sibling'}
      tools: {version: 1.0.0}
snapshots:
  tools@1.0.0:
    dependencies:
      types: link:<root>/types
`);
  expect(pnpmPaths(lockfile, ".", "sibling")).toMatchObject({
    paths: [[{ resolved: "sibling", linkPath: "../sibling" }]],
    unresolved: 2,
  });
  expect(pnpmPaths(lockfile, ".", "types")).toMatchObject({
    paths: [
      [
        { resolved: "tools@1.0.0" },
        { resolved: "types", linkPath: "<root>/types" },
      ],
    ],
    unresolved: 2,
  });
});

test("旧形式のプラットフォームに限定された依存を含む結果に注記する", () => {
  const lockfile = graph(`lockfileVersion: '9.0'
importers:
  .:
    dependencies:
      image: {version: 1.0.0}
snapshots:
  image@1.0.0: {}
  image@1.0.0/variants/linux-x64:
    dependencies:
      codecs: 2.0.0
  codecs@2.0.0: {}
`);
  expect(pnpmPaths(lockfile, ".", "codecs")).toMatchObject({
    paths: [],
    legacyPlatformVariants: true,
  });
});

test("YAML 構文エラーと未対応の形式を空の結果と区別する", () => {
  expect(readPnpmLockfile("importers: [")).toEqual({ error: "yaml" });
  expect(readPnpmLockfile("lockfileVersion: '6.0'")).toEqual({
    error: "format",
  });
  const empty = graph("lockfileVersion: '9.0'\nimporters:\n  .: {}\n");
  expect(pnpmPaths(empty, ".", "target")).toEqual({
    paths: [],
    unresolved: 0,
    limited: false,
    excludedLinks: false,
    legacyPlatformVariants: false,
  });
  const withoutLinks = graph(
    "lockfileVersion: '9.0'\nsettings: {excludeLinksFromLockfile: true}\nimporters:\n  .: {}\n",
  );
  expect(pnpmPaths(withoutLinks, ".", "target")?.excludedLinks).toBe(true);
});

test("入力と表示に上限を適用し省略した経路があることを返す", () => {
  expect(
    readPnpmLockfile("x".repeat(MAX_PNPM_LOCKFILE_CODE_UNITS + 1)),
  ).toEqual({
    error: "size",
  });
  const entries = Array.from(
    { length: MAX_PNPM_PATH_RESULTS + 1 },
    (_, i) => `      route-${i}: {version: 1.0.0}`,
  );
  const snapshots = entries.map(
    (_, i) => `  route-${i}@1.0.0: {dependencies: {target: 1.0.0}}`,
  );
  const lockfile = graph(`lockfileVersion: '9.0'
importers:
  .:
    dependencies:
${entries.join("\n")}
snapshots:
${snapshots.join("\n")}
  target@1.0.0: {}
`);
  const result = pnpmPaths(lockfile, ".", "target");
  expect(result?.paths).toHaveLength(MAX_PNPM_PATH_RESULTS);
  expect(result?.limited).toBe(true);
  expect(result?.unresolved).toBe(0);
});

test("ワークスペースは1,000プロジェクトまで読み込み、超えた場合は件数上限を返す", () => {
  const full =
    "lockfileVersion: '9.0'\nimporters:\n" +
    Array.from(
      { length: 1_000 },
      (_, index) => `  apps/app-${index}: {}\n`,
    ).join("");
  expect(graph(full).importers.size).toBe(1_000);
  expect(readPnpmLockfile(full + "  apps/extra: {}\n")).toEqual({
    error: "project-limit",
  });
});

test.each([
  "importers: []",
  "importers: {}",
  "importers:\n  42: {}",
  "importers:\n  .: 42",
  "importers:\n  .: {}\nsnapshots: []",
  "importers:\n  .:\n    configDependencies: {}",
  "importers:\n  .:\n    packageManagerDependencies: {}",
])("v9 でもプロジェクト用の構造を欠く %s は形式エラーにする", (body) => {
  expect(readPnpmLockfile(`lockfileVersion: '9.0'\n${body}\n`)).toEqual({
    error: "format",
  });
});

test("旧形式の packages の variant 情報と、パス名に variants を含む通常ファイルを区別する", () => {
  const common = `lockfileVersion: '9.0'
importers:
  .:
    dependencies:
      renderer:
        version: 1.0.0
      regular:
        version: file:vendors/variants/package.tgz
snapshots:
  renderer@1.0.0: {}
  regular@file:vendors/variants/package.tgz: {}
`;
  expect(pnpmPaths(graph(common), ".", "regular")).toMatchObject({
    paths: [
      [
        {
          resolved: "regular@file:vendors/variants/package.tgz",
          kind: "runtime",
        },
      ],
    ],
    legacyPlatformVariants: false,
  });
  const variants =
    common +
    "packages:\n  renderer@1.0.0:\n    resolution:\n      variants: {}\n";
  expect(pnpmPaths(graph(variants), ".", "regular")).toMatchObject({
    legacyPlatformVariants: true,
  });
});

test("解決できない依存グループを数え、解析できた任意依存の経路を残す", () => {
  const lockfile = graph(`lockfileVersion: '9.0'
importers:
  .:
    dependencies: []
    devDependencies:
      emptyLink:
        version: 'link:'
    optionalDependencies:
      types:
        version: 1.0.0
snapshots:
  types@1.0.0: {}
`);
  expect(pnpmPaths(lockfile, ".", "types")).toMatchObject({
    paths: [[{ resolved: "types@1.0.0", kind: "optional" }]],
    unresolved: 2,
    limited: false,
  });
});

test("長い依存チェーンを上限で打ち切っても、それ以前に確認できた経路を残す", () => {
  const lockfile = graph(`lockfileVersion: '9.0'
importers:
  .:
    dependencies:
      target:
        version: 1.0.0
      node1:
        version: 1.0.0
snapshots:
  target@1.0.0: {}
${Array.from({ length: 65 }, (_, index) => {
  const node = index + 1;
  const child = node === 65 ? "target" : `node${node + 1}`;
  return `  node${node}@1.0.0:\n    dependencies:\n      ${child}: 1.0.0\n`;
}).join("")}`);
  expect(pnpmPaths(lockfile, ".", "target")).toMatchObject({
    paths: [[{ resolved: "target@1.0.0", kind: "runtime" }]],
    unresolved: 0,
    limited: true,
  });
});

test("共有依存を経由して起点へ循環する多数の経路は、探索上限に達したことを返す", () => {
  const declarations = Array.from(
    { length: 17 },
    (_, index) => `node${index + 1}`,
  );
  const snapshots = declarations.map((name, index) => {
    const downstream = declarations[index + 1];
    const reference = downstream ? `${downstream}@1.0.0` : "link:.";
    return `  ${name}@1.0.0:\n    dependencies:\n      first: ${reference}\n      second: ${reference}\n`;
  });
  const lockfile = graph(`lockfileVersion: '9.0'
importers:
  .:
    dependencies:
      target:
        version: 1.0.0
      node1:
        version: 1.0.0
snapshots:
  target@1.0.0: {}
${snapshots.join("")}`);
  expect(pnpmPaths(lockfile, ".", "target")).toMatchObject({
    paths: [[{ resolved: "target@1.0.0", kind: "runtime" }]],
    limited: true,
  });
});
