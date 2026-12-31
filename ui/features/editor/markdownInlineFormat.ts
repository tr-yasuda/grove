import { decodeHTML } from "entities";
import {
  Parser,
  Renderer,
  walkTokens,
  type Token,
  type TokensList,
} from "marked";
import {
  defaultTreeAdapter,
  html,
  parseFragment,
  serialize,
  type DefaultTreeAdapterTypes,
} from "parse5";
import {
  markdownBlocks,
  markdownMetadataEnd,
} from "../preview/markdownBlocks.ts";
import { isMarkdownMath } from "../preview/markdownMathTokens.ts";
import { BoundedTableTokenizer } from "../preview/markdownTableTokenizer.ts";

export type InlineFormat = "bold" | "italic" | "strike" | "code";

type InlineSource = { text: string; tokens: Token[] };
type FormatEdit = {
  from: number;
  to: number;
  text: string;
  start: number;
  end: number;
};
type Decoration = { body: string; decorated: string };

const maxSourceCodeUnits = 512 * 1024;
const tokenTypes = {
  bold: "strong",
  italic: "em",
  strike: "del",
  code: "codespan",
} as const;
const markers = { bold: ["**", "__"], italic: ["*", "_"], strike: ["~~", "~"] };
const renderer = new Renderer();

function inlineChildren(token: Token) {
  if (!("tokens" in token) || !token.tokens) return;
  if (token.type === "strong" || token.type === "em" || token.type === "del") {
    const length = (token.raw.length - token.text.length) / 2;
    return {
      leading: token.raw.slice(0, length),
      trailing: token.raw.slice(-length),
      tokens: token.tokens,
      destination: undefined,
    };
  }
  if (token.type === "link" && !token.autolink && token.raw.startsWith("[")) {
    const label = token.tokens.map((child: Token) => child.raw).join("");
    if (token.raw.startsWith("[" + label + "]"))
      return {
        leading: "[",
        trailing: token.raw.slice(1 + label.length),
        tokens: token.tokens,
        destination: [token.href, token.title],
      };
  }
}

function inlineMeaning(tokens: Token[], omit?: Token) {
  const result: (string | readonly unknown[])[] = [];
  function text(value: string) {
    const last = result.at(-1);
    if (typeof last === "string") result[result.length - 1] = last + value;
    else result.push(value);
  }
  function visit(tokens: Token[]) {
    for (const token of tokens) {
      const children = inlineChildren(token);
      if (token === omit) {
        if (children) visit(children.tokens);
        else if (token.type === "codespan") text(token.text);
      } else if (children) {
        result.push([token.type, children.leading, children.destination]);
        visit(children.tokens);
        result.push([children.trailing]);
      } else if (token.type === "text" && !token.escaped) {
        // Marked escapes incomplete entities before the browser reads character references.
        text(
          decodeHTML(
            renderer.text({ type: "text", raw: token.raw, text: token.text }),
          ),
        );
      } else {
        result.push([token.type, isMarkdownMath(token), token]);
      }
    }
  }
  visit(tokens);
  return JSON.stringify(result);
}

function hasInlineToken(
  tokens: Token[],
  test: (token: Token) => boolean,
): boolean {
  return tokens.some(
    (token) =>
      test(token) ||
      ("tokens" in token &&
        token.tokens !== undefined &&
        hasInlineToken(token.tokens, test)),
  );
}

