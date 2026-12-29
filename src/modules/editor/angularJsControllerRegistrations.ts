import {
  typescript as ts,
  type CompilerNode,
} from "monaco-editor/languages/features/typescript/lib/typescriptServices.js";
import { MAX_HTML_REGISTRATION_MATCHES } from "./htmlRegistrationContract.ts";
import {
  localRegistrationBindings,
  registrationMemberAccess,
  registrationMemberReceiver,
  registrationScriptService,
  unwrapRegistrationExpression,
} from "./registrationScript.ts";

type ModuleIdentity = string | CompilerNode;

const moduleMethods = new Set([
  "animation",
  "component",
  "config",
  "constant",
  "controller",
  "decorator",
  "directive",
  "factory",
  "filter",
  "provider",
  "run",
  "service",
  "value",
]);

function fromAngularJsImport(declaration: CompilerNode) {
  const clause = ts.isNamespaceImport(declaration)
    ? declaration.parent
    : declaration;
  const statement = clause?.parent;
  return (
    clause &&
    ts.isImportClause(clause) &&
    !clause.isTypeOnly &&
    statement &&
    ts.isImportDeclaration(statement) &&
    ts.isStringLiteralLike(statement.moduleSpecifier) &&
    statement.moduleSpecifier.text === "angular"
  );
}

function propertyName(node: CompilerNode) {
  if (ts.isIdentifier(node) || ts.isStringLiteralLike(node)) return node.text;
  if (ts.isComputedPropertyName(node)) {
    const expression = unwrapRegistrationExpression(node.expression);
    if (ts.isStringLiteralLike(expression)) return expression.text;
  }
}

