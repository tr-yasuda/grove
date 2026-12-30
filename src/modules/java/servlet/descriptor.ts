import { parseXmlDocument, type Element } from "slimdom";

export const MAX_WEB_XML_BYTES = 512 * 1024;
const MAX_SERVLET_MAPPINGS = 512;
const webAppNamespaces = new Set([
  null,
  "http://java.sun.com/xml/ns/j2ee",
  "http://java.sun.com/xml/ns/javaee",
  "http://xmlns.jcp.org/xml/ns/javaee",
  "https://jakarta.ee/xml/ns/jakartaee",
]);
const javaIdentifier = String.raw`[$_\p{ID_Start}\p{Sc}\p{Pc}][$\p{ID_Continue}\p{Sc}\p{Pc}]*`;
const binaryClassName = new RegExp(
  `^${javaIdentifier}(?:\\.${javaIdentifier})*$`,
  "u",
);

export type XmlPosition = { line: number; column: number };
type XmlValue = XmlPosition & { value: string };
type PatternKind =
  | "root"
  | "default"
  | "path"
  | "extension"
  | "exact"
  | "invalid"
  | "missing";
type ServletTarget =
  | { kind: "class" | "jsp" | "invalidClass" | "invalidJsp"; entry: XmlValue }
  | { kind: "missing" | "invalid" };
type ServletDeclaration =
  | { kind: "declared"; name: XmlValue; target: ServletTarget }
  | { kind: "invalidName" | "invalidDeclaration" | "missing" | "duplicate" };

export type ServletMapping = {
  position: XmlPosition;
  pattern?: XmlValue;
  patternKind: PatternKind;
  duplicatePattern: boolean;
  mappingName?: XmlValue;
  servlet: ServletDeclaration;
};

export type ServletMappings =
  | { kind: "mappings"; rows: ServletMapping[] }
  | { kind: "syntax" | "doctype" | "notWebApp" | "tooLarge" | "tooMany" };

export function readServletMappings(source: string): ServletMappings {
  if (Buffer.byteLength(source) > MAX_WEB_XML_BYTES)
    return { kind: "tooLarge" };
  const text = source.replace(/^\ufeff/u, "");
  const openings: XmlPosition[] = [];
  const lineEndings = text.matchAll(/\r\n?|\n/gu);
  let nextEnding = lineEndings.next().value;
  let line = 1;
  let lineStart = 0;
  // slimdom validates structure and resolves names and entities. This pass only
  // excludes DTDs before parsing and records starts of elements in document order.
  for (
    let offset = text.indexOf("<");
    offset !== -1;
    offset = text.indexOf("<", offset + 1)
  ) {
    const terminator = text.startsWith("<!--", offset)
      ? "-->"
      : text.startsWith("<![CDATA[", offset)
        ? "]]>"
        : text.startsWith("<?", offset)
          ? "?>"
          : undefined;
    if (terminator) {
      const closing = text.indexOf(terminator, offset + 2);
      if (closing === -1) return { kind: "syntax" };
      offset = closing + terminator.length - 1;
      continue;
    }
    if (text.startsWith("<!DOCTYPE", offset)) return { kind: "doctype" };
    if (text[offset + 1] === "/" || text[offset + 1] === "!") continue;
    while (nextEnding && nextEnding.index < offset) {
      line++;
      lineStart = nextEnding.index + nextEnding[0].length;
      nextEnding = lineEndings.next().value;
    }
    openings.push({ line, column: offset - lineStart + 1 });
  }

  try {
    const root = parseXmlDocument(text).documentElement;
    if (
      root?.localName !== "web-app" ||
      !webAppNamespaces.has(root.namespaceURI)
    )
      return { kind: "notWebApp" };
    const elements = [root, ...root.getElementsByTagName("*")];
    if (elements.length !== openings.length) return { kind: "syntax" };
    const positions = new Map(
      elements.map((element, index) => [element, openings[index]]),
    );
    return readWebApp(root, positions);
  } catch {
    return { kind: "syntax" };
  }
}

function children(parent: Element, name: string) {
  return [...parent.children].filter(
    (child) =>
      child.namespaceURI === parent.namespaceURI && child.localName === name,
  );
}

