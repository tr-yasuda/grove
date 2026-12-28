import {
  typescript as ts,
  type CompilerNode,
  type CompilerType,
  type TypeChecker,
} from "monaco-editor/languages/features/typescript/lib/typescriptServices.js";

function namespaceTypes(
  checker: TypeChecker,
  type: CompilerType,
): CompilerType[] {
  if (type.symbol && type.symbol.flags & ts.SymbolFlags.Module) return [type];
  if (type.isUnion() || type.isIntersection())
    return type.types.flatMap((member) => namespaceTypes(checker, member));
  if (type.flags & ts.TypeFlags.TypeParameter) {
    const constraint = checker.getBaseConstraintOfType(type);
    if (constraint) return namespaceTypes(checker, constraint);
  }
  return [];
}

function promisedNamespaces(checker: TypeChecker, type: CompilerType) {
  const awaited = checker.getAwaitedType(type);
  return awaited && awaited !== type ? namespaceTypes(checker, awaited) : [];
}

function preservesNamespaces(
  checker: TypeChecker,
  type: CompilerType,
  sources: readonly CompilerType[],
  pending: boolean,
) {
  const target = pending
    ? promisedNamespaces(checker, type)
    : namespaceTypes(checker, type);
  return sources.every(({ symbol }) =>
    target.some((member) => member.symbol === symbol),
  );
}

function isReceiverWrapper(node: CompilerNode) {
  return (
    ts.isParenthesizedExpression(node) ||
    ts.isNonNullExpression(node) ||
    ts.isSatisfiesExpression(node)
  );
}

function tracksPromiseMember(
  checker: TypeChecker,
  member: CompilerNode,
  name: string | undefined,
  namespaces: readonly CompilerType[],
) {
  const call = member.parent;
  if (!call || !ts.isCallExpression(call) || call.expression !== member)
    return false;
  if (name === "catch" || name === "finally") return true;
  if (name !== "then") return false;
  const [fulfilled] = call.arguments;
  if (!fulfilled) return true;
  if (!ts.isArrowFunction(fulfilled)) return false;
  const [parameter] = fulfilled.parameters;
  return (
    !parameter ||
    preservesNamespaces(
      checker,
      checker.getTypeAtLocation(parameter.name),
      namespaces,
      false,
    )
  );
}

function isTrackedNamespaceUse(
  checker: TypeChecker,
  node: CompilerNode,
  namespaces: readonly CompilerType[],
  pending: boolean,
) {
  let receiver = node;
  while (receiver.parent) {
    const parent: CompilerNode = receiver.parent;
    if (
      !isReceiverWrapper(parent) &&
      !(
        (ts.isAsExpression(parent) || ts.isTypeAssertionExpression(parent)) &&
        parent.expression === receiver &&
        preservesNamespaces(
          checker,
          checker.getTypeAtLocation(parent),
          namespaces,
          pending,
        )
      )
    )
      break;
    receiver = parent;
  }
  const use = receiver.parent;
  if (
    !use ||
    ts.isExpressionStatement(use) ||
    ts.isTypeOfExpression(use) ||
    ts.isVoidExpression(use) ||
    (pending && ts.isAwaitExpression(use))
  )
    return true;
  if (
    (ts.isIfStatement(use) ||
      ts.isWhileStatement(use) ||
      ts.isDoStatement(use)) &&
    use.expression === receiver
  )
    return true;
  if (ts.isPropertyAccessExpression(use) && use.expression === receiver)
    return (
      !pending || tracksPromiseMember(checker, use, use.name.text, namespaces)
    );
  if (ts.isElementAccessExpression(use) && use.expression === receiver)
    return (
      !pending ||
      tracksPromiseMember(
        checker,
        use,
        ts.isStringLiteralLike(use.argumentExpression)
          ? use.argumentExpression.text
          : undefined,
        namespaces,
      )
    );
  if (ts.isVariableDeclaration(use) && use.initializer === receiver)
    return (
      (!pending && ts.isObjectBindingPattern(use.name)) ||
      preservesNamespaces(
        checker,
        checker.getTypeAtLocation(use.name),
        namespaces,
        pending,
      )
    );
  if (ts.isBinaryExpression(use)) {
    const operator = use.operatorToken.kind;
    if (
      operator === ts.SyntaxKind.EqualsEqualsEqualsToken ||
      operator === ts.SyntaxKind.ExclamationEqualsEqualsToken
    )
      return true;
    if (operator === ts.SyntaxKind.InKeyword && use.right === receiver)
      return true;
    if (operator === ts.SyntaxKind.EqualsToken)
      return (
        use.left === receiver ||
        (!pending && ts.isObjectLiteralExpression(use.left)) ||
        preservesNamespaces(
          checker,
          checker.getTypeAtLocation(use.left),
          namespaces,
          pending,
        )
      );
  }
  return false;
}

export function untrackedNamespaces(checker: TypeChecker, node: CompilerNode) {
  const parent = node.parent;
  if (
    !parent ||
    isReceiverWrapper(node) ||
    (ts.isPropertyAccessExpression(parent) && parent.name === node)
  )
    return [];
  const shorthand =
    ts.isShorthandPropertyAssignment(parent) && parent.name === node;
  if (
    !shorthand &&
    (!ts.isExpressionNode(node) ||
      !ts.isInExpressionContext(node) ||
      ts.isDeclarationName(node))
  )
    return [];

  const value = checker.getTypeAtLocation(node);
  const direct = namespaceTypes(checker, value);
  const pending = promisedNamespaces(checker, value);
  // Widening a namespace or its Promise can hide property reads from the language service.
  return [
    ...(direct.length && !isTrackedNamespaceUse(checker, node, direct, false)
      ? direct
      : []),
    ...(pending.length && !isTrackedNamespaceUse(checker, node, pending, true)
      ? pending
      : []),
  ];
}
