import { parseAllDocuments } from "yaml";
import { parse, TomlError } from "smol-toml";
import { XMLValidator } from "fast-xml-parser";
export type Issue = { line: number; column: number; message: string };
export function checkDocument(path: string, text: string): Issue[] {
  if (/\.ya?ml$/i.test(path))
    return parseAllDocuments(text, { prettyErrors: true }).flatMap((doc) =>
      [...doc.errors, ...doc.warnings].map((e) => ({
        line: e.linePos?.[0]?.line ?? 1,
        column: e.linePos?.[0]?.col ?? 1,
        message: e.message,
      })),
    );
  if (/\.toml$/i.test(path)) {
    try {
      parse(text);
    } catch (e) {
      if (!(e instanceof TomlError)) throw e;
      return [{ line: e.line, column: e.column, message: String(e) }];
    }
  }
  if (/\.(xml|xsd|xsl|svg|pom)$/i.test(path)) {
    const result = XMLValidator.validate(text);
    if (result !== true)
      return [
        {
          line: result.err.line,
          column: result.err.col,
          message: result.err.msg,
        },
      ];
  }
  return [];
}
