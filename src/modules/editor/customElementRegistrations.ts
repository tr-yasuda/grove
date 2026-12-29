import { extname } from "node:path";
import {
  typescript as ts,
  type CompilerNode,
} from "monaco-editor/languages/features/typescript/lib/typescriptServices.js";
import { MAX_CUSTOM_ELEMENT_MATCHES } from "./customElementContract.ts";

function unwrap(node: CompilerNode) {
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

function memberReceiver(node: CompilerNode, member: string) {
  const expression = unwrap(node);
  if (
    ts.isPropertyAccessExpression(expression) &&
    expression.name.text === member
  )
    return unwrap(expression.expression);
  if (ts.isElementAccessExpression(expression)) {
    const key = unwrap(expression.argumentExpression);
    if (ts.isStringLiteralLike(key) && key.text === member)
      return unwrap(expression.expression);
  }
}

function browserRegistryRoot(method: CompilerNode) {
  const registry = memberReceiver(method, "define");
  if (!registry) return;
  if (ts.isIdentifier(registry) && registry.text === "customElements")
    return registry;
  const owner = memberReceiver(registry, "customElements");
  if (
    owner &&
    ts.isIdentifier(owner) &&
    (owner.text === "window" || owner.text === "globalThis")
  )
    return owner;
}

export function customElementRegistrationOffsets(
  path: string,
  source: string,
  tag: string,
) {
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
  try {
    const program = service.getProgram();
    const tree = program?.getSourceFile(file);
    if (!program || !tree || tree.parseDiagnostics.length) return;
    const checker = program.getTypeChecker();
    const offsets: number[] = [];
    function visit(node: CompilerNode) {
      if (
        offsets.length > MAX_CUSTOM_ELEMENT_MATCHES ||
        ts.isWithStatement(node)
      )
        return;
      if (ts.isCallExpression(node) && node.arguments.length === 2) {
        const [name, constructor] = node.arguments;
        const literal = unwrap(name);
        if (
          ts.isStringLiteralLike(literal) &&
          literal.text === tag &&
          !ts.isSpreadElement(constructor)
        ) {
          const registry = browserRegistryRoot(node.expression);
          if (registry) {
            const declarations =
              checker.getSymbolAtLocation(registry)?.declarations;
            const hasLocalBinding = declarations?.some(
              (declaration) =>
                !(
                  ts.getCombinedModifierFlags(declaration) &
                  ts.ModifierFlags.Ambient
                ),
            );
            if (!hasLocalBinding) offsets.push(node.getStart());
          }
        }
      }
      ts.forEachChild(node, visit);
    }
    visit(tree);
    return offsets;
  } finally {
    service.dispose();
  }
}
