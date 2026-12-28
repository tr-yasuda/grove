import { XMLParser, type XMLMetaData } from "fast-xml-parser";
import {
  MAX_JPA_DECLARATIONS,
  MAX_JPA_SOURCE_BYTES,
  type JpaDeclaration,
  type JpaResult,
  type JpaXmlKind,
} from "./jpaDeclarations.ts";

const persistenceNamespaces = [
  "https://jakarta.ee/xml/ns/persistence",
  "http://xmlns.jcp.org/xml/ns/persistence",
  "http://java.sun.com/xml/ns/persistence",
];
const ormNamespaces = persistenceNamespaces.map(
  (namespace) => `${namespace}/orm`,
);
const metadata = XMLParser.getMetaDataSymbol().valueOf();

const parser = new XMLParser({
  preserveOrder: true,
  ignoreAttributes: false,
  parseTagValue: false,
  ignoreDeclaration: true,
  ignorePiTags: true,
  trimValues: false,
  captureMetaData: true,
  cdataPropName: "#cdata",
  processEntities: false,
});

type XmlNode = {
  [name: string]: readonly XmlNode[] | string | Record<string, string>;
  [key: symbol]: XMLMetaData | undefined;
};

type Element = {
  name: string;
  namespace: string | undefined;
  namespaces: ReadonlyMap<string, string>;
  attributes: Readonly<Record<string, string>>;
  children: readonly XmlNode[];
  offset: number;
  endOffset?: number;
};

const predefinedEntities = new Map([
  ["amp", "&"],
  ["lt", "<"],
  ["gt", ">"],
  ["apos", "'"],
  ["quot", '"'],
]);

function decodeXmlReferences(value: string) {
  return value.replace(
    /&([^;\s<>&]*);|&/gu,
    (_match, reference: string | undefined) => {
      const predefined = predefinedEntities.get(reference ?? "");
      if (predefined !== undefined) return predefined;
      const numeric =
        reference && /^#(?:x([0-9a-fA-F]+)|([0-9]+))$/.exec(reference);
      const code = numeric
        ? Number.parseInt(numeric[1] ?? numeric[2], numeric[1] ? 16 : 10)
        : 0;
      if (
        code === 9 ||
        code === 10 ||
        code === 13 ||
        (code >= 32 && code <= 0xd7ff) ||
        (code >= 0xe000 && code <= 0xfffd) ||
        (code >= 0x10000 && code <= 0x10ffff)
      )
        return String.fromCodePoint(code);
      throw Error("XML の文字参照が無効です。");
    },
  );
}

function elements(
  nodes: readonly XmlNode[],
  inherited: ReadonlyMap<string, string>,
) {
  const children: Element[] = [];
  for (const node of nodes) {
    const label = Object.keys(node).find(
      (key) => key !== ":@" && !key.startsWith("#"),
    );
    const content = label && node[label];
    const { startIndex: offset, endIndex: endOffset } = node[metadata] ?? {};
    if (!label || !Array.isArray(content) || typeof offset !== "number")
      continue;
    const rawAttributes = node[":@"] as
      | Readonly<Record<string, string>>
      | undefined;
    const attributes = Object.fromEntries(
      Object.entries(rawAttributes ?? {}).map(([name, value]) => [
        name,
        decodeXmlReferences(value.replace(/\r\n?|\n|\t/g, " ")),
      ]),
    );
    const definitions = Object.entries(attributes).filter(
      ([key]) => key === "@_xmlns" || key.startsWith("@_xmlns:"),
    );
    const namespaces =
      definitions.length === 0
        ? inherited
        : new Map([
            ...inherited,
            ...definitions.map(([key, value]): [string, string] => [
              key.slice(8),
              value,
            ]),
          ]);
    const [prefix, local, extra] = label.split(":");
    if (extra !== undefined) continue;
    children.push({
      name: local ?? prefix,
      namespace: namespaces.get(local === undefined ? "" : prefix),
      namespaces,
      attributes,
      children: content,
      offset,
      endOffset,
    });
  }
  return children;
}

