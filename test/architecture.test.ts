import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { isBuiltin } from "node:module";
import { join, posix, sep } from "node:path";
import { test } from "vitest";
import * as ts from "typescript/ast";
import { API } from "typescript/sync";

function rendererAssetUrl(node: ts.NewExpression) {
  if (!ts.isIdentifier(node.expression) || node.expression.text !== "URL") {
    return;
  }
  const [url, base] = node.arguments ?? [];
  if (
    url &&
    ts.isStringLiteralLikeNode(url) &&
    base &&
    ts.isPropertyAccessExpression(base) &&
    base.name.text === "url" &&
    ts.isMetaProperty(base.expression) &&
    base.expression.keywordToken === ts.SyntaxKind.ImportKeyword
  ) {
    return url.text;
  }
}

// Only explicit type references may cross the renderer / main boundary.
// Inspect source before TS elides imports, including re-exports and lazy imports.
function runtimeReferences(api: API, file: string, source: string) {
  const specifiers: string[] = [];
  const assetUrls: string[] = [];
  function record(expression: ts.Expression) {
    assert(
      ts.isStringLiteralLikeNode(expression),
      `${file}: computed import cannot be checked`,
    );
    specifiers.push(expression.text.split("?")[0]);
  }
  function visit(node: ts.Node) {
    if (ts.isImportDeclaration(node)) {
      const clause = node.importClause;
      const bindings = clause?.namedBindings;
      if (
        clause?.phaseModifier === ts.SyntaxKind.TypeKeyword ||
        (!clause?.name &&
          bindings &&
          ts.isNamedImports(bindings) &&
          bindings.elements.length &&
          bindings.elements.every((binding) => binding.isTypeOnly))
      )
        return;
      record(node.moduleSpecifier);
    } else if (ts.isExportDeclaration(node) && node.moduleSpecifier) {
      const bindings = node.exportClause;
      if (
        node.isTypeOnly ||
        (bindings &&
          ts.isNamedExports(bindings) &&
          bindings.elements.length &&
          bindings.elements.every((binding) => binding.isTypeOnly))
      )
        return;
      record(node.moduleSpecifier);
    } else if (
      ts.isImportEqualsDeclaration(node) &&
      !node.isTypeOnly &&
      ts.isExternalModuleReference(node.moduleReference)
    ) {
      record(node.moduleReference.expression);
    } else if (
      ts.isCallExpression(node) &&
      (node.expression.kind === ts.SyntaxKind.ImportKeyword ||
        (ts.isIdentifier(node.expression) &&
          node.expression.text === "require"))
    ) {
      record(node.arguments[0]);
    } else if (file.startsWith("ui/") && ts.isNewExpression(node)) {
      const url = rendererAssetUrl(node);
      if (url && (url.startsWith(".") || url.startsWith("/"))) {
        assetUrls.push(url);
      }
    }
    node.forEachChild(visit);
  }
  using parsed = api.createSourceFile(file, source);
  visit(parsed.sourceFile);
  return { specifiers, assetUrls };
}

// Collapse files within a slice. A cycle between slices matters even when
// separate files on each side mean the individual file graph is acyclic.
function boundary(file: string) {
  return (
    file.match(/^src\/modules\/[^/]+/)?.[0] ??
    file.replace(/\.[cm]?[jt]sx?$/, "")
  );
}