function exactDecoration(
  styled: InlineSource,
  plain: InlineSource,
  { body, decorated }: Decoration,
  type: (typeof tokenTypes)[InlineFormat],
) {
  if (styled.text.length - plain.text.length !== decorated.length - body.length)
    return;
  let prefixEnd = 0;
  while (
    prefixEnd < plain.text.length &&
    styled.text[prefixEnd] === plain.text[prefixEnd]
  )
    prefixEnd++;
  let suffixStart = styled.text.length;
  let plainEnd = plain.text.length;
  while (
    plainEnd > 0 &&
    styled.text[suffixStart - 1] === plain.text[plainEnd - 1]
  ) {
    suffixStart--;
    plainEnd--;
  }

  const oldMeaning = inlineMeaning(plain.tokens);
  function matches(tokens: Token[], offset: number): Token | undefined {
    for (const token of tokens) {
      if (offset > prefixEnd) return;
      const children = inlineChildren(token);
      // Only remove the wrapper at the changed source range. Equal text can occur elsewhere.
      if (token.type === type) {
        const rest = offset + decorated.length;
        if (
          !isMarkdownMath(token) &&
          token.raw === decorated &&
          token.text === body &&
          styled.text.startsWith(decorated, offset) &&
          plain.text.startsWith(body, offset) &&
          rest >= suffixStart &&
          (!children ||
            !hasInlineToken(children.tokens, (child) => child.type === type)) &&
          inlineMeaning(styled.tokens, token) === oldMeaning
        )
          return token;
      } else if (children) {
        const child = matches(
          children.tokens,
          offset + children.leading.length,
        );
        if (child) return child;
      }
      offset += token.raw.length;
    }
  }
  return matches(styled.tokens, 0);
}

function sameEntries<Entry>(
  left: Entry[],
  right: Entry[],
  compare: (left: Entry, right: Entry) => boolean,
) {
  return (
    left.length === right.length &&
    left.every((entry, index) => compare(entry, right[index]))
  );
}

function hasRawHtml(tokens: TokensList) {
  if (!tokens.some((token) => token.raw.includes("<"))) return false;
  let found = false;
  walkTokens(tokens, (token) => {
    if (token.type === "html") found = true;
  });
  return found;
}

function preservesHtml(
  styled: TokensList,
  plain: TokensList,
  decoration: Token,
) {
  // An open HTML element can span several Markdown blocks and consume a generated tag.
  const marker = crypto.randomUUID();
  const renderer = new Renderer();
  const { strong, em, del, codespan } = renderer;
  function mark(token: Token, output: string) {
    return token === decoration
      ? output.replace(
          /^<(strong|em|del|code)>/,
          `<$1 data-grove-format="${marker}">`,
        )
      : output;
  }
  renderer.strong = (token) => mark(token, strong.call(renderer, token));
  renderer.em = (token) => mark(token, em.call(renderer, token));
  renderer.del = (token) => mark(token, del.call(renderer, token));
  renderer.codespan = (token) => mark(token, codespan.call(renderer, token));

  function unwrap(parent: DefaultTreeAdapterTypes.ParentNode): boolean {
    for (const [index, child] of parent.childNodes.entries()) {
      if (!("childNodes" in child)) continue;
      if (
        child.attrs.some(
          ({ name, value }) => name === "data-grove-format" && value === marker,
        )
      ) {
        parent.childNodes.splice(index, 1, ...child.childNodes);
        for (const moved of child.childNodes) moved.parentNode = parent;
        return true;
      }
      if (child.tagName !== "code" && child.tagName !== "pre" && unwrap(child))
        return true;
    }
    return false;
  }

  const context = defaultTreeAdapter.createElement("div", html.NS.HTML, []);
  const formatted = parseFragment(
    context,
    Parser.parse(styled, { renderer }),
    {},
  );
  return (
    unwrap(formatted) &&
    serialize(formatted) ===
      serialize(parseFragment(context, Parser.parse(plain), {}))
  );
}

