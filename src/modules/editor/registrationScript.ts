import { extname } from "node:path";
import {
  typescript as ts,
  type CompilerNode,
} from "monaco-editor/languages/features/typescript/lib/typescriptServices.js";

export function unwrapRegistrationExpression(node: CompilerNode) {
  while (
    ts.isParenthesizedExpression(node) ||
    ts.isAsExpression(node) ||
    ts.isSatisfiesExpression(node) ||
    ts.isTypeAssertionExpression(node) ||
    ts.isNonNullExpression(node)
  )
    node = node.expression;
  return node;
}

export function registrationMemberAccess(node: CompilerNode) {
  const expression = unwrapRegistrationExpression(node);
  if (ts.isPropertyAccessExpression(expression))
    return {
      receiver: unwrapRegistrationExpression(expression.expression),
      member: expression.name.text,
    };
  if (ts.isElementAccessExpression(expression)) {
    const key = unwrapRegistrationExpression(expression.argumentExpression);
    if (ts.isStringLiteralLike(key))
      return {
        receiver: unwrapRegistrationExpression(expression.expression),
        member: key.text,
      };
  }
}

export function registrationMemberReceiver(node: CompilerNode, member: string) {
  const access = registrationMemberAccess(node);
  if (access?.member === member) return access.receiver;
}

export function localRegistrationBindings(
  declarations?: readonly CompilerNode[],
) {
  return (
    declarations?.filter(
      (declaration) =>
        !(ts.getCombinedModifierFlags(declaration) & ts.ModifierFlags.Ambient),
    ) ?? []
  );
}

export function registrationScriptService(path: string, source: string) {
  const file = `/registration${extname(path).toLowerCase()}`;
  const snapshot = ts.ScriptSnapshot.fromString(source);
  const service = ts.createLanguageService({
    getCompilationSettings: () => ({
      allowJs: true,
      noLib: true,
      noResolve: true,
    }),
    getCurrentDirectory: () => "/",
    getDefaultLibFileName: () => "",
    getScriptFileNames: () => [file],
    getProjectVersion: () => "1",
    getScriptVersion: () => "1",
    getScriptSnapshot: (candidate) =>
      candidate === file ? snapshot : undefined,
    fileExists: (candidate) => candidate === file,
    readFile: (candidate) => (candidate === file ? source : undefined),
    useCaseSensitiveFileNames: () => true,
  });
  return { file, service };
}
