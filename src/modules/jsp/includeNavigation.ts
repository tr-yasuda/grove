import { fileTextVersion, isTextEditorPath } from "../editor/location.ts";
import { read } from "../git/files.ts";
import { findJspReference } from "./referenceNavigation.ts";
import { resolveJspIncludePath } from "./webappPath.ts";

export type JspIncludeResult =
  | {
      kind: "found";
      path: string;
      version: string;
      configVersion: string | null;
    }
  | Exclude<Awaited<ReturnType<typeof findJspReference>>, { kind: "found" }>
  | { kind: "unsupportedPath" | "missing" };

export async function findJspInclude(
  cwd: string,
  path: string,
  version: string,
  line: number,
  column: number,
  signal: AbortSignal,
): Promise<JspIncludeResult> {
  const reference = await findJspReference(
    cwd,
    { path, version, line, column },
    "include",
    signal,
  );
  if (reference.kind !== "found") return reference;
  const destination = resolveJspIncludePath(path, reference.value);
  if (!destination || !isTextEditorPath(destination) || destination === path)
    return { kind: "unsupportedPath" };
  try {
    const content = await read(cwd, destination);
    signal.throwIfAborted();
    return {
      kind: "found",
      path: destination,
      version: fileTextVersion(content),
      configVersion: reference.configVersion,
    };
  } catch (error) {
    signal.throwIfAborted();
    if (error instanceof Error && "code" in error && error.code === "ENOENT")
      return { kind: "missing" };
    return { kind: "unreadable" };
  }
}