function changesOneDecoration(
  styled: TokensList,
  plain: TokensList,
  decoration: Decoration,
  format: InlineFormat,
) {
  const styleLinks = Object.keys(styled.links);
  if (
    styleLinks.length !== Object.keys(plain.links).length ||
    styleLinks.some(
      (tag) =>
        styled.links[tag].href !== plain.links[tag]?.href ||
        styled.links[tag].title !== plain.links[tag]?.title,
    )
  )
    return false;

  let matched: Token | undefined;
  function inline(
    left: Partial<InlineSource>,
    right: Partial<InlineSource>,
    inTable = false,
  ) {
    if (left.text === right.text) return true;
    if (
      matched ||
      !left.tokens ||
      !right.tokens ||
      left.text === undefined ||
      right.text === undefined
    )
      return false;
    const expected = inTable
      ? {
          body: decoration.body.replaceAll("\\|", "|"),
          decorated: decoration.decorated.replaceAll("\\|", "|"),
        }
      : decoration;
    matched = exactDecoration(
      { text: left.text, tokens: left.tokens },
      { text: right.text, tokens: right.tokens },
      expected,
      tokenTypes[format],
    );
    return matched !== undefined;
  }

  function block(left: Token, right: Token): boolean {
    if (left.raw === right.raw) return left.type === right.type;
    switch (left.type) {
      case "heading":
        return (
          right.type === "heading" &&
          left.depth === right.depth &&
          inline(left, right)
        );
      case "text":
      case "paragraph":
        return right.type === left.type && inline(left, right);
      case "list":
        return (
          right.type === "list" &&
          left.ordered === right.ordered &&
          left.start === right.start &&
          left.loose === right.loose &&
          sameEntries(left.items, right.items, block)
        );
      case "list_item":
        return (
          right.type === "list_item" &&
          left.task === right.task &&
          left.checked === right.checked &&
          left.loose === right.loose &&
          !!left.tokens &&
          !!right.tokens &&
          sameEntries(left.tokens, right.tokens, block)
        );
      case "blockquote":
        return (
          right.type === "blockquote" &&
          !!left.tokens &&
          !!right.tokens &&
          sameEntries(left.tokens, right.tokens, block)
        );
      case "table":
        return (
          right.type === "table" &&
          sameEntries(left.align, right.align, (a, b) => a === b) &&
          sameEntries(
            [left.header, ...left.rows],
            [right.header, ...right.rows],
            (row, nextRow) =>
              sameEntries<InlineSource>(row, nextRow, (cell, nextCell) =>
                inline(cell, nextCell, true),
              ),
          )
        );
      default:
        return false;
    }
  }
  return (
    sameEntries(styled, plain, block) &&
    matched !== undefined &&
    ((!hasRawHtml(styled) && !hasRawHtml(plain)) ||
      preservesHtml(styled, plain, matched))
  );
}

export function parseInlineDocument(source: string) {
  if (source.length > maxSourceCodeUnits) throw Error("limit");
  try {
    return markdownBlocks(
      source.replace(/\r\n?/g, "\n"),
      true,
      new BoundedTableTokenizer(),
    ).tokens;
  } catch (error) {
    if (error instanceof RangeError) throw Error("limit");
    throw error;
  }
}

export function splitsSurrogatePair(source: string, offset: number) {
  const previous = source.charCodeAt(offset - 1);
  const next = source.charCodeAt(offset);
  return (
    previous >= 0xd800 && previous <= 0xdbff && next >= 0xdc00 && next <= 0xdfff
  );
}

function countBackticks(source: string, offset: number, step: -1 | 1) {
  let count = 0;
  while (source[offset] === "`") {
    count++;
    offset += step;
  }
  return count;
}

type RemovalEdit = {
  from: number;
  to: number;
  body: string;
  selectionInset?: number;
};

function combinedEmphasisEdits(
  source: string,
  start: number,
  end: number,
  format: "bold" | "italic",
): RemovalEdit[] {
  const candidates: RemovalEdit[] = [];
  const companion = format === "bold" ? "italic" : "bold";
  for (const marker of markers[format]) {
    for (const retained of markers[companion]) {
      const width = marker.length + retained.length;
      for (const [from, to] of [
        [start, end],
        [start - width, end + width],
      ]) {
        if (from < 0 || to > source.length || to - from <= 2 * width) continue;
        const leading = source.slice(from, from + width);
        const trailing = source.slice(to - width, to);
        if (leading === marker + retained && trailing === retained + marker)
          candidates.push({
            from,
            to,
            body: source.slice(from + marker.length, to - marker.length),
            selectionInset: retained.length,
          });
        if (leading === retained + marker && trailing === marker + retained)
          candidates.push({
            from: from + retained.length,
            to: to - retained.length,
            body: source.slice(from + width, to - width),
          });
      }
    }
  }
  return candidates;
}

