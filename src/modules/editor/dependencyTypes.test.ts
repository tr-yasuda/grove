import {
  linkSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { expect, it, type TestContext } from "vitest";
import { dependencyTypeFiles } from "./dependencyTypeFiles.ts";
import { inspectDependencyType } from "./dependencyTypes.ts";

function project(context: TestContext) {
  const directory = realpathSync(
    mkdtempSync(join(tmpdir(), "grove-dependency-types-")),
  );
  const root = join(directory, "worktree");
  mkdirSync(root);
  context.onTestFinished(() =>
    rmSync(directory, { recursive: true, force: true }),
  );
  function write(path: string, content: string) {
    const file = join(root, path);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, content);
  }
  function manifest(path: string, options: Record<string, unknown>) {
    write(
      `${path}/package.json`,
      JSON.stringify({ name: "widget", version: "1.2.3", ...options }),
    );
  }
  function inspect(path: string, source: string, specifier = "widget") {
    write(path, "export {};");
    return inspectDependencyType(root, path, {
      source,
      offset: source.lastIndexOf(specifier) + 1,
    });
  }
  return { directory, root, write, manifest, inspect };
}

it("優先候補が作業ツリー外へのリンクなら、親の導入済みの版を表示しない", (context) => {
  const { directory, root, write, manifest, inspect } = project(context);
  write(
    "../external/package.json",
    JSON.stringify({ name: "widget", version: "2.0.0", types: "index.d.ts" }),
  );
  write("../external/index.d.ts", "export declare const outside: true;");
  manifest("node_modules/widget", { types: "index.d.ts" });
  write(
    "node_modules/widget/index.d.ts",
    "export declare const fallback: true;",
  );
  mkdirSync(join(root, "app/node_modules"), { recursive: true });
  symlinkSync(
    join(directory, "external"),
    join(root, "app/node_modules/widget"),
    "dir",
  );
  expect(inspect("app/main.mts", 'import "widget";')).toEqual({
    status: "scope",
  });
});

it("ハードリンクされた優先候補の本文を読まず、親の版も表示しない", (context) => {
  const { root, write, manifest, inspect } = project(context);
  manifest("node_modules/widget", { types: "index.d.ts" });
  manifest("app/node_modules/widget", { types: "index.d.ts" });
  write(
    "node_modules/widget/index.d.ts",
    "export declare const fallback: true;",
  );
  write("../private.d.ts", "export declare const outside: true;");
  linkSync(
    join(root, "../private.d.ts"),
    join(root, "app/node_modules/widget/index.d.ts"),
  );
  expect(inspect("app/main.cts", 'import widget = require("widget");')).toEqual(
    { status: "hardlink" },
  );
});

it("pnpm の実体と preserveSymlinks の指定で、同じ宣言の解決パスが切り替わる", (context) => {
  const { root, write, manifest, inspect } = project(context);
  const declaration = "export { widget } from './detail.mjs';";
  const physical = "app/node_modules/.pnpm/widget@1.2.3/node_modules/widget";
  manifest(physical, { exports: { types: "./index.d.mts" } });
  write(`${physical}/index.d.mts`, declaration);
  symlinkSync(
    ".pnpm/widget@1.2.3/node_modules/widget",
    join(root, "app/node_modules/widget"),
    "dir",
  );
  expect(inspect("app/main.mts", 'import "widget";')).toMatchObject({
    status: "found",
    declarationPath: `${physical}/index.d.mts`,
    content: declaration,
  });
  write(
    "app/tsconfig.json",
    '{"compilerOptions":{"module":"nodenext","preserveSymlinks":true}}',
  );
  expect(inspect("app/main.mts", 'import "widget";')).toMatchObject({
    status: "found",
    declarationPath: "app/node_modules/widget/index.d.mts",
    configPath: "app/tsconfig.json",
    content: declaration,
  });
});