function localChildren(parent: Element, name?: string) {
  return elements(parent.children, parent.namespaces).filter(
    (child) =>
      child.namespace === parent.namespace &&
      (name === undefined || child.name === name),
  );
}

function elementText(element: Element) {
  if (elements(element.children, element.namespaces).length) return "";
  return element.children
    .map((child) => {
      const literal = child["#text"];
      if (typeof literal === "string") return decodeXmlReferences(literal);
      const cdata = child["#cdata"];
      return Array.isArray(cdata) && typeof cdata[0]?.["#text"] === "string"
        ? cdata[0]["#text"]
        : "";
    })
    .join("")
    .trim();
}

// XML 1.0 の NameStartChar、NameChar、Char の範囲。
const xmlNameStartCharacters =
  String.raw`:_A-Za-z\u00c0-\u00d6\u00d8-\u00f6\u00f8-\u02ff\u0370-\u037d\u037f-\u1fff` +
  String.raw`\u200c-\u200d\u2070-\u218f\u2c00-\u2fef\u3001-\ud7ff\uf900-\ufdcf\ufdf0-\ufffd\u{10000}-\u{effff}`;
const processingInstructionTarget = new RegExp(
  String.raw`^[${xmlNameStartCharacters}][${xmlNameStartCharacters}.0-9\u00b7\u0300-\u036f\u203f-\u2040-]*(?=[ \t\r\n]|$)`,
  "u",
);
const invalidXmlCharacter =
  /[^\t\n\r\u0020-\ud7ff\ue000-\ufffd\u{10000}-\u{10ffff}]/u;