function removalEdits(
  source: string,
  start: number,
  end: number,
  format: InlineFormat,
) {
  const selected = source.slice(start, end);
  const edits: RemovalEdit[] =
    format === "bold" || format === "italic"
      ? combinedEmphasisEdits(source, start, end, format)
      : [];
  if (format === "code") {
    const leftPad = source[start - 1] === " " ? 1 : 0;
    const rightPad = source[end] === " " ? 1 : 0;
    const leading = countBackticks(source, start - 1 - leftPad, -1);
    const trailing = countBackticks(source, end + rightPad, 1);
    if (leading > 0 && leading === trailing && leftPad === rightPad)
      edits.push({
        from: start - leading - leftPad,
        to: end + trailing + rightPad,
        body: selected,
      });

    const opening = countBackticks(selected, 0, 1);
    const closing = countBackticks(selected, selected.length - 1, -1);
    if (opening > 0 && closing === opening && selected.length > 2 * opening) {
      const rawBody = selected.slice(opening, -opening);
      const body =
        rawBody.startsWith(" ") && rawBody.endsWith(" ") && rawBody.trim()
          ? rawBody.slice(1, -1)
          : rawBody;
      edits.push({ from: start, to: end, body });
    }
    return edits;
  }
  for (const marker of markers[format]) {
    const from = start - marker.length;
    const to = end + marker.length;
    if (
      from >= 0 &&
      source.slice(from, start) === marker &&
      source.slice(end, to) === marker
    )
      edits.push({ from, to, body: selected });
    if (
      selected.length > 2 * marker.length &&
      selected.startsWith(marker) &&
      selected.endsWith(marker)
    )
      edits.push({
        from: start,
        to: end,
        body: selected.slice(marker.length, -marker.length),
      });
  }
  return edits;
}

function codeMarker(body: string) {
  let length = 1;
  for (const [run] of body.matchAll(/`+/g))
    length = Math.max(length, run.length + 1);
  return "`".repeat(length);
}

export function markdownInlineFormat(
  source: string,
  start: number,
  end: number,
  format: InlineFormat,
): FormatEdit {
  if (source.length > maxSourceCodeUnits) throw Error("limit");
  if (
    !Number.isInteger(start) ||
    !Number.isInteger(end) ||
    start < 0 ||
    end > source.length ||
    start >= end ||
    splitsSurrogatePair(source, start) ||
    splitsSurrogatePair(source, end)
  )
    throw Error("selection");
  const selection = source.slice(start, end);
  const body = selection.trim();
  if (!body || /[\r\n]/.test(selection)) throw Error("selection");
  start += selection.length - selection.trimStart().length;
  end = start + body.length;
  const metadataEnd = markdownMetadataEnd(source.split(/\r\n?|\n/));
  if (
    metadataEnd &&
    source.slice(0, start).split(/\r\n?|\n/).length <= metadataEnd
  )
    throw Error("structure");

  const before = parseInlineDocument(source);
  for (const removal of removalEdits(source, start, end, format)) {
    const { from, to, body, selectionInset = 0 } = removal;
    const after = parseInlineDocument(
      source.slice(0, from) + body + source.slice(to),
    );
    const decorated = source.slice(from, to);
    if (changesOneDecoration(before, after, { decorated, body }, format))
      return {
        from,
        to,
        text: body,
        start: from + selectionInset,
        end: from + body.length - selectionInset,
      };
  }
  for (const marker of format === "code"
    ? [codeMarker(body)]
    : markers[format]) {
    const pad =
      format === "code" && (body.startsWith("`") || body.endsWith("`"))
        ? " "
        : "";
    const decorated = marker + pad + body + pad + marker;
    const after = parseInlineDocument(
      source.slice(0, start) + decorated + source.slice(end),
    );
    if (changesOneDecoration(after, before, { decorated, body }, format)) {
      const bodyStart = start + marker.length + pad.length;
      return {
        from: start,
        to: end,
        text: decorated,
        start: bodyStart,
        end: bodyStart + body.length,
      };
    }
  }
  throw Error("structure");
}