export function angularJsControllerOffsets(
  path: string,
  source: string,
  name: string,
) {
  const { file, service } = registrationScriptService(path, source);
  try {
    const program = service.getProgram();
    const tree = program?.getSourceFile(file);
    if (!program || !tree || tree.parseDiagnostics.length) return;
    if (name === "hasOwnProperty" || name === "__proto__") return [];
    const checker = program.getTypeChecker();
    const verifiedModules = new Map<CompilerNode, ModuleIdentity | undefined>();
    const modulesByFactory = new Map<CompilerNode, ModuleIdentity>();
    const discoveredFactories: {
      factory: CompilerNode;
      angular: CompilerNode;
      moduleName: string | undefined;
      createsModule: boolean;
    }[] = [];
    const replacedControllers = new Set<ModuleIdentity>();
    const controllerWrites: CompilerNode[] = [];
    const offsets: number[] = [];
    let globalAngularReplaced = false;

    function lexicalBindings(receiver: CompilerNode) {
      return localRegistrationBindings(
        checker.getSymbolAtLocation(receiver)?.declarations,
      ).filter((declaration) => {
        // JavaScript property writes may appear as additional declarations of the receiver.
        const target = declaration.parent;
        return !(
          target &&
          (ts.isPropertyAccessExpression(target) ||
            ts.isElementAccessExpression(target)) &&
          target.expression === declaration
        );
      });
    }

    function browserAngular(expression: CompilerNode) {
      if (ts.isIdentifier(expression)) {
        const parent = expression.parent;
        return (
          expression.text === "angular" &&
          !(
            parent &&
            ts.isPropertyAccessExpression(parent) &&
            parent.name === expression
          ) &&
          !lexicalBindings(expression).length
        );
      }
      const owner = registrationMemberReceiver(expression, "angular");
      return (
        !!owner &&
        ts.isIdentifier(owner) &&
        (owner.text === "window" || owner.text === "globalThis") &&
        !lexicalBindings(owner).length
      );
    }

    function discoverFactoriesAndWrites(node: CompilerNode) {
      if (ts.isWithStatement(node)) return;

      if (ts.isCallExpression(node) && node.arguments.length) {
        const angular = registrationMemberReceiver(node.expression, "module");
        if (angular) {
          const [nameArgument, dependencies] = node.arguments;
          const name = unwrapRegistrationExpression(nameArgument);
          discoveredFactories.push({
            factory: node,
            angular,
            moduleName: ts.isStringLiteralLike(name) ? name.text : undefined,
            createsModule:
              !!dependencies &&
              ts.isArrayLiteralExpression(
                unwrapRegistrationExpression(dependencies),
              ),
          });
        }
      }

      if (
        (ts.isIdentifier(node) && node.text === "angular") ||
        ts.isPropertyAccessExpression(node) ||
        ts.isElementAccessExpression(node)
      ) {
        let target: CompilerNode = node;
        while (target.parent && ts.isParenthesizedExpression(target.parent))
          target = target.parent;
        // The compiler classifies compound and destructuring assignments as writes.
        if (
          ts.isWriteAccess(target) ||
          (target.parent && ts.isDeleteExpression(target.parent))
        ) {
          globalAngularReplaced ||= browserAngular(node);
          const receiver = registrationMemberReceiver(node, "controller");
          if (receiver) controllerWrites.push(receiver);
        }
      }
      ts.forEachChild(node, discoverFactoriesAndWrites);
    }

    function moduleIdentity(
      receiver: CompilerNode,
    ): ModuleIdentity | undefined {
      if (ts.isCallExpression(receiver)) {
        const direct = modulesByFactory.get(receiver);
        if (direct !== undefined) return direct;
        const method = registrationMemberAccess(receiver.expression);
        if (
          method &&
          (moduleMethods.has(method.member) ||
            (method.member === "info" &&
              receiver.arguments.length === 1 &&
              ts.isObjectLiteralExpression(
                unwrapRegistrationExpression(receiver.arguments[0]),
              )))
        )
          return moduleIdentity(method.receiver);
        return;
      }
      if (!ts.isIdentifier(receiver)) return;
      const bindings = lexicalBindings(receiver);
      const [declaration] = bindings;
      if (
        bindings.length !== 1 ||
        !ts.isVariableDeclaration(declaration) ||
        !declaration.initializer ||
        declaration.initializer.getStart() >= receiver.getStart()
      )
        return;
      if (verifiedModules.has(declaration))
        return verifiedModules.get(declaration);
      verifiedModules.set(declaration, undefined);
      const initializer = unwrapRegistrationExpression(declaration.initializer);
      const identity = moduleIdentity(initializer);
      if (identity === undefined) return;
      const offset = declaration.name.getStart();
      const references = service.getReferencesAtPosition(file, offset);
      if (
        !references ||
        references.some(
          (ref) => ref.isWriteAccess && ref.textSpan.start !== offset,
        )
      )
        return;
      verifiedModules.set(declaration, identity);
      return identity;
    }

    function hasControllerRegistration(receiver: CompilerNode) {
      const identity = moduleIdentity(receiver);
      return identity !== undefined && !replacedControllers.has(identity);
    }

    function addRegistrations(node: CompilerNode) {
      if (!ts.isCallExpression(node)) return;
      const receiver = registrationMemberReceiver(
        node.expression,
        "controller",
      );
      if (!receiver) return;
      if (node.arguments.length === 2) {
        const [controller, constructor] = node.arguments;
        const literal = unwrapRegistrationExpression(controller);
        if (
          ts.isStringLiteralLike(literal) &&
          literal.text === name &&
          !ts.isSpreadElement(constructor) &&
          hasControllerRegistration(receiver)
        )
          offsets.push(node.getStart());
      } else if (node.arguments.length === 1) {
        const map = unwrapRegistrationExpression(node.arguments[0]);
        if (!ts.isObjectLiteralExpression(map)) return;
        let matchingKey: CompilerNode | undefined;
        for (const entry of map.properties) {
          const assignment =
            ts.isPropertyAssignment(entry) ||
            ts.isShorthandPropertyAssignment(entry);
          const named =
            assignment ||
            ts.isMethodDeclaration(entry) ||
            ts.isGetAccessorDeclaration(entry) ||
            ts.isSetAccessorDeclaration(entry);
          const key = named ? propertyName(entry.name) : undefined;
          if (key === name) matchingKey = assignment ? entry.name : undefined;
          else if (key === undefined) matchingKey = undefined;
        }
        if (matchingKey && hasControllerRegistration(receiver))
          offsets.push(matchingKey.getStart());
      }
    }

    function visit(node: CompilerNode) {
      if (
        offsets.length > MAX_HTML_REGISTRATION_MATCHES ||
        ts.isWithStatement(node)
      )
        return;
      addRegistrations(node);
      ts.forEachChild(node, visit);
    }
    discoverFactoriesAndWrites(tree);
    const mostRecentModule = new Map<string, CompilerNode>();
    for (const {
      angular,
      factory,
      moduleName,
      createsModule,
    } of discoveredFactories) {
      const bindings = ts.isIdentifier(angular) ? lexicalBindings(angular) : [];
      const fromImport =
        bindings.length === 1 && fromAngularJsImport(bindings[0]);
      if (!fromImport && (globalAngularReplaced || !browserAngular(angular)))
        continue;
      if (createsModule && moduleName !== undefined)
        mostRecentModule.set(moduleName, factory);
      const identity =
        moduleName === undefined
          ? factory
          : (mostRecentModule.get(moduleName) ?? moduleName);
      modulesByFactory.set(factory, identity);
    }
    for (const receiver of controllerWrites) {
      const identity = moduleIdentity(receiver);
      if (identity !== undefined) replacedControllers.add(identity);
    }
    visit(tree);
    return offsets.sort((left, right) => left - right);
  } finally {
    service.dispose();
  }
}