it("親の npm 版より近い版で customConditions と import / require を使い分ける", (context) => {
  const { write, manifest, inspect } = project(context);
  write(
    "tsconfig.json",
    '{"compilerOptions":{"module":"nodenext","allowJs":true,"customConditions":["grove-test"]}}',
  );
  manifest("node_modules/widget", {
    version: "0.1.0",
    exports: { types: "./fallback.d.ts" },
  });
  write(
    "node_modules/widget/fallback.d.ts",
    "export declare const fallback: true;",
  );
  const nested = "app/node_modules/widget";
  manifest(nested, {
    exports: {
      "./features": {
        import: {
          "grove-test": { types: "./development.d.mts" },
          types: "./normal.d.mts",
        },
        require: { types: "./index.d.cts" },
      },
    },
  });
  for (const declaration of [
    "development.d.mts",
    "normal.d.mts",
    "index.d.cts",
  ])
    write(`${nested}/${declaration}`, "export declare const widget: true;");
  const provider = { name: "widget", version: "1.2.3" };
  expect(
    inspect("app/main.mts", 'import { widget } from "widget/features";'),
  ).toMatchObject({
    status: "found",
    provider,
    mode: "import",
    declarationPath: `${nested}/development.d.mts`,
  });
  expect(
    inspect("app/main.cts", 'import widget = require("widget/features");'),
  ).toMatchObject({
    status: "found",
    provider,
    mode: "require",
    declarationPath: `${nested}/index.d.cts`,
  });
  expect(
    inspect("app/require.cjs", 'const widget = require("widget/features");'),
  ).toMatchObject({
    status: "found",
    provider,
    mode: "require",
    declarationPath: `${nested}/index.d.cts`,
  });
  expect(
    inspect("app/dynamic.cjs", 'const widget = import("widget/features");'),
  ).toMatchObject({
    status: "found",
    provider,
    mode: "import",
    declarationPath: `${nested}/development.d.mts`,
  });
});

it("型の提供元を @types の版で表示し、公開されていない内部宣言は開かない", (context) => {
  const { write, manifest, inspect } = project(context);
  manifest("node_modules/widget", { exports: { ".": "./index.js" } });
  write("node_modules/widget/index.js", "throw Error('実行してはいけない');");
  write(
    "node_modules/widget/private.d.ts",
    "export declare const hidden: true;",
  );
  expect(inspect("main.cts", 'import "widget/private";')).toEqual({
    status: "unresolved",
  });
  expect(inspect("main.cts", 'import "widget";')).toEqual({
    status: "noDeclaration",
  });
  manifest("node_modules/@types/widget", {
    name: "@types/widget",
    version: "3.2.1",
    types: "./index.d.ts",
  });
  write(
    "node_modules/@types/widget/index.d.ts",
    "export declare const typeProvider: true;",
  );
  expect(inspect("main.cts", 'import "widget";')).toMatchObject({
    status: "found",
    specifier: "widget",
    declarationPath: "node_modules/@types/widget/index.d.ts",
    provider: { name: "@types/widget", version: "3.2.1" },
  });
});

it("近い設定が対象外なら親の参照先を使い、paths が優先されると依存の別版を開かない", (context) => {
  const { write, manifest, inspect } = project(context);
  write("app/tsconfig.json", '{"files":["another.mts"]}');
  write(
    "tsconfig.json",
    '{"files":[],"references":[{"path":"./options.json"}]}',
  );
  write(
    "options.json",
    '{"include":["app/main.mts"],"extends":"./settings.json"}',
  );
  write(
    "settings.json",
    '{"compilerOptions":{"module":"nodenext","paths":{"widget":["./local.d.ts"]}}}',
  );
  write("local.d.ts", "export declare const substitution: true;");
  manifest("node_modules/widget", { types: "./index.d.ts" });
  write(
    "node_modules/widget/index.d.ts",
    "export declare const installed: true;",
  );
  expect(inspect("app/main.mts", 'import "widget";')).toEqual({
    status: "local",
  });
  write("settings.json", '{"compilerOptions":{"module":"nodenext"}}');
  expect(inspect("app/main.mts", 'import "widget";')).toMatchObject({
    status: "found",
    configPath: "options.json",
  });
});

