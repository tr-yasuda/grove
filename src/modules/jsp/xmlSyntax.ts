import { parseXmlDocument, type Element } from "slimdom";
import {
  beanAttributeAt,
  type JspAttribute,
  type JspReference,
} from "./referenceAttributes.ts";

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

function withinUnverifiedBody(
  element: Element,
  taglibUris: readonly string[],
  kind: JspReference,
) {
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
      (kind === "bean" ||
        taglibUris.includes(uri) ||
        /^(?:urn:jsptld:|urn:jsptagdir:|jakarta\.tags\.|http:\/\/(?:java\.sun\.com|xmlns\.jcp\.org)\/jsp\/jstl\/)/.test(
          uri,
        ))
    ) {
      return true;
    }
  }
  return false;
}

export function xmlReferenceAt(
  source: string,
  cursor: number,
  kind: JspReference,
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
      element.localName !==
        (kind === "include" ? "directive.include" : "useBean")
    )
      return { kind: "noReference" } as const;
    if (withinUnverifiedBody(element, taglibUris, kind))
      return { kind: "unsupportedTagBody" } as const;
    if (
      kind === "include" &&
      (element.childNodes.some(
        (child) =>
          child.nodeType !== 3 || /[^ \t\r\n]/.test(child.textContent ?? ""),
      ) ||
        element.attributes.some(
          (attribute) =>
            attribute.name !== "file" &&
            attribute.namespaceURI !== "http://www.w3.org/2000/xmlns/",
        ))
    )
      return { kind: "unsupportedMarkup" } as const;
    const tag = tags[index];
    const offset = tag.start + tag.name.length + 1;
    const attributes =
      /[ \t\r\n]+([^ \t\r\n=]+)[ \t\r\n]*=[ \t\r\n]*(?:"([^"]*)"|'([^']*)')/dg;
    const values: JspAttribute[] = [];
    for (const attribute of source
      .slice(offset, tag.end)
      .matchAll(attributes)) {
      const name = attribute[1];
      if (name === "xmlns" || name.startsWith("xmlns:")) continue;
      const range = attribute.indices?.[2] ?? attribute.indices?.[3];
      const value = element.getAttribute(name);
      if (range && value !== null)
        values.push({
          name,
          value,
          start: offset + range[0],
          end: offset + range[1],
        });
    }
    if (kind === "bean") {
      const selected = beanAttributeAt(values, cursor);
      if (selected)
        return {
          kind: "found",
          value: selected.value,
          attribute: selected.name,
        } as const;
    } else {
      const file = values.find(
        ({ name, start, end }) =>
          name === "file" && start <= cursor && cursor < end,
      );
      if (file)
        return { kind: "found", value: file.value, attribute: "file" } as const;
    }
    return { kind: "noReference" } as const;
  } catch {
    return { kind: "unsupportedMarkup" } as const;
  }
}
