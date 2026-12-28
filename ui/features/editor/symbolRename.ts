import { typescript as ts } from "monaco-editor/languages/features/typescript/lib/typescriptServices.js";
import {
  keepsRenameBindings,
  type RenameEdit,
} from "./symbolRenameBindings.ts";
import type { SymbolProjectRequest } from "./symbolProjectProtocol.ts";

// Structural members can be used through compatible anonymous objects and JSX spreads.
const supportedKinds = new Set([
  "alias",
  "class",
  "const",
  "enum",
  "function",
  "interface",
  "let",
  "local class",
  "local function",
  "local var",
  "module",
  "parameter",
  "type",
  "type parameter",
  "var",
]);

const MAX_RENAME_LOCATIONS = 4096;

type LanguageService = ReturnType<typeof ts.createLanguageService>;
type RenameRequest = Extract<SymbolProjectRequest, { lookup: "rename" }>;

export function symbolRename(
  service: LanguageService,
  createEditedService: (edited: ReadonlyMap<string, string>) => LanguageService,
  root: string,
  sourceName: string,
  sources: ReadonlyMap<string, string | null>,
  request: RenameRequest,
) {
  const info = service.getRenameInfo(sourceName, request.offset, {
    allowRenameOfImportPath: false,
  });
  if (!info.canRename) return { status: "renameUnavailable" as const };
  if (!supportedKinds.has(info.kind))
    return { status: "renameProperty" as const };
  const name = request.name;
  if (
    name === info.displayName ||
    !/^(?:[$_\p{ID_Start}])(?:[$\u200c\u200d\p{ID_Continue}])*$/u.test(name)
  )
    return { status: "renameInvalidName" as const };

  const locations = service.findRenameLocations(
    sourceName,
    request.offset,
    false,
    false,
    { providePrefixAndSuffixTextForRename: true },
  );
  if (!locations?.length) return { status: "renameUnavailable" as const };
  if (locations.length > MAX_RENAME_LOCATIONS)
    return { status: "renameTooManyLocations" as const };
  const byFile = new Map<string, RenameEdit[]>();
  for (const { fileName, textSpan, prefixText, suffixText } of locations) {
    const text = sources.get(fileName);
    if (typeof text !== "string" || !fileName.startsWith(`${root}/`))
      return { status: "renameUnavailable" as const };
    const edits = byFile.get(fileName) ?? [];
    edits.push({
      start: textSpan.start,
      before: text.slice(textSpan.start, textSpan.start + textSpan.length),
      after: (prefixText ?? "") + name + (suffixText ?? ""),
      nameOffset: prefixText?.length ?? 0,
    });
    byFile.set(fileName, edits);
  }
  if (
    !keepsRenameBindings(
      service,
      createEditedService,
      sources,
      byFile,
      info.displayName,
      name,
    )
  )
    return { status: "renameConflict" as const };
  return {
    status: "rename" as const,
    files: [...byFile].map(([fileName, edits]) => ({
      path: fileName.slice(root.length + 1),
      edits: edits.map(({ start, before, after }) => ({
        start,
        before,
        after,
      })),
    })),
  };
}
