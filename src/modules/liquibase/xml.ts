import { XMLParser, type XMLMetaData } from "fast-xml-parser";
import {
  normalizeAttributes,
  hasExternalChangeInput,
  type Changelog,
  type SqlReference,
} from "./changelog.ts";

const metadata = XMLParser.getMetaDataSymbol().valueOf();
const xmlParser = new XMLParser({
  preserveOrder: true,
  ignoreAttributes: false,
  parseTagValue: false,
  ignoreDeclaration: true,
  ignorePiTags: true,
  trimValues: false,
  processEntities: false,
  cdataPropName: "#cdata",
  captureMetaData: true,
  maxNestedTags: 64,
});
const changelogNamespace = "http://www.liquibase.org/xml/ns/dbchangelog";
const documentType = /<!DOCTYPE\b/;

type RawNode = {
  [name: string]: readonly RawNode[] | string | Record<string, string>;
  [key: symbol]: XMLMetaData | undefined;
};
type Element = {
  name: string;
  line: number;
  attributes: ReadonlyMap<string, string>;
  content: (Element | string)[];
};

function malformed() {
  return Error("Invalid Liquibase XML");
}

const predefined = new Map([
  ["amp", "&"],
  ["lt", "<"],
  ["gt", ">"],
  ["apos", "'"],
  ["quot", '"'],
]);
const xmlCharacter =
  /^[\t\n\r\u0020-\ud7ff\ue000-\ufffd\u{10000}-\u{10ffff}]$/u;
function decodeReferences(value: string) {
  return value.replace(
    /&([^;\s<>&]*);|&/gu,
    (_match, reference: string | undefined) => {
      const definition = predefined.get(reference ?? "");
      if (definition !== undefined) return definition;
      const numeric = reference && /^#(?:x([\da-f]+)|(\d+))$/i.exec(reference);
      const code = numeric
        ? Number.parseInt(numeric[1] ?? numeric[2], numeric[1] ? 16 : 10)
        : 0;
      const decoded = code <= 0x10ffff ? String.fromCodePoint(code) : "";
      if (!xmlCharacter.test(decoded)) throw malformed();
      return decoded;
    },
  );
}

export function parseXmlChangelog(source: string): Changelog {
  const content = source.replace(/^\ufeff/, "").replace(/\r\n?/g, "\n");
  if (documentType.test(content)) throw malformed();
  const nodes = xmlParser.parse(content, true) as RawNode[];
  let line = 1;
  let lineEnd = content.indexOf("\n");
  function sourceLine(offset: number) {
    while (lineEnd !== -1 && lineEnd < offset) {
      line++;
      lineEnd = content.indexOf("\n", lineEnd + 1);
    }
    return line;
  }
  function parseNodes(
    rawNodes: readonly RawNode[],
    inherited: ReadonlyMap<string, string>,
  ): (Element | string)[] {
    const children: (Element | string)[] = [];
    let text = "";
    for (const node of rawNodes) {
      const literal = node["#text"];
      const cdata = node["#cdata"];
      if (typeof literal === "string") {
        text += decodeReferences(literal);
        continue;
      }
      if (Array.isArray(cdata)) {
        const value: unknown = cdata[0]?.["#text"];
        if (typeof value !== "string") throw malformed();
        text += value;
        continue;
      }
      if (text.trim()) children.push(text);
      text = "";
      const label = Object.keys(node).find((key) => key !== ":@");
      const rawChildren = label && node[label];
      const offset = node[metadata]?.startIndex;
      if (!label || !Array.isArray(rawChildren) || offset === undefined)
        throw malformed();
      const rawAttributes = node[":@"] as Record<string, string> | undefined;
      const attributes = new Map<string, string>();
      const namespaces = new Map(inherited);
      for (const [key, raw] of Object.entries(rawAttributes ?? {})) {
        const attribute = key.slice(2);
        const value = decodeReferences(raw.replace(/[\t\n]/g, " "));
        if (attribute === "xmlns") namespaces.set("", value);
        else if (attribute.startsWith("xmlns:"))
          namespaces.set(attribute.slice(6), value);
        else if (!attribute.includes(":")) attributes.set(attribute, value);
      }
      const [first, local] = label.split(":");
      const namespace = namespaces.get(local === undefined ? "" : first);
      const name =
        namespace === changelogNamespace || (local === undefined && !namespace)
          ? (local ?? first)
          : `{${namespace ?? ""}}${local ?? first}`;
      const elementLine = sourceLine(offset);
      children.push({
        name,
        line: elementLine,
        attributes,
        content: parseNodes(rawChildren, namespaces),
      });
    }
    if (text.trim()) children.push(text);
    return children;
  }
  const roots = parseNodes(nodes, new Map());
  const root = roots[0];
  const rootEnd = nodes[0]?.[metadata]?.endIndex;
  if (
    roots.length !== 1 ||
    typeof root !== "object" ||
    root.name !== "databaseChangeLog" ||
    rootEnd === undefined
  )
    throw malformed();
  const epilog = /[ \t\n]+|<!--[\s\S]*?-->|<\?[\s\S]*?\?>/y;
  epilog.lastIndex = rootEnd;
  while (epilog.lastIndex < content.length)
    if (!epilog.test(content)) throw malformed();

  function structure(element: Element, omitIdentity = false): unknown {
    const attributes = new Map(element.attributes);
    if (omitIdentity) attributes.delete("logicalFilePath");
    return [
      element.name,
      normalizeAttributes(attributes),
      element.content.map((child) =>
        typeof child === "string" ? child : structure(child),
      ),
    ];
  }
  return {
    attributes: root.attributes,
    entries: root.content.map((entry) => {
      if (typeof entry === "string") throw malformed();
      const sqlFiles: SqlReference[] = [];
      let unsupported = false;
      function visitChildren(element: Element, parent: string) {
        if (
          element.name === "sqlFile" &&
          (parent === "changeSet" || parent === "rollback")
        )
          sqlFiles.push(element);
        if (
          element.name.startsWith("{") ||
          hasExternalChangeInput(element.name) ||
          [...element.attributes.keys()].some(
            (attribute) =>
              !(element.name === "sqlFile" && attribute === "path") &&
              hasExternalChangeInput(attribute),
          )
        )
          unsupported = true;
        for (const child of element.content)
          if (typeof child !== "string") visitChildren(child, element.name);
      }
      if (entry.name === "changeSet" || entry.name === "preConditions")
        visitChildren(entry, "databaseChangeLog");
      else if (entry.name === "include" && entry.content.length)
        unsupported = true;
      return {
        name: entry.name,
        line: entry.line,
        attributes: entry.attributes,
        signature: JSON.stringify(structure(entry, entry.name === "changeSet")),
        sqlFiles,
        unsupported: unsupported ? true : undefined,
      };
    }),
  };
}