function checkBoundaries(sources: Map<string, string>) {
  using api = new API();
  const dependencies = new Map<string, Set<string>>();
  for (const [file, source] of sources) {
    const owner = boundary(file);
    const required = new Set(dependencies.get(owner));
    dependencies.set(owner, required);
    const { specifiers, assetUrls } = runtimeReferences(api, file, source);
    for (const specifier of specifiers) {
      const target = specifier.startsWith(".")
        ? posix.join(posix.dirname(file), specifier)
        : specifier;
      if (file.startsWith("ui/")) {
        assert(
          !isBuiltin(target) &&
            !/^(?:electron|node-pty|src)(?:\/|$)/.test(target) &&
            (!specifier.startsWith(".") ||
              /^(?:ui|node_modules)\//.test(target)) &&
            !posix.isAbsolute(target),
          `${file}: forbidden renderer dependency ${specifier}`,
        );
      } else if (target.startsWith("src/") && boundary(target) !== owner) {
        required.add(boundary(target));
      }
    }
    for (const url of assetUrls) {
      // Vite can inline this file directly without adding it to the module graph.
      const base = url.startsWith("/") ? "ui" : posix.dirname(file);
      const target = posix.join(base, url.split(/[?#]/, 1)[0]);
      assert(
        !target.startsWith("src/"),
        `${file}: forbidden renderer dependency ${url}`,
      );
    }
  }
  const visited = new Set<string>();
  function traverse(owner: string, ancestors: string[]) {
    if (visited.has(owner)) return;
    const chain = [...ancestors, owner];
    assert(!ancestors.includes(owner), `Runtime cycle: ${chain.join(" -> ")}`);
    for (const dependency of dependencies.get(owner) ?? [])
      traverse(dependency, chain);
    visited.add(owner);
  }
  for (const owner of dependencies.keys()) traverse(owner, []);
}

test("レンダラーはバックエンドの型だけを参照し、バックエンドの機能間に循環依存がない", () => {
  const sources = new Map<string, string>();
  for (const root of ["ui", "src"]) {
    const directory = join(import.meta.dirname, "..", root);
    for (const name of readdirSync(directory, {
      recursive: true,
      encoding: "utf8",
    })) {
      if (
        !/\.(?:[cm]?[jt]s|[jt]sx)$/.test(name) ||
        /\.(?:test\.[jt]sx?|d\.[cm]?ts)$/.test(name)
      )
        continue;
      sources.set(
        `${root}/${name.split(sep).join("/")}`,
        readFileSync(join(directory, name), "utf8"),
      );
    }
  }
  assert(sources.has("ui/main.tsx") && sources.has("src/main.ts"));
  checkBoundaries(sources);
});

test("レンダラーの依存関係を検査するとき、型だけのインポートと実行時のインポートを区別する", () => {
  const renderer = (source: string) =>
    checkBoundaries(new Map([["ui/example.tsx", source]]));
  renderer(
    'import type { Api } from "../src/service.ts"; export {type Note} from "../src/store.ts";',
  );
  for (const source of [
    'import { type Note, Store } from "../src/store.ts"',
    'export * from "../src/modules/git/cli.ts"',
    'import("../src/service.ts?worker")',
    'require("electron")',
    'import "node:fs"',
    'import path = require("path")',
  ])
    assert.throws(() => renderer(source), /forbidden renderer dependency/);
});

test("レンダラーはバックエンドのソースを静的アセットとして参照できない", () => {
  const renderer = (source: string) =>
    checkBoundaries(new Map([["ui/features/view.ts", source]]));
  renderer('new URL("/logo.svg", import.meta.url);');
  renderer('new URL("./icon.svg", import.meta.url);');
  assert.throws(
    () => renderer('new URL("../../src/store.ts", import.meta.url);'),
    /forbidden renderer dependency \.\.\/\.\.\/src\/store\.ts/,
  );
});

test("公開用の再エクスポートや機能内の別ファイルを経由する循環依存を検出する", () => {
  const sources = new Map([
    ["src/modules/review/actions.ts", 'import "../../git.ts"'],
    ["src/git.ts", 'export * from "./modules/git/changes.ts"'],
    [
      "src/modules/git/diff.ts",
      'import type { Note } from "../review/comment.ts"',
    ],
  ]);
  checkBoundaries(sources);
  sources.set("src/modules/git/diff.ts", 'import "../review/comment.ts"');
  assert.throws(() => checkBoundaries(sources), /Runtime cycle/);
});
