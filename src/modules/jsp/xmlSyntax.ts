import { parseXmlDocument, type Element } from "slimdom";

import {
  XmlDoctype,
  xmlDeclaredEncoding,
  xmlStartTags,
} from "../editor/xmlSource.ts";
export { xmlDeclaredEncoding };
const jspNamespace = "http://java.sun.com/JSP/Page";

export function hasXmlJspRoot(source: string) {
  try {
    const { value: tag } = xmlStartTags(source).next();
    if (!tag || !/(?:^|:)root$/.test(tag.name)) return false;
    const startTag = source.slice(tag.start, tag.end);
    const standaloneRoot = startTag.endsWith("/>")
      ? startTag
      : `${startTag.slice(0, -1)}/>`;
    return (
      parseXmlDocument(standaloneRoot).documentElement?.namespaceURI ===
      jspNamespace
    );
  } catch (error) {
    // A DTD can supply the root namespace. Falling back to standard syntax
    // would turn directives inside XML comments into navigation targets.
    return error instanceof XmlDoctype && /(?:^|:)root$/.test(error.root ?? "");
  }
}

function withinUnverifiedBody(element: Element, taglibUris: readonly string[]) {
  for (
    let parent = element.parentElement;
    parent;
    parent = parent.parentElement
  ) {
    const uri = parent.namespaceURI;
    if (uri === jspNamespace) {
      if (/^(?:text|scriptlet|expression|declaration)$/.test(parent.localName))
        return true;
    } else if (
      uri &&
      (taglibUris.includes(uri) ||
        /^(?:urn:jsptld:|urn:jsptagdir:|jakarta\.tags\.|http:\/\/(?:java\.sun\.com|xmlns\.jcp\.org)\/jsp\/jstl\/)/.test(
          uri,
        ))
    ) {
      return true;
    }
  }
  return false;
}

export function xmlIncludeAt(
  source: string,
  cursor: number,
  configuredEncoding?: string,
  taglibUris: readonly string[] = [],
) {
  const encoding = xmlDeclaredEncoding(source);
  if (
    [encoding, configuredEncoding].some(
      (name) => name !== undefined && !/^utf-?8$/i.test(name),
    )
  )
    return { kind: "unsupportedEncoding" } as const;
  try {
    const tags = [...xmlStartTags(source)];
    const index = tags.findIndex(
      ({ start, end }) => start <= cursor && cursor < end,
    );
    if (index === -1) return { kind: "noReference" } as const;
    const document = parseXmlDocument(source);
    // In the absence of a DTD, each DOM element corresponds to one start tag, in document order.
    const elements = document.getElementsByTagName("*");
    if (tags.length !== elements.length)
      return { kind: "unsupportedMarkup" } as const;
    if (
      elements.some((element) => {
        if (
          element.namespaceURI !== jspNamespace ||
          element.localName !== "directive.page"
        )
          return false;
        const pageEncoding = element.getAttribute("pageEncoding");
        return pageEncoding !== null && !/^utf-?8$/i.test(pageEncoding);
      })
    )
      return { kind: "unsupportedEncoding" } as const;
    const element = elements[index];
    if (
      element.namespaceURI !== jspNamespace ||
      element.localName !== "directive.include"
    )
      return { kind: "noReference" } as const;
    if (withinUnverifiedBody(element, taglibUris))
      return { kind: "unsupportedTagBody" } as const;
    if (
      element.childNodes.some(
        (child) =>
          child.nodeType !== 3 || /[^ \t\r\n]/.test(child.textContent ?? ""),
      ) ||
      element.attributes.some(
        (attribute) =>
          attribute.name !== "file" &&
          attribute.namespaceURI !== "http://www.w3.org/2000/xmlns/",
      )
    )
      return { kind: "unsupportedMarkup" } as const;
    const tag = tags[index];
    const offset = tag.start + tag.name.length + 1;
    const attributes =
      /[ \t\r\n]+([^ \t\r\n=]+)[ \t\r\n]*=[ \t\r\n]*(?:"([^"]*)"|'([^']*)')/dg;
    for (const attribute of source
      .slice(offset, tag.end)
      .matchAll(attributes)) {
      if (attribute[1] !== "file") continue;
      const range = attribute.indices?.[2] ?? attribute.indices?.[3];
      const value = element.getAttribute("file");
      if (
        range &&
        value !== null &&
        cursor >= offset + range[0] &&
        cursor < offset + range[1]
      )
        return { kind: "found", value } as const;
    }
    return { kind: "noReference" } as const;
  } catch {
    return { kind: "unsupportedMarkup" } as const;
  }
}
