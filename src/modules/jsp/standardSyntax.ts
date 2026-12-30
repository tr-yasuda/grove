import { MIMEType } from "node:util";
import {
  beanAttributeAt,
  type JspAttribute,
  type JspReference,
} from "./referenceAttributes.ts";
import type { JspPageConfiguration } from "./webConfiguration.ts";

type Directive = {
  kind: "directive";
  name: string;
  attributes: JspAttribute[];
};
type QualifiedTag = {
  kind: "tag";
  name: string;
  prefix: string;
  start: number;
  end: number;
  closing: boolean;
  empty: boolean;
  attributes?: JspAttribute[];
};

function expressionEnd(source: string, start: number) {
  let depth = 1;
  let quote = "";
  for (let index = start; index < source.length; index++) {
    const character = source[index];
    if (quote) {
      if (character === "\\") index++;
      else if (character === quote) quote = "";
    } else if (character === '"' || character === "'") {
      quote = character;
    } else if (character === "{") {
      depth++;
    } else if (character === "}" && --depth === 0) {
      return index + 1;
    }
  }
  return source.length;
}

function scriptingEnd(source: string, start: number, element: string) {
  const markers =
    /<!\[CDATA\[|<\/jsp:(scriptlet|expression|declaration|text)[ \t\r\n]*>/g;
  markers.lastIndex = start;
  for (
    let marker = markers.exec(source);
    marker;
    marker = markers.exec(source)
  ) {
    if (marker[1] === element) return markers.lastIndex;
    if (marker[0] !== "<![CDATA[") continue;
    const end = source.indexOf("]]>", markers.lastIndex);
    if (end < 0) break;
    markers.lastIndex = end + 3;
  }
  return source.length;
}

function readAttributes(source: string, start: number, end: number) {
  const content = source.slice(start, end);
  const attributes: JspAttribute[] = [];
  const attribute =
    /[ \t\r\n]+([\w-]+)[ \t\r\n]*=[ \t\r\n]*(?:"((?:\\[\s\S]|[^"\\])*)"|'((?:\\[\s\S]|[^'\\])*)')/dy;
  let offset = 0;
  while (offset < content.length) {
    attribute.lastIndex = offset;
    const match = attribute.exec(content);
    if (!match) break;
    const range = match.indices?.[2] ?? match.indices?.[3];
    if (!range) return undefined;
    attributes.push({
      name: match[1],
      value: match[2] ?? match[3],
      start: start + range[0],
      end: start + range[1],
    });
    offset = attribute.lastIndex;
  }
  return content.slice(offset).trim() ? undefined : attributes;
}

function* standardTokens(
  source: string,
  ignoreEl: boolean,
  deferredLiteral: boolean,
): Generator<Directive | QualifiedTag> {
  const openings =
    /<%(--|@)?|\\[$#]|[$#]\{|<(\/?)([^\s<>!?="'/:]+):([^\s<>!?="'/:]+)(?=[\s/>])/g;
  const tagBoundary = /"(?:\\[\s\S]|[^"\\])*"|'(?:\\[\s\S]|[^'\\])*'|>/g;
  for (
    let opening = openings.exec(source);
    opening;
    opening = openings.exec(source)
  ) {
    const token = opening[0];
    const start = openings.lastIndex;
    if (token.endsWith("{")) {
      if (!ignoreEl && (!deferredLiteral || token[0] === "$"))
        openings.lastIndex = expressionEnd(source, start);
      continue;
    }
    if (token.startsWith("\\")) continue;

    if (token.startsWith("<%")) {
      const ending = opening[1] === "--" ? "--%>" : "%>";
      const end = source.indexOf(ending, start);
      if (end === -1) break;
      openings.lastIndex = end + ending.length;
      if (opening[1] !== "@") continue;
      const name = /^[ \t\r\n]*(include|page|taglib)(?=[ \t\r\n]|$)/.exec(
        source.slice(start, end),
      );
      if (!name) continue;
      const attributes = readAttributes(source, start + name[0].length, end);
      if (attributes) yield { kind: "directive", name: name[1], attributes };
      continue;
    }

    tagBoundary.lastIndex = start;
    let boundary = tagBoundary.exec(source);
    while (boundary && boundary[0] !== ">") boundary = tagBoundary.exec(source);
    if (!boundary) break;
    const end = tagBoundary.lastIndex;
    const closing = opening[2] === "/";
    const prefix = opening[3];
    const name = opening[4];
    const empty = source[boundary.index - 1] === "/";
    if (prefix === "jsp") {
      openings.lastIndex = end;
      if (
        !closing &&
        !empty &&
        /^(?:scriptlet|expression|declaration|text)$/.test(name)
      ) {
        openings.lastIndex = scriptingEnd(source, end, name);
        continue;
      }
    }
    if (
      !closing &&
      prefix === "jsp" &&
      /^(directive\.include|directive\.page)$/.test(name)
    ) {
      if (!empty) {
        const close = new RegExp(
          `[ \\t\\r\\n]*</jsp:${name.replace(".", "\\.")}[ \\t\\r\\n]*>`,
          "y",
        );
        close.lastIndex = openings.lastIndex;
        if (!close.test(source)) continue;
        openings.lastIndex = close.lastIndex;
      }
      const attributes = readAttributes(
        source,
        start,
        boundary.index - Number(empty),
      );
      if (attributes)
        yield {
          kind: "directive",
          name: name.slice("directive.".length),
          attributes,
        };
    } else {
      yield {
        kind: "tag",
        name,
        prefix,
        start: opening.index,
        end,
        closing,
        empty,
        attributes:
          !closing && prefix === "jsp" && name === "useBean"
            ? readAttributes(source, start, boundary.index - Number(empty))
            : undefined,
      };
    }
  }
}

