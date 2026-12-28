import {
  typescript as ts,
  type CompilerNode,
  type CompilerSource,
  type CompilerSymbol,
  type CompilerType,
  type TypeChecker,
} from "monaco-editor/languages/features/typescript/lib/typescriptServices.js";
import { untrackedNamespaces } from "./symbolRenameNamespaceUses.ts";

function mayUseProperty(
  checker: TypeChecker,
  key: CompilerType,
  name: string,
): boolean {
  if (key.isUnion() || key.isIntersection())
    return key.types.some((type) => mayUseProperty(checker, type, name));
  if (key.flags & ts.TypeFlags.StringLiteral) return key.value === name;
  if (key.flags & ts.TypeFlags.TypeParameter) {
    const constraint = checker.getBaseConstraintOfType(key);
    return !constraint || mayUseProperty(checker, constraint, name);
  }
  return (key.flags & (ts.TypeFlags.Any | ts.TypeFlags.StringLike)) !== 0;
}

function possibleProperties(
  checker: TypeChecker,
  type: CompilerType,
  name: string,
): CompilerSymbol[] {
  const property = checker.getPropertyOfType(type, name);
  if (property) return [property];
  if (type.isUnion())
    return type.types.flatMap((member) =>
      possibleProperties(checker, member, name),
    );
  return [];
}

export function propertyUses(
  source: CompilerSource,
  checker: TypeChecker,
  names: ReadonlySet<string>,
) {
  const uses = new Map<number, Map<string | undefined, Set<CompilerSymbol>>>();

  function observe(
    receiver: CompilerNode,
    {
      key,
      explicit = false,
      excluded,
      types = [checker.getTypeAtLocation(receiver)],
    }: {
      key?: CompilerNode;
      explicit?: boolean;
      excluded?: ReadonlySet<string>;
      types?: readonly CompilerType[];
    } = {},
  ) {
    const literal = key && ts.isStringLiteralLike(key) ? key : undefined;
    const staticName =
      literal?.text ??
      (explicit && key && ts.isIdentifier(key) ? key.text : undefined);
    if (
      (explicit && staticName === undefined) ||
      (staticName !== undefined && !names.has(staticName))
    )
      return;
    const keyType =
      key && !literal && !explicit ? checker.getTypeAtLocation(key) : undefined;
    const offset = (key ?? receiver).getStart(source) + (literal ? 1 : 0);
    for (const name of staticName === undefined ? names : [staticName]) {
      if (excluded?.has(name)) continue;
      if (keyType && !mayUseProperty(checker, keyType, name)) continue;
      const symbols = types.flatMap((type) =>
        possibleProperties(checker, type, name),
      );
      if (!symbols.length) continue;
      const properties = uses.get(offset) ?? new Map();
      // An explicit key can change spelling while retaining its binding at the edited position.
      const slot = staticName === undefined ? name : undefined;
      const existing = properties.get(slot) ?? new Set();
      for (const symbol of symbols) existing.add(symbol);
      properties.set(slot, existing);
      uses.set(offset, properties);
    }
  }

  function observePattern(
    receiver: CompilerNode,
    items: readonly { property?: CompilerNode; rest: boolean }[],
  ) {
    const excluded = new Set<string>();
    for (const { property } of items) {
      if (!property) continue;
      if (ts.isComputedPropertyName(property)) {
        observe(receiver, { key: property.expression });
        const type = checker.getTypeAtLocation(property.expression);
        if (type.flags & ts.TypeFlags.StringLiteral && type.value !== undefined)
          excluded.add(type.value);
      } else if (
        ts.isIdentifier(property) ||
        ts.isStringLiteralLike(property)
      ) {
        observe(receiver, { key: property, explicit: true });
        excluded.add(property.text);
      }
    }
    if (items.some(({ rest }) => rest)) observe(receiver, { excluded });
  }

  function visit(node: CompilerNode) {
    if (ts.isElementAccessExpression(node))
      observe(node.expression, { key: node.argumentExpression });
    else if (ts.isPropertyAccessExpression(node))
      observe(node.expression, { key: node.name, explicit: true });
    else if (ts.isObjectBindingPattern(node)) {
      observePattern(
        node,
        node.elements.map(({ name, propertyName, dotDotDotToken }) =>
          dotDotDotToken
            ? { rest: true }
            : { property: propertyName ?? name, rest: false },
        ),
      );
    } else if (ts.isBinaryExpression(node)) {
      if (node.operatorToken.kind === ts.SyntaxKind.InKeyword)
        observe(node.right, { key: node.left });
      if (
        node.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
        ts.isObjectLiteralExpression(node.left)
      ) {
        observePattern(
          node.right,
          node.left.properties.map((property) => ({
            property:
              ts.isPropertyAssignment(property) ||
              ts.isShorthandPropertyAssignment(property)
                ? property.name
                : undefined,
            rest: ts.isSpreadAssignment(property),
          })),
        );
      }
    }
    const namespaces = untrackedNamespaces(checker, node);
    if (namespaces.length) observe(node, { types: namespaces });
    ts.forEachChild(node, visit);
  }
  ts.forEachChild(source, visit);
  return uses;
}
