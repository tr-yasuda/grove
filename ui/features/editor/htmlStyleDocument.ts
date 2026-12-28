import { DecodingMode, HtmlEntityDecoder } from "entities/decode";
import { html, parse, type DefaultTreeAdapterTypes } from "parse5";

const htmlWhitespace = /[\t\n\f\r ]/;
const worktreeOrigin = "https://grove-worktree.invalid";
function isInlineCss(value: string | undefined) {
  return !value || value.toLowerCase() === "text/css";
}

function isLinkedCss(value: string | undefined) {
  if (!value) return true;
  const [essence] = value.split(";", 1);
  return (
    essence.replace(/^[\t\n\f\r ]+|[\t\n\f\r ]+$/g, "").toLowerCase() ===
    "text/css"
  );
}

type Element = DefaultTreeAdapterTypes.Element;

function attribute(element: Element, name: string) {
  return element.attrs.find((attribute) => attribute.name === name)?.value;
}

function classAt(source: string, offset: number) {
  let currentClass = "";
  let selected = false;
  let decoded = "";
  const decoder = new HtmlEntityDecoder((codePoint) => {
    decoded += String.fromCodePoint(codePoint);
  });
  for (let start = 0; start < source.length;) {
    let end = start + 1;
    let character = source[start];
    if (character === "&") {
      decoded = "";
      decoder.startEntity(DecodingMode.Attribute);
      const consumed = decoder.write(source, end);
      const length = consumed === -1 ? decoder.end() : consumed;
      if (length) {
        character = decoded;
        end = start + length;
      }
    }
    if (htmlWhitespace.test(character)) {
      if (selected || (start === offset && currentClass)) return currentClass;
      currentClass = "";
    } else {
      currentClass += character === "\0" ? "\uFFFD" : character;
      if (start <= offset && offset < end) selected = true;
    }
    start = end;
  }
  return selected || offset === source.length ? currentClass : undefined;
}

function localUrl(address: string, base: URL) {
  const normalized = address.replace(/[\t\n\r]/g, "");
  let start = 0;
  let end = normalized.length;
  while (normalized.charCodeAt(start) <= 0x20) start++;
  while (end > start && normalized.charCodeAt(end - 1) <= 0x20) end--;
  const url = normalized.slice(start, end);
  if (/^(?:\/\/|[a-z][a-z\d+.-]*:)|[\\\0]/i.test(url)) return undefined;
  return new URL(url, base);
}

function documentBase(href: string | undefined, documentUrl: URL) {
  if (href === undefined) return documentUrl;
  const protocol = URL.parse(href, documentUrl)?.protocol;
  // HTML の frozen base URL は、解析失敗・data:・javascript: を文書自身の URL に戻す。
  switch (protocol) {
    case undefined:
    case "data:":
    case "javascript:":
      return documentUrl;
    case documentUrl.protocol:
      return localUrl(href, documentUrl);
    case "vbscript:":
    default:
      return undefined;
  }
}

function svgStyleBody(node: Element, raw: string, offset: number) {
  const cdata = /^[\t\n\f\r ]*<!\[CDATA\[/.exec(raw);
  if (cdata) {
    const start = cdata[0].length;
    const end = raw.indexOf("]]>", start);
    if (end >= 0 && /^[\t\n\f\r ]*$/.test(raw.slice(end + 3)))
      return { offset: offset + start, text: raw.slice(start, end) };
  }
  const contents: string[] = [];
  for (const child of node.childNodes) {
    if (child.nodeName !== "#text" || !("value" in child)) return undefined;
    contents.push(child.value);
  }
  if (raw.replace(/\r\n?/g, "\n") === contents.join(""))
    return { offset, text: raw };
}

function linkedPath(href: string, base: URL, documentUrl: URL) {
  const url = localUrl(href, base);
  if (!url || url.pathname === documentUrl.pathname) return undefined;
  try {
    const path = url.pathname
      .slice(1)
      .split("/")
      .map((segment) => decodeURIComponent(segment));
    if (path.some((segment) => !segment || /[\\/\0]|^\.git$/i.test(segment)))
      return undefined;
    return path.join("/");
  } catch {
    return undefined;
  }
}

export function htmlStyleDocument(
  source: string,
  path: string,
  cursorOffset: number,
) {
  const document = parse(source, { sourceCodeLocationInfo: true });
  const nodes = document.childNodes.slice().reverse();
  const styles: { offset: number; text: string }[] = [];
  const hrefs: string[] = [];
  let partial = false;
  let baseHref: string | undefined;
  let className: string | undefined;

  while (nodes.length) {
    const node = nodes.pop();
    if (!node || !("tagName" in node)) continue;
    for (let index = node.childNodes.length - 1; index >= 0; index--)
      nodes.push(node.childNodes[index]);
    const location = node.sourceCodeLocation;
    const classLocation = location?.attrs?.class;
    if (
      classLocation &&
      classLocation.startOffset < cursorOffset &&
      cursorOffset <= classLocation.endOffset
    ) {
      const start = classLocation.startOffset;
      const raw = source.slice(start, classLocation.endOffset);
      const value = /^class[\t\n\f\r ]*=[\t\n\f\r ]*(["']?)/i.exec(raw);
      if (value) {
        const end = value[1] ? raw.length - 1 : raw.length;
        className = classAt(
          raw.slice(value[0].length, end),
          cursorOffset - start - value[0].length,
        );
      }
    }

    const isHtml = node.namespaceURI === html.NS.HTML;
    const isSvg = node.namespaceURI === html.NS.SVG;
    if (isHtml && node.tagName === "base" && baseHref === undefined)
      baseHref = attribute(node, "href");
    if (
      isHtml &&
      node.tagName === "link" &&
      isLinkedCss(attribute(node, "type"))
    ) {
      const rel = attribute(node, "rel")?.toLowerCase().split(htmlWhitespace);
      const href = attribute(node, "href");
      if (href && rel?.includes("stylesheet")) hrefs.push(href);
    }
    if (
      (isHtml || isSvg) &&
      node.tagName === "style" &&
      location?.startTag &&
      isInlineCss(attribute(node, "type"))
    ) {
      const offset = location.startTag.endOffset;
      // parse5 の HTML style に終了タグがない場合、endOffset に本文が含まれない。
      const end =
        location.endTag?.startOffset ??
        (isHtml ? source.length : location.endOffset);
      const text = source.slice(offset, end);
      const style = isSvg ? svgStyleBody(node, text, offset) : { offset, text };
      if (style) styles.push(style);
      else partial = true;
    }
  }

  if (!className) return undefined;
  const documentUrl = new URL(
    path.split("/").map(encodeURIComponent).join("/"),
    worktreeOrigin,
  );
  const base = documentBase(baseHref, documentUrl);
  const paths = new Set<string>();
  if (base) {
    for (const href of hrefs) {
      const stylesheet = linkedPath(href, base, documentUrl);
      if (stylesheet) paths.add(stylesheet);
    }
  }
  return { className, styles, paths: [...paths], partial };
}
