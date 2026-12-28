import { read } from "../git/files.ts";
import {
  editorLines,
  fileTextVersion,
  type WorktreeLocation,
} from "../editor/location.ts";
import {
  fragmentDeclaration,
  fragmentReferenceAt,
} from "./fragmentDocument.ts";

export const MAX_TEMPLATE_BYTES = 512 * 1024;
const templateRoot = /(?:^|\/)src\/main\/resources\/templates\//;

export type ThymeleafFragmentResult =
  | { kind: "found"; name: string; location: WorktreeLocation }
  | {
      kind:
        | "stale"
        | "noReference"
        | "missing"
        | "unreadable"
        | "timeout"
        | "ambiguous"
        | "unsupportedMarkup";
    };

export async function findThymeleafFragment(
  cwd: string,
  session: string,
  path: string,
  version: string,
  line: number,
  column: number,
): Promise<ThymeleafFragmentResult> {
  const match = templateRoot.exec(path);
  if (!match || !path.endsWith(".html")) return { kind: "noReference" };
  const rootEnd = match.index + match[0].length;
  if (templateRoot.test(path.slice(rootEnd))) return { kind: "noReference" };
  try {
    const source = await read(cwd, path, MAX_TEMPLATE_BYTES);
    if (fileTextVersion(source) !== version) return { kind: "stale" };
    const { value: row } = await editorLines(source, line).next();
    if (!row || column > row.end - row.start + 1)
      return { kind: "noReference" };
    const reference = fragmentReferenceAt(source, row.start + column - 1);
    if (!reference) return { kind: "noReference" };
    if (reference.kind === "unsupportedMarkup") return reference;
    const destination = `${path.slice(0, rootEnd)}${reference.file}`;
    const text = await read(cwd, destination, MAX_TEMPLATE_BYTES);
    const declaration = fragmentDeclaration(text, reference.name);
    if (declaration.kind !== "found") return declaration;
    return {
      kind: "found",
      name: reference.name,
      location: {
        session,
        path: destination,
        line: declaration.line,
        column: declaration.column,
        version: fileTextVersion(text),
        sourceFile: { path, version },
      },
    };
  } catch {
    return { kind: "unreadable" };
  }
}