it("型宣言用のコンパイラー条件を内蔵版に照合する", (context) => {
  const { write, manifest, inspect } = project(context);
  manifest("node_modules/widget", {
    exports: { "types@>=6": "./new.d.ts", types: "./stable.d.ts" },
  });
  write("node_modules/widget/new.d.ts", "export declare const newer: true;");
  write(
    "node_modules/widget/stable.d.ts",
    "export declare const stable: true;",
  );
  expect(inspect("main.mts", 'import "widget";')).toMatchObject({
    status: "found",
    compilerVersion: "5.9.3",
    declarationPath: "node_modules/widget/stable.d.ts",
  });
});

it("調べた依存の入れ替えと、以前なかった優先候補を検出する", (context) => {
  const { root, write } = project(context);
  const declaration = join(root, "node_modules/widget/index.d.ts");
  const previous = "export declare const original: true;";
  write("node_modules/widget/index.d.ts", previous);
  const installed = dependencyTypeFiles(root);
  expect(installed.readFile(declaration)).toBe(previous);
  renameSync(declaration, join(root, "node_modules/widget/backup.d.ts"));
  write(
    "node_modules/widget/index.d.ts",
    "export declare const replacement: true;",
  );
  expect(() => installed.verify()).toThrow("changed");

  const unresolved = dependencyTypeFiles(root);
  const missing = join(root, "app/node_modules/widget/index.d.ts");
  expect(unresolved.fileExists(missing)).toBe(false);
  write(
    "app/node_modules/widget/index.d.ts",
    "export declare const closer: true;",
  );
  expect(() => unresolved.verify()).toThrow("changed");
});

it("判定に必要な設定が不正な場合は、推定の設定に切り替えない", (context) => {
  const { write, manifest, inspect } = project(context);
  write("tsconfig.json", '{"compilerOptions":{"module":"nodenext"');
  manifest("node_modules/widget", { types: "index.d.ts" });
  write("node_modules/widget/index.d.ts", "export declare const widget: true;");
  expect(inspect("main.cts", 'import "widget";')).toEqual({
    status: "configuration",
  });
});

it("types が同じ作業ツリーの別パッケージを参照しても、依存提供元の版として表示しない", (context) => {
  const { root, write, manifest, inspect } = project(context);
  manifest("node_modules/widget", {
    version: "2.0.0",
    types: "../../local.d.ts",
  });
  write("local.d.ts", "export declare const other: true;");
  expect(inspect("main.cts", 'import "widget";')).toEqual({
    status: "packageBoundary",
  });

  manifest("packages/widget", { version: "3.0.0", types: "./index.d.ts" });
  write("packages/widget/index.d.ts", "export declare const linked: true;");
  symlinkSync("../packages/widget", join(root, "node_modules/linked"), "dir");
  expect(inspect("main.cts", 'import "linked";', "linked")).toMatchObject({
    status: "found",
    provider: { name: "widget", version: "3.0.0" },
    declarationPath: "packages/widget/index.d.ts",
  });
  symlinkSync(
    "../../local.d.ts",
    join(root, "packages/widget/redirected.d.ts"),
  );
  manifest("packages/widget", { types: "./redirected.d.ts" });
  expect(inspect("main.cts", 'import "linked";', "linked")).toEqual({
    status: "packageBoundary",
  });
});

it("無関係な paths の範囲外候補は検査せず、選択した import に優先される範囲外候補で止める", (context) => {
  const { write, manifest, inspect } = project(context);
  manifest("node_modules/widget", { types: "index.d.ts" });
  write(
    "node_modules/widget/index.d.ts",
    "export declare const installed: true;",
  );
  write(
    "../node_modules/other/index.d.ts",
    "export declare const outside: true;",
  );
  write(
    "tsconfig.json",
    '{"compilerOptions":{"module":"nodenext","paths":{"other":["../node_modules/other/index.d.ts"]}}}',
  );
  expect(inspect("main.cts", 'import "widget";')).toMatchObject({
    status: "found",
  });
  expect(inspect("main.cts", 'import "other";', "other")).toEqual({
    status: "scope",
  });
});