function descriptorValue(element?: Element) {
  const text = element?.children.length === 0 ? element.textContent : undefined;
  if (text === undefined || text === null) return undefined;
  // Servlet 6 §14.2 removes only XML whitespace at the boundaries.
  const xmlWhitespace = " \t\r\n";
  let start = 0;
  let end = text.length;
  while (start < end && xmlWhitespace.includes(text[start])) start++;
  while (end > start && xmlWhitespace.includes(text[end - 1])) end--;
  return text.slice(start, end);
}

function singleElement(elements: Element[]) {
  return elements.length === 1 ? elements[0] : undefined;
}

function patternKind(value: string): PatternKind {
  if (value === "") return "root";
  if (value === "/") return "default";
  if (/[\r\n]/u.test(value)) return "invalid";
  if (value.startsWith("*.")) return "extension";
  if (value.startsWith("/") && value.endsWith("/*")) return "path";
  return "exact";
}

function readWebApp(
  root: Element,
  positions: ReadonlyMap<Element, XmlPosition>,
): ServletMappings {
  function position(element: Element) {
    const position = positions.get(element);
    if (!position) throw Error("XML position is missing");
    return position;
  }
  function entry(element: Element, value: string): XmlValue {
    return { ...position(element), value };
  }

  const declarations = new Map<string, ServletDeclaration>();
  for (const declaration of children(root, "servlet")) {
    const names = children(declaration, "servlet-name");
    for (const name of names) {
      const value = descriptorValue(name);
      if (!value) continue;
      if (declarations.has(value)) {
        declarations.set(value, { kind: "duplicate" });
      } else if (names.length !== 1) {
        declarations.set(value, { kind: "invalidDeclaration" });
      } else {
        declarations.set(value, {
          kind: "declared",
          name: entry(name, value),
          target: readServletTarget(declaration, entry),
        });
      }
    }
  }

  const rows: ServletMapping[] = [];
  const seenPatterns = new Map<string, ServletMapping>();
  for (const mapping of children(root, "servlet-mapping")) {
    const name = singleElement(children(mapping, "servlet-name"));
    const value = descriptorValue(name);
    const mappingName = name && entry(name, value ?? "");
    const servlet = value
      ? (declarations.get(value) ?? { kind: "missing" as const })
      : { kind: "invalidName" as const };
    const patterns = children(mapping, "url-pattern");
    for (const element of patterns.length ? patterns : [undefined]) {
      if (rows.length === MAX_SERVLET_MAPPINGS) return { kind: "tooMany" };
      const patternValue = descriptorValue(element);
      const kind =
        patternValue !== undefined
          ? patternKind(patternValue)
          : element
            ? "invalid"
            : "missing";
      const row: ServletMapping = {
        position: position(element ?? mapping),
        pattern: element && entry(element, patternValue ?? ""),
        patternKind: kind,
        duplicatePattern: false,
        mappingName,
        servlet,
      };
      if (patternValue !== undefined && kind !== "invalid") {
        const previous = seenPatterns.get(patternValue);
        if (previous) {
          previous.duplicatePattern = true;
          row.duplicatePattern = true;
        } else seenPatterns.set(patternValue, row);
      }
      rows.push(row);
    }
  }
  return { kind: "mappings", rows };
}

function readServletTarget(
  declaration: Element,
  entry: (element: Element, value: string) => XmlValue,
): ServletTarget {
  const classes = children(declaration, "servlet-class");
  const pages = children(declaration, "jsp-file");
  if (classes.length + pages.length === 0) return { kind: "missing" };
  if (classes.length + pages.length !== 1) return { kind: "invalid" };
  const servletClass = classes[0];
  if (servletClass) {
    const value = descriptorValue(servletClass) ?? "";
    return {
      kind: binaryClassName.test(value) ? "class" : "invalidClass",
      entry: entry(servletClass, value),
    };
  }
  const page = pages[0];
  const value = descriptorValue(page) ?? "";
  return {
    kind: value.startsWith("/") ? "jsp" : "invalidJsp",
    entry: entry(page, value),
  };
}
