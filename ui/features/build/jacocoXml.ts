const MAX_XML_CODE_UNITS = 8 * 1024 * 1024;
const MAX_XML_MARKUP_RECORDS = 125_000;
const PARSER_ERROR_NAMESPACE =
  "http://www.mozilla.org/newlayout/xml/parsererror.xml";

export type JaCoCoXmlError = {
  error: "invalid" | "untrustedDeclaration" | "tooLarge";
};

export function parseJaCoCoXml(input: string): Document | JaCoCoXmlError {
  if (input.length > MAX_XML_CODE_UNITS) return { error: "tooLarge" };
  const text = input.replace(/^\uFEFF/, "");
  const markers = /<!--|<!\[CDATA\[|<\?|<!DOCTYPE|<!|<(?!\/)/g;
  const officialDoctype =
    /<!DOCTYPE[ \t\r\n]+report[ \t\r\n]+PUBLIC[ \t\r\n]+(["'])-\/\/JACOCO\/\/DTD Report 1\.[01]\/\/EN\1[ \t\r\n]+(["'])report\.dtd\2[ \t\r\n]*>/y;
  let doctype: { start: number; end: number } | undefined;
  let rootStarted = false;
  let markupRecords = 0;
  for (let match = markers.exec(text); match; match = markers.exec(text)) {
    // Small elements, comments and CDATA can create many DOM nodes within the byte limit.
    if (++markupRecords > MAX_XML_MARKUP_RECORDS) return { error: "tooLarge" };
    const marker = match[0];
    if (marker === "<!DOCTYPE") {
      // Strip the known declaration before DOM parsing, so no DTD or entities are loaded.
      officialDoctype.lastIndex = match.index;
      if (doctype || rootStarted || !officialDoctype.test(text)) {
        return { error: "untrustedDeclaration" };
      }
      doctype = { start: match.index, end: officialDoctype.lastIndex };
      markers.lastIndex = doctype.end;
    } else if (marker === "<!") {
      return { error: "untrustedDeclaration" };
    } else if (marker === "<") {
      rootStarted = true;
    } else {
      const endMarker =
        marker === "<!--" ? "-->" : marker === "<![CDATA[" ? "]]>" : "?>";
      if (
        endMarker === "?>" &&
        (match.index !== 0 || !/^<\?xml[ \t\r\n]/.test(text))
      ) {
        return { error: "untrustedDeclaration" };
      }
      const end = text.indexOf(endMarker, markers.lastIndex);
      if (end < 0) return { error: "invalid" };
      markers.lastIndex = end + endMarker.length;
    }
  }

  const xml = new DOMParser().parseFromString(
    doctype ? text.slice(0, doctype.start) + text.slice(doctype.end) : text,
    "application/xml",
  );
  return xml.getElementsByTagNameNS(PARSER_ERROR_NAMESPACE, "parsererror")
    .length
    ? { error: "invalid" }
    : xml;
}
