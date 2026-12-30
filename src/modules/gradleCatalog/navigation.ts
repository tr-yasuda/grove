import { posix } from "node:path";
import {
  editorLines,
  fileTextVersion,
  type WorktreeLocation,
} from "../editor/location.ts";
import { checkoutEntryStat, read } from "../git/files.ts";
import {
  gradleCatalogAt,
  hasGradleCatalogRename,
  type CatalogSection,
} from "./script.ts";
import {
  gradleCatalogDeclaration,
  type CatalogDeclarationFailure,
  type CatalogPosition,
} from "./toml.ts";

const MAX_CATALOG_SOURCE_BYTES = 256 * 1024;
const scriptName = /^build\.gradle(?:\.kts)?$/;
const settingsNames = ["settings.gradle", "settings.gradle.kts"];
const defaultCatalog = "gradle/libs.versions.toml";

type Declaration = { key: string; location: WorktreeLocation };
export type GradleCatalogResult =
  | {
      kind: "found";
      section: CatalogSection;
      declaration: Declaration;
      version?:
        | ({ kind: "found" } & Declaration)
        | { kind: "missing" | "ambiguous" | "unsupported"; key: string };
    }
  | {
      kind:
        | "noReference"
        | "stale"
        | "unknownBuild"
        | "customCatalog"
        | "missingCatalog"
        | "unreadable"
        | CatalogDeclarationFailure;
      path?: string;
    };

async function buildSettings(cwd: string, source: string) {
  for (
    let directory = posix.dirname(source);
    ;
    directory = posix.dirname(directory)
  ) {
    const candidate = (name: string) => posix.join(directory, name);
    for (const settings of settingsNames) {
      const path = candidate(settings);
      const entry = await checkoutEntryStat(cwd, path);
      if (entry) return entry.isFile() ? path : undefined;
    }
    if (directory === "." || posix.basename(directory) === "buildSrc") return;
  }
}

export async function findGradleCatalog(
  cwd: string,
  session: string,
  sourcePath: string,
  version: string,
  line: number,
  column: number,
): Promise<GradleCatalogResult> {
  if (!scriptName.test(posix.basename(sourcePath)))
    return { kind: "noReference" };
  let path: string | undefined;
  try {
    const source = await read(cwd, sourcePath, MAX_CATALOG_SOURCE_BYTES);
    if (fileTextVersion(source) !== version) return { kind: "stale" };
    const { value: row } = await editorLines(source, line).next();
    const offset = row && row.start + column - 1;
    const kotlin = sourcePath.endsWith(".kts");
    const alias =
      row &&
      offset !== undefined &&
      offset < row.end &&
      gradleCatalogAt(source, offset, kotlin);
    if (!alias) return { kind: "noReference" };

    const settingsPath = await buildSettings(cwd, sourcePath);
    if (!settingsPath) return { kind: "unknownBuild" };
    const destination = posix.join(posix.dirname(settingsPath), defaultCatalog);
    path = destination;
    const settings = await read(cwd, settingsPath, MAX_CATALOG_SOURCE_BYTES);
    if (hasGradleCatalogRename(settings, settingsPath.endsWith(".kts")))
      return { kind: "customCatalog", path };
    const content = await read(
      cwd,
      destination,
      MAX_CATALOG_SOURCE_BYTES,
    ).catch((error: unknown) => {
      if (error instanceof Error && "code" in error && error.code === "ENOENT")
        return undefined;
      throw error;
    });
    if (content === undefined) return { kind: "missingCatalog", path };
    const declaration = gradleCatalogDeclaration(content, alias, kotlin);
    if (declaration.kind !== "found") return { kind: declaration.kind, path };
    const catalogVersion = fileTextVersion(content);
    const target = ({
      key,
      line: targetLine,
      column: targetColumn,
    }: CatalogPosition): Declaration => ({
      key,
      location: {
        session,
        path: destination,
        line: targetLine,
        column: targetColumn,
        version: catalogVersion,
        gradleCatalogReference: { line, column },
        sourceFile: { path: sourcePath, version },
      },
    });
    return {
      kind: "found",
      section: alias.section,
      declaration: target(declaration.declaration),
      version:
        declaration.version?.kind === "found"
          ? { kind: "found", ...target(declaration.version) }
          : declaration.version,
    };
  } catch {
    return { kind: "unreadable", path };
  }
}

export async function matchesGradleCatalogLocation(
  cwd: string,
  location: WorktreeLocation,
) {
  const { sourceFile, gradleCatalogReference, session } = location;
  if (!sourceFile || !gradleCatalogReference || !location.version) return false;
  const found = await findGradleCatalog(
    cwd,
    session,
    sourceFile.path,
    sourceFile.version,
    gradleCatalogReference.line,
    gradleCatalogReference.column,
  );
  if (found.kind !== "found") return false;
  const declarations = [found.declaration];
  if (found.version?.kind === "found") declarations.push(found.version);
  return declarations.some(
    ({ location: current }) =>
      current.path === location.path &&
      current.version === location.version &&
      current.line === location.line &&
      current.column === location.column,
  );
}