it("JavaScript に適用される jsconfig.json の条件で宣言を解決する", (context) => {
  const { write, manifest, inspect } = project(context);
  write(
    "jsconfig.json",
    '{"compilerOptions":{"module":"nodenext","customConditions":["worktree"]}}',
  );
  manifest("node_modules/widget", {
    exports: { worktree: "./workspace.d.ts", types: "./default.d.ts" },
  });
  write(
    "node_modules/widget/workspace.d.ts",
    "export declare const configured: true;",
  );
  write(
    "node_modules/widget/default.d.ts",
    "export declare const inferred: true;",
  );
  expect(
    inspect("app/main.cjs", 'const widget = require("widget");'),
  ).toMatchObject({
    status: "found",
    configPath: "jsconfig.json",
    declarationPath: "node_modules/widget/workspace.d.ts",
  });
});

it("typeRoots の明示的な境界外候補を親探索として扱わず停止する", (context) => {
  const { write, manifest, inspect } = project(context);
  write(
    "tsconfig.json",
    '{"compilerOptions":{"module":"esnext","moduleResolution":"classic","typeRoots":["../node_modules/@types","./types"]}}',
  );
  manifest("../node_modules/@types/widget", {
    name: "@types/widget",
    version: "2.0.0",
    types: "./index.d.ts",
  });
  write(
    "../node_modules/@types/widget/index.d.ts",
    "export declare const outside: true;",
  );
  manifest("types/widget", { version: "1.0.0", types: "./index.d.ts" });
  write("types/widget/index.d.ts", "export declare const fallback: true;");
  expect(inspect("main.mts", 'import "widget";')).toEqual({ status: "scope" });
});

it("peerDependencies を持つ作業ツリー内へのリンクから宣言を開く", (context) => {
  const { root, write, manifest, inspect } = project(context);
  manifest("packages/widget", {
    peerDependencies: { peer: "^2.0.0" },
    types: "index.d.ts",
  });
  write("packages/widget/index.d.ts", "export declare const widget: true;");
  manifest("node_modules/peer", { name: "peer", version: "2.0.0" });
  symlinkSync("../packages/widget", join(root, "node_modules/widget"), "dir");
  expect(inspect("main.cts", 'import "widget";')).toMatchObject({
    status: "found",
    provider: { name: "widget", version: "1.2.3" },
    declarationPath: "packages/widget/index.d.ts",
  });
});

it("paths が依存の宣言ファイルを直接指定すると、実体の package.json から版を確認する", (context) => {
  const { write, manifest, inspect } = project(context);
  manifest("node_modules/widget", {});
  write("node_modules/widget/index.d.ts", "export declare const widget: true;");
  write(
    "tsconfig.json",
    '{"compilerOptions":{"module":"nodenext","paths":{"widget":["./node_modules/widget/index.d.ts"]}}}',
  );
  expect(inspect("main.cts", 'import "widget";')).toMatchObject({
    status: "found",
    provider: { name: "widget", version: "1.2.3" },
    declarationPath: "node_modules/widget/index.d.ts",
  });
});

it("モジュール名の前の空白やコメント上では検索を始めない", (context) => {
  const { root, write, manifest, inspect } = project(context);
  manifest("node_modules/widget", { types: "index.d.ts" });
  write("node_modules/widget/index.d.ts", "export declare const widget: true;");
  const source = 'import /* cursor here */ "widget";';
  expect(inspect("main.cts", source)).toMatchObject({ status: "found" });
  for (const offset of [source.indexOf("cursor"), source.indexOf(" ")])
    expect(inspectDependencyType(root, "main.cts", { source, offset })).toEqual(
      { status: "selection" },
    );
});

