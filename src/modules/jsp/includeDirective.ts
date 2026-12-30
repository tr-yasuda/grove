import { standardIncludeAt } from "./standardSyntax.ts";
import { readJspConfiguration } from "./webConfiguration.ts";
import { hasXmlJspRoot, xmlIncludeAt } from "./xmlSyntax.ts";

export function jspIncludeAt(
  path: string,
  source: string,
  cursor: number,
  descriptor?: string,
) {
  const configuration = readJspConfiguration(descriptor, path);
  if (!configuration) return { kind: "unsupportedConfiguration" } as const;
  const xml = configuration["is-xml"];
  const isXml =
    xml === undefined
      ? path.endsWith(".jspx") || hasXmlJspRoot(source)
      : xml === "true";
  return isXml
    ? xmlIncludeAt(
        source,
        cursor,
        configuration["page-encoding"],
        configuration.taglibUris,
      )
    : standardIncludeAt(source, cursor, configuration);
}
