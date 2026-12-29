import {
  typescript as ts,
  type CompilerNode,
} from "monaco-editor/languages/features/typescript/lib/typescriptServices.js";
import { MAX_HTML_REGISTRATION_MATCHES } from "./htmlRegistrationContract.ts";

import {
  localRegistrationBindings,
  registrationMemberReceiver,
  registrationScriptService,
  unwrapRegistrationExpression,
} from "./registrationScript.ts";

function browserRegistryRoot(method: CompilerNode) {
  const registry = registrationMemberReceiver(method, "define");
  if (!registry) return;
  if (ts.isIdentifier(registry) && registry.text === "customElements")
    return registry;
  const owner = registrationMemberReceiver(registry, "customElements");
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
  const { file, service } = registrationScriptService(path, source);
  try {
    const program = service.getProgram();
    const tree = program?.getSourceFile(file);
    if (!program || !tree || tree.parseDiagnostics.length) return;
    const checker = program.getTypeChecker();
    const offsets: number[] = [];
    function visit(node: CompilerNode) {
      if (
        offsets.length > MAX_HTML_REGISTRATION_MATCHES ||
        ts.isWithStatement(node)
      )
        return;
      if (ts.isCallExpression(node) && node.arguments.length === 2) {
        const [name, constructor] = node.arguments;
        const literal = unwrapRegistrationExpression(name);
        if (
          ts.isStringLiteralLike(literal) &&
          literal.text === tag &&
          !ts.isSpreadElement(constructor)
        ) {
          const registry = browserRegistryRoot(node.expression);
          if (registry) {
            const bindings = localRegistrationBindings(
              checker.getSymbolAtLocation(registry)?.declarations,
            );
            if (!bindings.length) offsets.push(node.getStart());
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
