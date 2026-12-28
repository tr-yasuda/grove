import { parse, type DefaultTreeAdapterTypes, type Token } from "parse5";
import { staticFragmentExpression } from "./fragmentExpression.ts";

const inclusionAttribute = /^(?:th:|data-th-)(?:replace|insert)$/;
const fragmentAttribute = /^(?:th:|data-th-)fragment$/;
const refAttribute = /^(?:th:|data-th-)ref$/;

function javaTagName(raw: string) {
  // AttoParser compares tag names with Java's upper-then-lower fold. These non-ASCII letters can match an ASCII selector.
  return raw.replace(/[İı]/g, "i").replace(/ſ/g, "s").toLowerCase();
}

function templateDocument(source: string) {
  let unsupported = source.includes("<!--/*");
  const document = parse(source.replace(/^\uFEFF/, " "), {
    sourceCodeLocationInfo: true,
    scriptingEnabled: false,
    onParseError: ({ code }) => {
      // Browser repairs can expose tags that AttoParser keeps inside a comment, PI or DOCTYPE.
      if (
        code !== "missing-doctype" &&
        code !== "non-void-html-element-start-tag-with-trailing-solidus"
      )
        unsupported = true;
    },
  });
  const pending: DefaultTreeAdapterTypes.ChildNode[] = [...document.childNodes];
  const elements = new Map<
    number,
    { element: DefaultTreeAdapterTypes.Element; startTag: Token.Location }
  >();
  const covered: Token.Location[] = [];
  for (let node = pending.pop(); node; node = pending.pop()) {
    if (!("tagName" in node)) {
      if (node.nodeName === "#comment" && node.sourceCodeLocation) {
        const { startOffset, endOffset } = node.sourceCodeLocation;
        const raw = source.slice(startOffset, endOffset);
        if (raw.startsWith("<!--") && raw.endsWith("-->"))
          covered.push(node.sourceCodeLocation);
      }
      continue;
    }
    const startTag = node.sourceCodeLocation?.startTag;
    if (startTag) {
      elements.set(startTag.startOffset, { element: node, startTag });
      covered.push(startTag);
    }
    if ("content" in node) {
      for (const child of (node as DefaultTreeAdapterTypes.Template).content
        .childNodes)
        pending.push(child);
    }
    for (const child of node.childNodes) pending.push(child);
  }
  return { elements: elements.values(), covered, unsupported };
}

function attributeValue(
  source: string,
  element: DefaultTreeAdapterTypes.Element,
  name: string,
) {
  const tag = element.sourceCodeLocation?.startTag;
  const range = element.sourceCodeLocation?.attrs?.[name];
  if (
    !tag ||
    !range ||
    range.startOffset < tag.startOffset ||
    range.endOffset > tag.endOffset
  )
    return;
  const raw = source.slice(range.startOffset, range.endOffset);
  const assignment = /^[^\t\n\f\r =]+[\t\n\f\r ]*=[\t\n\f\r ]*(["']?)/.exec(
    raw,
  );
  if (!assignment) return;
  const begin = assignment[0].length;
  // In an unquoted value, parse5 includes the slash of />; AttoParser treats it as the tag terminator.
  const trailingSlash =
    !assignment[1] &&
    raw.endsWith("/") &&
    range.endOffset === tag.endOffset - 1;
  const end = assignment[1] || trailingSlash ? raw.length - 1 : raw.length;
  return {
    range,
    start: range.startOffset + begin,
    end: range.startOffset + end,
    raw: raw.slice(begin, end),
    trailingSlash,
  };
}

export function fragmentReferenceAt(source: string, cursor: number) {
  const { elements, unsupported } = templateDocument(source);
  if (unsupported) return { kind: "unsupportedMarkup" } as const;
  for (const { element } of elements) {
    const attributes = element.attrs.filter(({ name }) =>
      inclusionAttribute.test(name),
    );
    if (attributes.length !== 1) continue;
    const attribute = attributes[0];
    const value = attributeValue(source, element, attribute.name);
    if (!value || cursor < value.start || cursor >= value.end) continue;
    const fragment = staticFragmentExpression(
      value.trailingSlash ? attribute.value.slice(0, -1) : attribute.value,
    );
    if (fragment) return { kind: "found", ...fragment } as const;
    return;
  }
}

function hasUnparsedSelector(
  source: string,
  name: string,
  covered: Token.Location[],
) {
  // The browser's tree builder can discard tags that Thymeleaf selects, for example inside textarea.
  const possibleSelectors =
    /<([a-z_İıſK][a-z\d_İıſK-]*)(?=[\t\n\f\r />])|(?:th:|data-th-)(?:fragment|ref)(?=[\t\n\f\r =/>])/gi;
  const ranges = covered.sort(
    (left, right) => left.startOffset - right.startOffset,
  );
  let rangeIndex = 0;
  const tagName = name.toLowerCase();
  for (const match of source.matchAll(possibleSelectors)) {
    if (match[1] && javaTagName(match[1]) !== tagName) continue;
    while (ranges[rangeIndex]?.endOffset <= match.index) rangeIndex++;
    if (!ranges[rangeIndex] || ranges[rangeIndex].startOffset > match.index)
      return true;
  }
  return false;
}

type FragmentDeclaration =
  | { kind: "found"; line: number; column: number }
  | { kind: "missing" | "ambiguous" | "unsupportedMarkup" };

export function fragmentDeclaration(
  source: string,
  name: string,
): FragmentDeclaration {
  const { elements, covered, unsupported } = templateDocument(source);
  if (unsupported || hasUnparsedSelector(source, name, covered))
    return { kind: "unsupportedMarkup" };
  let result: FragmentDeclaration = { kind: "missing" };
  let matchedElement = false;
  const selectedTagName = name.toLowerCase();
  for (const { element, startTag } of elements) {
    const rawTagName = /^<([^\t\n\f\r />]+)/.exec(
      source.slice(startTag.startOffset, startTag.endOffset),
    )?.[1];
    const matchingDeclarations: Token.Location[] = [];
    let matches =
      rawTagName !== undefined && javaTagName(rawTagName) === selectedTagName;
    for (const attribute of element.attrs) {
      const isDeclaration = fragmentAttribute.test(attribute.name);
      if (!isDeclaration && !refAttribute.test(attribute.name)) continue;
      const value = attributeValue(source, element, attribute.name);
      if (!value) continue;
      // Thymeleaf's markup selector compares the raw attribute value before resolving the signature.
      if (
        value.raw === name ||
        (isDeclaration &&
          (value.raw.startsWith(`${name}(`) ||
            value.raw.startsWith(`${name} (`)))
      ) {
        matches = true;
        if (isDeclaration) {
          const parameterDeclaration = value.raw.slice(name.length);
          if (
            parameterDeclaration &&
            !/^ ?\([^()]*\)[\t\n\f\r ]*$/.test(parameterDeclaration)
          )
            return { kind: "unsupportedMarkup" };
          matchingDeclarations.push(value.range);
        }
      }
    }
    if (!matches) continue;
    if (matchedElement || matchingDeclarations.length > 1)
      return { kind: "ambiguous" };
    matchedElement = true;
    const range = matchingDeclarations[0];
    if (range) {
      const bom = range.startLine === 1 && source.startsWith("\uFEFF") ? 1 : 0;
      result = {
        kind: "found",
        line: range.startLine,
        column: range.startCol - bom,
      };
    }
  }
  return result;
}
