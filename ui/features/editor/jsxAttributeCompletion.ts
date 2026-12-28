import { typescript as ts } from "monaco-editor/languages/features/typescript/lib/typescriptServices.js";
import type { JsxAttributeCompletion } from "./symbolProjectProtocol.ts";

const JSX_ATTRIBUTE_COMPLETION_LIMIT = 100;
const JSX_ATTRIBUTE_KINDS = new Set([
  "property",
  "method",
  "getter",
  "setter",
  "accessor",
  "JSX attribute",
]);

type LanguageService = ReturnType<typeof ts.createLanguageService>;
type SyntaxNode = Parameters<typeof ts.isJsxOpeningElement>[0];

function jsxAttributeTag(
  node: SyntaxNode,
  source: SyntaxNode,
  offset: number,
  precedingTextEnd: number,
): SyntaxNode | undefined {
  if (offset < node.getStart(source) || precedingTextEnd > node.end)
    return undefined;
  const child = ts.forEachChild(node, (child) =>
    jsxAttributeTag(child, source, offset, precedingTextEnd),
  );
  if (child) return child;
  if (!ts.isJsxOpeningElement(node) && !ts.isJsxSelfClosingElement(node))
    return undefined;
  if (offset <= node.tagName.end || offset < node.attributes.pos)
    return undefined;
  const closing = node
    .getChildren(source)
    .find(
      (token) =>
        token.getStart(source) >= node.attributes.end &&
        (token.kind === ts.SyntaxKind.SlashToken ||
          token.kind === ts.SyntaxKind.GreaterThanToken),
    );
  if (closing && offset > closing.getStart(source)) return undefined;
  for (const attribute of node.attributes.properties) {
    if (offset < attribute.getStart(source) || offset > attribute.end) continue;
    if (!ts.isJsxAttribute(attribute) || offset > attribute.name.end)
      return undefined;
  }
  return node.tagName;
}

export function jsxComponentNameOffset(
  path: string,
  text: string,
  offset: number,
) {
  const source = ts.createSourceFile(path, text, ts.ScriptTarget.Latest);
  const precedingTextEnd = text.slice(0, offset).trimEnd().length;
  const tag = jsxAttributeTag(source, source, offset, precedingTextEnd);
  const name = tag && (ts.isPropertyAccessExpression(tag) ? tag.name : tag);
  return name?.getStart(source);
}

export function completeJsxAttributes(
  service: LanguageService,
  sourceName: string,
  text: string,
  offset: number,
  componentOffset: number,
): JsxAttributeCompletion[] {
  // Monaco's native provider already handles declarations in the editing model.
  const definitions =
    service.getDefinitionAtPosition(sourceName, componentOffset) ?? [];
  if (
    !definitions.some(
      ({ fileName, failedAliasResolution }) =>
        fileName !== sourceName && !failedAliasResolution,
    )
  )
    return [];

  const info = service.getCompletionsAtPosition(sourceName, offset, {});
  if (!info?.isMemberCompletion) return [];
  const span = info.optionalReplacementSpan;
  const prefix = text.slice(span?.start ?? offset, offset).toLowerCase();
  const matching: (typeof info.entries)[number][] = [];
  const other: typeof matching = [];
  for (const entry of info.entries) {
    if (!JSX_ATTRIBUTE_KINDS.has(entry.kind)) continue;
    const group = entry.name.toLowerCase().startsWith(prefix)
      ? matching
      : other;
    if (group.length < JSX_ATTRIBUTE_COMPLETION_LIMIT) group.push(entry);
  }
  return [...matching, ...other]
    .slice(0, JSX_ATTRIBUTE_COMPLETION_LIMIT)
    .map(({ name, source, sortText, replacementSpan }) => {
      const details = service.getCompletionEntryDetails(
        sourceName,
        offset,
        name,
        undefined,
        source,
        {},
      );
      return {
        name,
        detail: details?.displayParts.map(({ text }) => text).join("") ?? "",
        documentation:
          details?.documentation.map(({ text }) => text).join("") ?? "",
        sortText,
        replacementSpan: replacementSpan ?? span,
      };
    });
}
