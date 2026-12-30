import { standardReferenceAt } from "./standardSyntax.ts";
import { readJspConfiguration } from "./webConfiguration.ts";
import { hasXmlJspRoot, xmlReferenceAt } from "./xmlSyntax.ts";
import type { JspReference } from "./referenceAttributes.ts";

export function jspReferenceAt(
  path: string,
  source: string,
  cursor: number,
  descriptor?: string,
  kind: JspReference = "include",
) {
  const configuration = readJspConfiguration(descriptor, path);
  if (!configuration) return { kind: "unsupportedConfiguration" } as const;
  const xml = configuration["is-xml"];
  const isXml =
    xml === undefined
      ? path.endsWith(".jspx") || hasXmlJspRoot(source)
      : xml === "true";
  if (!isXml) return standardReferenceAt(source, cursor, configuration, kind);
  return xmlReferenceAt(
    source,
    cursor,
    kind,
    configuration["page-encoding"],
    configuration.taglibUris,
  );
}