it("内側の typeRoots に導入された型の提供元と宣言を確認する", (context) => {
  const { write, manifest, inspect } = project(context);
  write(
    "tsconfig.json",
    '{"compilerOptions":{"module":"nodenext","typeRoots":["./unused-types","./types"]}}',
  );
  manifest("types/widget", {
    name: "@types/widget",
    version: "9.8.7",
    types: "index.d.ts",
    peerDependencies: { peer: "^1.0.0" },
  });
  write("types/widget/index.d.ts", "export declare const widget: true;");
  expect(inspect("main.cts", 'import "widget";')).toMatchObject({
    status: "found",
    provider: { name: "@types/widget", version: "9.8.7" },
    declarationPath: "types/widget/index.d.ts",
  });
});

it("同じ名前の TypeScript が生成 JS より優先され、明示 include の対象だけなら設定を適用する", (context) => {
  const { write, manifest, inspect } = project(context);
  const compilerOptions = {
    module: "nodenext",
    allowJs: true,
    customConditions: ["project"],
  };
  write("tsconfig.json", JSON.stringify({ compilerOptions }));
  write("main.ts", "export {};");
  manifest("node_modules/widget", {
    exports: { project: "./project.d.ts", types: "./default.d.ts" },
  });
  write(
    "node_modules/widget/project.d.ts",
    "export declare const configured: true;",
  );
  write(
    "node_modules/widget/default.d.ts",
    "export declare const inferred: true;",
  );
  expect(inspect("main.js", 'import "widget";')).toMatchObject({
    status: "found",
    configPath: undefined,
    declarationPath: "node_modules/widget/default.d.ts",
  });
  write(
    "tsconfig.json",
    JSON.stringify({ compilerOptions, include: ["main.js"] }),
  );
  expect(inspect("main.js", 'import "widget";')).toMatchObject({
    status: "found",
    configPath: "tsconfig.json",
    declarationPath: "node_modules/widget/project.d.ts",
  });
});

it("typeRoots 内でも paths による通常のローカル宣言は依存として表示しない", (context) => {
  const { write, inspect } = project(context);
  write(
    "tsconfig.json",
    '{"compilerOptions":{"module":"nodenext","typeRoots":["./types"],"paths":{"widget":["./types/local/index.d.ts"]}}}',
  );
  write("types/local/index.d.ts", "export declare const local: true;");
  expect(inspect("main.cts", 'import "widget";')).toEqual({ status: "local" });
});

it("型の import や再エクスポートは調べられ、通常の文字列や別の引数は選択として扱わない", (context) => {
  const { write, manifest, inspect } = project(context);
  manifest("node_modules/widget", { types: "index.d.ts" });
  write("node_modules/widget/index.d.ts", "export type Widget = number;");
  for (const source of [
    'type Widget = import("widget").Widget;',
    'export type { Widget } from "widget";',
  ])
    expect(inspect("main.mts", source)).toMatchObject({ status: "found" });
  for (const source of [
    'type Widget = "widget";',
    'const invalid = import("thing", "widget");',
    'const command = "widget";',
  ])
    expect(inspect("main.mts", source)).toEqual({ status: "selection" });
  expect(inspect("main.mts", 'import "./widget";')).toEqual({
    status: "local",
  });
});

it("存在しない元ファイル、対応しないファイル、本文の上限を区別する", (context) => {
  const { root, inspect } = project(context);
  const request = { source: 'import "widget";', offset: 10 };
  expect(inspectDependencyType(root, "missing.mts", request)).toEqual({
    status: "unreadable",
  });
  expect(inspect("README.md", request.source)).toEqual({ status: "selection" });
  expect(
    inspectDependencyType(root, "missing.mts", { ...request, offset: -1 }),
  ).toEqual({ status: "selection" });
  expect(
    inspectDependencyType(root, "missing.mts", {
      ...request,
      source: request.source + "あ".repeat(350_000),
    }),
  ).toEqual({ status: "limit" });
});