function pageSetting(tokens: (Directive | QualifiedTag)[], key: string) {
  for (const token of tokens) {
    if (token.kind !== "directive" || token.name !== "page") continue;
    const setting = token.attributes.find(({ name }) => name === key);
    if (setting) return setting.value;
  }
}

function withinCustomTag(tokens: (Directive | QualifiedTag)[], cursor: number) {
  const prefixes = new Set<string>();
  for (const token of tokens) {
    if (token.kind !== "directive" || token.name !== "taglib") continue;
    const prefix = token.attributes.find(({ name }) => name === "prefix");
    if (prefix) prefixes.add(prefix.value);
  }
  const earlierInclude = tokens.some(
    (token) =>
      token.kind === "directive" &&
      token.name === "include" &&
      token.attributes.some(({ name, end }) => name === "file" && end < cursor),
  );
  const openTags: QualifiedTag[] = [];
  for (const token of tokens) {
    if (
      token.kind !== "tag" ||
      token.start > cursor ||
      (!prefixes.has(token.prefix) &&
        (!earlierInclude || token.prefix === "jsp"))
    )
      continue;
    if (cursor < token.end) return true;
    if (token.empty) continue;
    if (token.closing) {
      const index = openTags.findLastIndex(
        ({ prefix, name }) => token.prefix === prefix && token.name === name,
      );
      if (index !== -1) openTags.splice(index);
    } else {
      openTags.push(token);
    }
  }
  return openTags.length > 0;
}

function contentEncoding(contentType: string | undefined) {
  if (!contentType) return undefined;
  try {
    return new MIMEType(contentType).params.get("charset") ?? undefined;
  } catch {
    return undefined;
  }
}

function useBeanAt(tokens: (Directive | QualifiedTag)[], cursor: number) {
  return tokens.find(
    (token): token is QualifiedTag =>
      token.kind === "tag" &&
      token.prefix === "jsp" &&
      token.name === "useBean" &&
      token.start <= cursor &&
      cursor < token.end,
  );
}

export function standardReferenceAt(
  source: string,
  cursor: number,
  configuration: JspPageConfiguration,
  kind: JspReference,
) {
  const configuredIgnore = configuration["el-ignored"] === "true";
  const configuredDeferredLiteral =
    configuration["deferred-syntax-allowed-as-literal"] === "true";
  const initial = [
    ...standardTokens(source, configuredIgnore, configuredDeferredLiteral),
  ];
  const pageIgnoreEl = pageSetting(initial, "isELIgnored");
  const ignoreEl = (pageIgnoreEl ?? String(configuredIgnore)) === "true";
  const deferredLiteral =
    (pageSetting(initial, "deferredSyntaxAllowedAsLiteral") ??
      String(configuredDeferredLiteral)) === "true";
  const tokens =
    ignoreEl === configuredIgnore &&
    deferredLiteral === configuredDeferredLiteral
      ? initial
      : [...standardTokens(source, ignoreEl, deferredLiteral)];
  let selected;
  if (kind === "include") {
    selected = tokens
      .filter(
        (token): token is Directive =>
          token.kind === "directive" && token.name === "include",
      )
      .map(({ attributes }) =>
        attributes.length === 1 ? attributes[0] : undefined,
      )
      .find(
        (file) =>
          file?.name === "file" && file.start <= cursor && cursor < file.end,
      );
    if (selected)
      selected = {
        ...selected,
        name: "file" as const,
        value: selected.value.replace(
          /\\(['"])|&(apos|quot);/g,
          (_token, escaped: string | undefined, entity: string | undefined) =>
            escaped ?? (entity === "apos" ? "'" : '"'),
        ),
      };
  } else {
    const usage = useBeanAt(tokens, cursor);
    if (!usage?.attributes) return { kind: "noReference" } as const;
    const elMayChange =
      pageIgnoreEl === undefined &&
      tokens.some(
        (token) => token.kind === "directive" && token.name === "include",
      );
    if (elMayChange) {
      const alternateTokens = [
        ...standardTokens(source, !ignoreEl, deferredLiteral),
      ];
      if (useBeanAt(alternateTokens, cursor)?.start !== usage.start)
        return { kind: "noReference" } as const;
      if (withinCustomTag(alternateTokens, cursor))
        return { kind: "unsupportedTagBody" } as const;
    }
    const { attributes } = usage;
    const canDecodeElQuotes = !ignoreEl && !elMayChange;
    selected = beanAttributeAt(
      canDecodeElQuotes
        ? attributes.map((attribute) => ({
            ...attribute,
            value: attribute.value.replace(/\\([$#])/g, "$1"),
          }))
        : attributes,
      cursor,
    );
  }
  if (!selected) return { kind: "noReference" } as const;
  if (withinCustomTag(tokens, cursor))
    return { kind: "unsupportedTagBody" } as const;

  const { value } = selected;
  const bom = source.startsWith("\ufeff");
  const encodings = [
    configuration["page-encoding"],
    pageSetting(tokens, "pageEncoding"),
  ].filter((encoding): encoding is string => encoding !== undefined);
  if (!bom && !encodings.length) {
    const charset = contentEncoding(pageSetting(tokens, "contentType"));
    if (charset) encodings.push(charset);
  }
  if (
    encodings.some((encoding) => !/^utf-?8$/i.test(encoding)) ||
    (!bom && !encodings.length && /\P{ASCII}/u.test(value))
  )
    return { kind: "unsupportedEncoding" } as const;
  return { kind: "found", value, attribute: selected.name } as const;
}
