import { DecodingMode, HtmlEntityDecoder } from "entities/decode";
import {
  parse,
  parseFragment,
  html,
  type DefaultTreeAdapterTypes,
} from "parse5";

const controllerAttribute = /^(?:(?:x|data)[:_-])?ng[:_-]+controller$/;
const controllerValue = /^(\S+)(?:\s+as\s+[\w$]+)?$/;

function cursorOnName(raw: string, cursor: number, start: number, end: number) {
  let entityLength = 0;
  const decoder = new HtmlEntityDecoder((point) => {
    entityLength += point > 0xffff ? 2 : 1;
  });
  let decodedOffset = 0;
  let nameStart: number | undefined;
  for (let offset = 0; offset < raw.length;) {
    if (decodedOffset === start) nameStart = offset;
    let rawLength = 1;
    let decodedLength = 1;
    if (raw[offset] === "&") {
      entityLength = 0;
      decoder.startEntity(DecodingMode.Attribute);
      const consumed = decoder.write(raw, offset + 1);
      const length = consumed === -1 ? decoder.end() : consumed;
      if (length) {
        rawLength = length;
        decodedLength = entityLength;
      }
    } else if (raw[offset] === "\r" && raw[offset + 1] === "\n") {
      rawLength = 2;
    }
    decodedOffset += decodedLength;
    offset += rawLength;
    if (decodedOffset >= end)
      return nameStart !== undefined && nameStart <= cursor && cursor <= offset;
  }
  return false;
}

function markupAt(nodes: DefaultTreeAdapterTypes.ChildNode[], cursor: number) {
  const pending = [...nodes];
  while (pending.length) {
    const element = pending.pop()!;
    if (!("tagName" in element)) continue;
    const location = element.sourceCodeLocation;
    const startTag = location?.startTag;
    if (startTag && location && startTag.startOffset <= cursor) {
      if (cursor <= startTag.endOffset) return { element };
      const end = location.endTag?.startOffset ?? location.endOffset;
      if (
        cursor < end &&
        element.tagName === "script" &&
        element.namespaceURI === html.NS.HTML &&
        element.attrs.some(
          ({ name, value }) => name === "type" && value === "text/ng-template",
        )
      )
        return { template: { start: startTag.endOffset, end } };
    }
    for (const child of element.childNodes) pending.push(child);
    if ("content" in element) {
      for (const child of element.content.childNodes) pending.push(child);
    }
  }
}

export function angularJsControllerAt(source: string, cursor: number) {
  const options = { sourceCodeLocationInfo: true };
  // A document parse drops table rows and cells in standalone templates.
  const markup =
    markupAt(parse(source, options).childNodes, cursor) ??
    markupAt(parseFragment(source, options).childNodes, cursor);
  let element = markup?.element;
  if (markup?.template) {
    const { start, end } = markup.template;
    source = source.slice(start, end);
    cursor -= start;
    element = markupAt(
      parseFragment(source, options).childNodes,
      cursor,
    )?.element;
  }
  if (!element) return;
  const attributes = element.attrs.filter(({ name }) =>
    controllerAttribute.test(name),
  );
  if (attributes.length !== 1) return;
  const [{ name, value }] = attributes;
  const location = element.sourceCodeLocation?.attrs?.[name];
  if (!location || cursor < location.startOffset || cursor > location.endOffset)
    return;
  const raw = source.slice(location.startOffset, location.endOffset);
  const prefix = /^[^\t\n\f\r =]+[\t\n\f\r ]*=[\t\n\f\r ]*(["']?)/.exec(raw);
  if (!prefix || value.includes("{{") || value.includes("}}")) return;
  const controller = controllerValue.exec(value.trim())?.[1];
  if (!controller) return;
  const start = value.length - value.trimStart().length;
  if (
    cursorOnName(
      raw.slice(prefix[0].length, prefix[1] ? -1 : undefined),
      cursor - location.startOffset - prefix[0].length,
      start,
      start + controller.length,
    )
  )
    return controller;
}
