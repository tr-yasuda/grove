import {
  normalizeWordFields,
  WORD_NAMESPACE,
  STRICT_WORD_NAMESPACE,
} from "./wordFields.ts";
import { readPart, zipChecksums } from "./wordZip.ts";
import JSZip from "jszip";
import {
  parseXmlDocument,
  serializeToWellFormedString,
  type Element,
} from "slimdom";

const MAX_INPUT_BYTES = 8 * 1024 * 1024;
const MAX_XML_PART_BYTES = 8 * 1024 * 1024;
const MAX_EXPANDED_XML_BYTES = 16 * 1024 * 1024;

const MAX_XML_DEPTH = 64;
const MAX_XML_NODES = 100_000;
const MAX_XML_ATTRIBUTES_PER_ELEMENT = 128;

const CONTENT_TYPES_PART = "[Content_Types].xml";
const PACKAGE_RELATIONSHIPS_PART = "_rels/.rels";
const OPC_NAMESPACE = "http://schemas.openxmlformats.org/package/2006";
const OFFICE_RELATIONSHIPS =
  "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const STRICT_OFFICE_RELATIONSHIPS =
  "http://purl.oclc.org/ooxml/officeDocument/relationships";
const WORD_DOCUMENT_TYPE =
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml";

function countXmlNodes(xml: string, nodesRemaining: number): number {
  const markup = /<(?:!--|!\[CDATA\[|\?|!|\/)?/g;
  const tagCharacters = /["'<>]/g;
  let depth = 0;
  let nodes = 0;
  for (let match = markup.exec(xml); match; match = markup.exec(xml)) {
    const prefix = match[0];
    if (prefix !== "</" && ++nodes > nodesRemaining) throw new RangeError();
    if (prefix === "<!") throw new Error();
    if (prefix === "<!--" || prefix === "<![CDATA[" || prefix === "<?") {
      const endMarker =
        prefix === "<!--" ? "-->" : prefix === "<?" ? "?>" : "]]>";
      const end = xml.indexOf(endMarker, markup.lastIndex);
      if (end < 0) throw new Error();
      markup.lastIndex = end + endMarker.length;
      continue;
    }

    tagCharacters.lastIndex = markup.lastIndex;
    let character = tagCharacters.exec(xml);
    let attributes = 0;
    while (character && (character[0] === '"' || character[0] === "'")) {
      if (++attributes > MAX_XML_ATTRIBUTES_PER_ELEMENT) throw new RangeError();
      const closingQuote = xml.indexOf(character[0], tagCharacters.lastIndex);
      if (closingQuote < 0) throw new Error();
      tagCharacters.lastIndex = closingQuote + 1;
      character = tagCharacters.exec(xml);
    }
    if (!character || character[0] !== ">") throw new Error();
    markup.lastIndex = tagCharacters.lastIndex;
    if (prefix === "</") {
      if (--depth < 0) throw new Error();
    } else {
      if (depth >= MAX_XML_DEPTH) throw new RangeError();
      if (xml[character.index - 1] !== "/") depth++;
    }
  }
  if (depth !== 0) throw new Error();
  return nodes;
}

function partContentTypes(root: Element) {
  if (
    root.localName !== "Types" ||
    root.namespaceURI !== `${OPC_NAMESPACE}/content-types`
  ) {
    throw new Error();
  }
  const overrides = new Map<string, string>();
  const defaults = new Map<string, string>();
  for (const entry of root.children) {
    if (entry.namespaceURI !== root.namespaceURI) continue;
    const contentType = entry.getAttribute("ContentType")?.toLowerCase();
    if (!contentType) throw new Error();
    if (entry.localName === "Override") {
      const name = entry.getAttribute("PartName")?.toLowerCase();
      if (!name?.startsWith("/") || overrides.has(name)) throw new Error();
      overrides.set(name, contentType);
    } else if (entry.localName === "Default") {
      const extension = entry.getAttribute("Extension")?.toLowerCase();
      if (!extension || defaults.has(extension)) throw new Error();
      defaults.set(extension, contentType);
    }
  }
  return (name: string) => {
    const lowerName = name.toLowerCase();
    const extension = lowerName.slice(lowerName.lastIndexOf(".") + 1);
    return overrides.get(`/${lowerName}`) ?? defaults.get(extension);
  };
}

function mainDocumentRelationship(root: Element): Element {
  if (
    root.localName !== "Relationships" ||
    root.namespaceURI !== `${OPC_NAMESPACE}/relationships`
  ) {
    throw new Error();
  }
  const candidates = Array.from(root.children).filter((entry) => {
    const type = entry.getAttribute("Type");
    return (
      entry.localName === "Relationship" &&
      entry.namespaceURI === root.namespaceURI &&
      (type === `${OFFICE_RELATIONSHIPS}/officeDocument` ||
        type === `${STRICT_OFFICE_RELATIONSHIPS}/officeDocument`)
    );
  });
  if (
    candidates.length !== 1 ||
    ![null, "Internal"].includes(candidates[0].getAttribute("TargetMode"))
  )
    throw new Error();
  return candidates[0];
}

export class HiddenTextError extends Error {
  name = "HiddenTextError";
}

function readXmlRoot(text: string): Element {
  let root: Element | null;
  try {
    root = parseXmlDocument(text).documentElement;
  } catch {
    throw new Error();
  }
  if (!root) throw new Error();
  // Mammoth includes hidden runs as visible text and does not resolve visibility inherited from styles.
  for (const namespace of [WORD_NAMESPACE, STRICT_WORD_NAMESPACE]) {
    for (const property of ["vanish", "webHidden"]) {
      for (const setting of Array.from(
        root.getElementsByTagNameNS(namespace, property),
      )) {
        const enabled = setting.getAttributeNS(namespace, "val");
        if (enabled === null || !["0", "off", "false"].includes(enabled))
          throw new HiddenTextError();
      }
    }
  }
  return root;
}

function decodeXml(data: Uint8Array): string {
  try {
    if (data[0] === 0xff && data[1] === 0xfe) {
      return new TextDecoder("utf-16le", { fatal: true }).decode(data);
    }
    if (data[0] === 0xfe && data[1] === 0xff) {
      return new TextDecoder("utf-16be", { fatal: true }).decode(data);
    }
    return new TextDecoder("utf-8", { fatal: true }).decode(data);
  } catch {
    throw new Error();
  }
}

export async function wordArchive(bytes: ArrayBuffer): Promise<ArrayBuffer> {
  if (bytes.byteLength > MAX_INPUT_BYTES) throw new RangeError();
  const checksums = zipChecksums(bytes);
  const source = await JSZip.loadAsync(bytes).catch(() => {
    throw new Error();
  });
  const parts = Object.values(source.files);
  if (parts.length !== checksums.size) throw new Error();
  const fileNames = new Set<string>();
  for (const part of parts) {
    if (part.dir) continue;
    const lowerName = part.name.toLowerCase();
    if (
      part.unsafeOriginalName !== part.name ||
      part.name.includes("\\") ||
      part.name.includes("\0") ||
      fileNames.has(lowerName)
    )
      throw new Error();
    fileNames.add(lowerName);
  }

  const normalized = new JSZip();
  let bytesRemaining = MAX_EXPANDED_XML_BYTES;
  let nodesRemaining = MAX_XML_NODES;
  async function copyXmlPart(
    name: string,
    normalizeRoot?: (root: Element) => string | undefined,
  ) {
    const part = source.file(name);
    const checksum = checksums.get(name);
    if (!part || checksum === undefined) throw new Error();
    const data = await readPart(
      part,
      Math.min(MAX_XML_PART_BYTES, bytesRemaining),
      checksum,
    );
    const xml = decodeXml(data);
    nodesRemaining -= countXmlNodes(xml, nodesRemaining);
    const root = readXmlRoot(xml);
    const utf8Xml =
      normalizeRoot?.(root) ??
      normalizeWordFields(root) ??
      xml.replace(
        /^(<\?xml\s[^?]*\bencoding\s*=\s*)["'][^"']+["']/,
        '$1"UTF-8"',
      );
    const utf8Bytes = new TextEncoder().encode(utf8Xml);
    bytesRemaining -= Math.max(data.byteLength, utf8Bytes.byteLength);
    if (utf8Bytes.byteLength > MAX_XML_PART_BYTES || bytesRemaining < 0)
      throw new RangeError();
    normalized.file(name, utf8Bytes, { createFolders: false });
    return root;
  }

  const contentType = partContentTypes(await copyXmlPart(CONTENT_TYPES_PART));
  const relationships = await copyXmlPart(
    PACKAGE_RELATIONSHIPS_PART,
    (root) => {
      const relationship = mainDocumentRelationship(root);
      if (
        relationship.getAttribute("Type") !==
        `${STRICT_OFFICE_RELATIONSHIPS}/officeDocument`
      )
        return;
      // Mammoth はパッケージの本文参照に Transitional の Type を使う。
      relationship.setAttribute(
        "Type",
        `${OFFICE_RELATIONSHIPS}/officeDocument`,
      );
      return serializeToWellFormedString(root);
    },
  );
  const mainRelationship = mainDocumentRelationship(relationships);
  const mainPath = mainRelationship.getAttribute("Target")?.replace(/^\//, "");
  if (!mainPath || contentType(mainPath) !== WORD_DOCUMENT_TYPE)
    throw new Error();
  const main = await copyXmlPart(mainPath);
  if (
    main.localName !== "document" ||
    (main.namespaceURI !== WORD_NAMESPACE &&
      main.namespaceURI !== STRICT_WORD_NAMESPACE) ||
    !Array.from(main.children).some(
      (child) =>
        child.namespaceURI === main.namespaceURI && child.localName === "body",
    )
  )
    throw new Error();
  for (const part of parts) {
    if (part.dir || normalized.file(part.name)) continue;
    const type = contentType(part.name);
    if (type && /^(?:application|text)\/(?:xml$|[^/]+\+xml$)/.test(type)) {
      await copyXmlPart(part.name);
    }
  }
  return normalized.generateAsync({ type: "arraybuffer" });
}