it("最寄りの宣言を読み取れない場合に別版を開かず、上限超過と区別する", (context) => {
  const { root, manifest, write, inspect } = project(context);
  const entry = "app/node_modules/widget/index.d.ts";
  manifest("app/node_modules/widget", { types: "index.d.ts" });
  manifest("node_modules/widget", { version: "8.0.0", types: "index.d.ts" });
  write("node_modules/widget/index.d.ts", "export declare const parent: true;");
  writeFileSync(join(root, entry), Buffer.from([0xff, 0xfe]));
  expect(inspect("app/main.mts", 'import "widget";')).toEqual({
    status: "unreadable",
  });
  write(entry, "x".repeat(1024 * 1024 + 1));
  expect(inspect("app/main.mts", 'import "widget";')).toEqual({
    status: "limit",
  });
});

it("別パッケージが返した packageId に出所の一致がなければ版を表示しない", (context) => {
  const { manifest, write, inspect } = project(context);
  manifest("node_modules/widget", { types: "../sibling/index.d.ts" });
  manifest("node_modules/sibling", {
    name: "sibling",
    version: "1.2.3",
    types: "index.d.ts",
  });
  write(
    "node_modules/sibling/index.d.ts",
    "export declare const sibling: true;",
  );
  expect(inspect("main.cts", 'import "widget";')).toEqual({
    status: "packageBoundary",
  });
});

it("版がないパッケージや条件なしの Node10 解決について分かる範囲を表示する", (context) => {
  const { manifest, write, inspect } = project(context);
  write(
    "tsconfig.json",
    '{"compilerOptions":{"module":"commonjs","moduleResolution":"node10"}}',
  );
  manifest("node_modules/widget", { version: null, types: "index.d.ts" });
  write("node_modules/widget/index.d.ts", "export declare const widget: true;");
  expect(inspect("main.ts", 'import "widget";')).toMatchObject({
    status: "found",
    provider: undefined,
    mode: undefined,
    declarationPath: "node_modules/widget/index.d.ts",
  });
});

it("循環や無効な設定を解決済みとみなさず、無関係な参照を通過できる", (context) => {
  const { manifest, write, inspect } = project(context);
  manifest("node_modules/widget", { types: "index.d.ts" });
  write("node_modules/widget/index.d.ts", "export declare const widget: true;");
  write("tsconfig.json", '{"compilerOptions":{"module":"invalid"}}');
  expect(inspect("main.mts", 'import "widget";')).toEqual({
    status: "configuration",
  });
  write(
    "tsconfig.json",
    '{"files":[],"references":[{"path":"./other.json"},{"path":"./also.json"}]}',
  );
  write("other.json", '{"files":[],"references":[{"path":"./tsconfig.json"}]}');
  write("also.json", '{"files":["another.ts"]}');
  expect(inspect("main.mts", 'import "widget";')).toMatchObject({
    status: "found",
    configPath: undefined,
  });
});

it("多数の設定参照を調べきれないとき、設定不明のまま宣言を開かない", (context) => {
  const { manifest, write, inspect } = project(context);
  manifest("node_modules/widget", { types: "index.d.ts" });
  write("node_modules/widget/index.d.ts", "export declare const widget: true;");
  const references = Array.from({ length: 64 }, (_, index) => ({
    path: `./config-${index}.json`,
  }));
  write("tsconfig.json", JSON.stringify({ files: [], references }));
  for (const { path } of references) write(path, '{"files":["different.ts"]}');
  expect(inspect("main.mts", 'import "widget";')).toEqual({ status: "limit" });
});

it("マニフェストのない依存は版を推測せず、パッケージディレクトリのない宣言は開かない", (context) => {
  const { write, inspect } = project(context);
  write("node_modules/widget/index.d.ts", "export declare const widget: true;");
  expect(inspect("main.cts", 'import "widget";')).toMatchObject({
    status: "found",
    provider: undefined,
  });
  write("node_modules/other.d.ts", "export declare const loose: true;");
  expect(inspect("main.cts", 'import "other";', "other")).toEqual({
    status: "packageBoundary",
  });
});
