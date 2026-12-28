import {
  typescript as ts,
  type ExpressionStatement,
  type PropertyAccessExpression,
  type SourceFile,
  type SyntaxNode,
} from "monaco-editor/languages/features/typescript/lib/typescriptServices.js";

const statementLists = new Set([
  ts.SyntaxKind.SourceFile,
  ts.SyntaxKind.Block,
  ts.SyntaxKind.ModuleBlock,
  ts.SyntaxKind.CaseClause,
  ts.SyntaxKind.DefaultClause,
]);
const expressionChains = new Set([
  ts.SyntaxKind.PropertyAccessExpression,
  ts.SyntaxKind.ElementAccessExpression,
  ts.SyntaxKind.CallExpression,
  ts.SyntaxKind.NewExpression,
  ts.SyntaxKind.TaggedTemplateExpression,
  ts.SyntaxKind.NonNullExpression,
  ts.SyntaxKind.ExpressionWithTypeArguments,
]);
const lineBreak = /[\n\r\u2028\u2029]/u;
const statementStart = /[([<`]/u;

function joinsAcrossLines(node: SyntaxNode, file: SourceFile, text: string) {
  while (expressionChains.has(node.kind)) {
    const children = node.getChildren(file);
    const receiverIndex = node.kind === ts.SyntaxKind.NewExpression ? 1 : 0;
    const receiver = children[receiverIndex];
    const continuation = children[receiverIndex + 1];
    if (continuation) {
      const start = continuation.getStart(file);
      // A call, index, type argument list or tagged template can consume what
      // the user meant to start as a new expression on the following line.
      if (
        statementStart.test(text.charAt(start)) &&
        lineBreak.test(text.slice(receiver.end, start))
      )
        return true;
    }
    node = receiver;
  }
  return false;
}

export function postfixEdit(
  path: string,
  text: string,
  offset: number,
  indentUnit: string,
  eol: string,
) {
  const file = ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true);
  if (file.parseDiagnostics.length) return;

  function statementAtCursor(
    node: SyntaxNode,
  ):
    | { statement: ExpressionStatement; access: PropertyAccessExpression }
    | undefined {
    if (node.pos >= offset || node.end < offset) return;
    if (
      ts.isExpressionStatement(node) &&
      ts.isPropertyAccessExpression(node.expression) &&
      node.expression.end === offset
    )
      return { statement: node, access: node.expression };
    return ts.forEachChild(node, statementAtCursor);
  }

  const match = ts.forEachChild(file, statementAtCursor);
  if (!match) return;
  const { end, parent } = match.statement;
  const receiver = match.access.expression;
  const start = receiver.getStart(file);
  const postfix = text.slice(receiver.end, offset);
  let conditionRoot = receiver;
  while (ts.isParenthesizedExpression(conditionRoot))
    conditionRoot = conditionRoot.expression;
  if (
    !statementLists.has(parent.kind) ||
    conditionRoot.kind === ts.SyntaxKind.SuperKeyword ||
    conditionRoot.kind === ts.SyntaxKind.PrivateIdentifier ||
    (postfix !== ".if" && postfix !== ".ifnot") ||
    !/^[ \t]*;?$/.test(text.slice(offset, end)) ||
    joinsAcrossLines(receiver, file, text)
  )
    return;

  let lineStart = start;
  while (lineStart > 0 && !lineBreak.test(text.charAt(lineStart - 1)))
    lineStart--;
  const indent = text.slice(lineStart, start).split(/[^\t ]/u, 1)[0];
  const condition = text.slice(start, receiver.end);
  const test = postfix === ".if" ? condition : `!(${condition})`;
  const beforeCaret = `if (${test}) {${eol}${indent}${indentUnit}`;
  return {
    start,
    end,
    text: beforeCaret + eol + indent + "}",
    caret: start + beforeCaret.length,
  };
}
