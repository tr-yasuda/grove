import { html, parse } from "parse5";

const reservedNames = new Set([
  "annotation-xml",
  "color-profile",
  "font-face",
  "font-face-src",
  "font-face-uri",
  "font-face-format",
  "font-face-name",
  "missing-glyph",
]);

export function customElementTagAt(source: string, cursor: number) {
  const document = parse(source, { sourceCodeLocationInfo: true });
  const pending = [...document.childNodes];
  while (pending.length) {
    const element = pending.pop()!;
    if (!("tagName" in element)) continue;
    for (const child of element.childNodes) pending.push(child);
    if ("content" in element) {
      for (const child of element.content.childNodes) pending.push(child);
    }
    const { tagName, sourceCodeLocation: location } = element;
    if (
      element.namespaceURI !== html.NS.HTML ||
      !/^[a-z][^A-Z\0\t\n\f\r />]*-[^A-Z\0\t\n\f\r />]*$/u.test(tagName) ||
      reservedNames.has(tagName)
    )
      continue;
    const start = location?.startTag?.startOffset;
    const end = location?.endTag?.startOffset;
    if (
      start !== undefined &&
      start < cursor &&
      cursor <= start + 1 + tagName.length
    )
      return tagName;
    if (
      end !== undefined &&
      end + 1 < cursor &&
      cursor <= end + 2 + tagName.length
    )
      return tagName;
  }
}
