import assert from "node:assert/strict";
import * as ts from "typescript/ast";
import type { API } from "typescript/sync";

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
export function runtimeReferences(api: API, file: string, source: string) {
  const specifiers: string[] = [];
  const requires: string[] = [];
  const assetUrls: string[] = [];
  function record(expression: ts.Expression, references = specifiers) {
    assert(
      ts.isStringLiteralLikeNode(expression),
      `${file}: computed import cannot be checked`,
    );
    references.push(expression.text);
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
      record(
        node.arguments[0],
        ts.isIdentifier(node.expression) ? requires : specifiers,
      );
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
  return { specifiers, requires, assetUrls };
}