function prepareXmlForParser(content: string): string | undefined {
  if (invalidXmlCharacter.test(content)) return undefined;
  const markupStarts = /<!DOCTYPE\b|<!--|<!\[CDATA\[|<\?/g;
  const parts: string[] = [];
  let unchangedStart = 0;
  for (
    let start = markupStarts.exec(content);
    start;
    start = markupStarts.exec(content)
  ) {
    const tag = start[0];
    if (tag === "<!DOCTYPE") return undefined;
    const bodyStart = markupStarts.lastIndex;
    const closing = tag === "<!--" ? "-->" : tag === "<![CDATA[" ? "]]>" : "?>";
    const end = content.indexOf(closing, bodyStart);
    if (end === -1) return undefined;
    if (tag === "<!--" && content.indexOf("--", bodyStart) !== end)
      return undefined;
    if (tag === "<?") {
      const instruction = content.slice(bodyStart, end);
      const target = processingInstructionTarget.exec(instruction)?.[0];
      if (target === undefined) return undefined;
      if (/^xml$/i.test(target)) {
        if (target !== "xml" || start.index !== 0) return undefined;
      } else if (target.length < instruction.length) {
        // fast-xml-parser は PI データの引用符を属性として読む。オフセットと改行を保って、無視するデータだけを空白にする。
        const dataStart = bodyStart + target.length;
        parts.push(
          content.slice(unchangedStart, dataStart),
          content.slice(dataStart, end).replace(/[^\r\n]/g, " "),
        );
        unchangedStart = end;
      }
    }
    markupStarts.lastIndex = end + closing.length;
  }
  return parts.length
    ? parts.join("") + content.slice(unchangedStart)
    : content;
}

export function xmlJpaDeclarations(source: string): JpaResult {
  if (Buffer.byteLength(source) > MAX_JPA_SOURCE_BYTES)
    return { kind: "tooLarge" };
  const content = source.replace(/^\ufeff/, "");
  try {
    return inspectXml(content);
  } catch {
    return { kind: "syntax" };
  }
}

function hasOnlyXmlEpilog(content: string, offset: number) {
  const token = /[ \t\r\n]+|<!--[\s\S]*?-->|<\?[\s\S]*?\?>/y;
  token.lastIndex = offset;
  while (token.lastIndex < content.length) {
    if (!token.test(content)) return false;
  }
  return true;
}

function inspectXml(content: string): JpaResult {
  const prepared = prepareXmlForParser(content);
  if (prepared === undefined) return { kind: "syntax" };
  const nodes = parser.parse(prepared, true) as XmlNode[];
  const roots = elements(nodes, new Map());
  if (
    roots.length !== 1 ||
    nodes.some(
      (node) =>
        "#cdata" in node ||
        (typeof node["#text"] === "string" && node["#text"].trim()),
    )
  )
    return { kind: "syntax" };
  const root = roots[0];
  // fast-xml-parser 5.12.1 は自己閉じルートの直後に文字があっても受理する。
  if (
    root.endOffset === undefined ||
    !hasOnlyXmlEpilog(content, root.endOffset)
  )
    return { kind: "syntax" };
  const declarations: (Omit<JpaDeclaration, "line"> & { offset: number })[] =
    [];
  function add(
    element: Element,
    kind: JpaXmlKind,
    owner = "",
    name = "",
    member = "",
    metadataComplete?: true,
  ) {
    declarations.push({
      offset: element.offset,
      kind,
      owner,
      member,
      name,
      ...(metadataComplete && { metadataComplete }),
    });
  }
  if (
    root.name === "persistence" &&
    persistenceNamespaces.includes(root.namespace ?? "")
  ) {
    for (const unit of localChildren(root, "persistence-unit")) {
      const unitName = unit.attributes["@_name"] ?? "";
      add(unit, "persistence-unit", "", unitName);
      for (const entry of localChildren(unit)) {
        if (entry.name === "class" || entry.name === "mapping-file") {
          const value = elementText(entry);
          if (value) add(entry, entry.name, unitName, value);
        }
      }
    }
  }
  if (
    root.name === "entity-mappings" &&
    ormNamespaces.includes(root.namespace ?? "")
  ) {
    const packageElement = localChildren(root, "package")[0];
    const defaultPackage = packageElement ? elementText(packageElement) : "";
    for (const entry of localChildren(root)) {
      if (entry.name === "persistence-unit-metadata") {
        for (const flag of localChildren(
          entry,
          "xml-mapping-metadata-complete",
        ))
          add(flag, "xml-mapping-metadata-complete");
      }
      if (
        entry.name !== "entity" &&
        entry.name !== "mapped-superclass" &&
        entry.name !== "embeddable"
      )
        continue;
      const className = entry.attributes["@_class"]?.trim();
      if (!className) continue;
      const owner =
        !defaultPackage || className.includes(".")
          ? className
          : `${defaultPackage}.${className}`;
      const flag = entry.attributes["@_metadata-complete"]?.trim();
      add(
        entry,
        entry.name,
        owner,
        entry.attributes["@_name"],
        "",
        flag === "true" || flag === "1" ? true : undefined,
      );
      for (const table of localChildren(entry, "table"))
        add(table, "table", owner, table.attributes["@_name"]);
      for (const attributes of localChildren(entry, "attributes")) {
        for (const attribute of localChildren(attributes)) {
          for (const column of localChildren(attribute, "column"))
            add(
              column,
              "column",
              owner,
              column.attributes["@_name"],
              attribute.attributes["@_name"],
            );
        }
      }
    }
  }
  if (declarations.length > MAX_JPA_DECLARATIONS) return { kind: "tooMany" };
  let line = 1;
  const endings = content.matchAll(/\r\n?|\n/g);
  let next = endings.next().value;
  return {
    kind: "declarations",
    declarations: declarations
      .sort((first, second) => first.offset - second.offset)
      .map(({ offset, ...declaration }) => {
        while (next && next.index < offset) {
          line++;
          next = endings.next().value;
        }
        return { ...declaration, line };
      }),
  };
}
