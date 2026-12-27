import { checked, readCheckedBytes } from "../git/files.ts";
import { text } from "../git/validation.ts";
import { inspectSymbolPathEntry } from "./symbolPathEntry.ts";
import { fileTextVersion } from "./location.ts";

export const SYMBOL_CONFIG_PROBE_LIMIT = 64;
const SYMBOL_CONFIG_BYTE_LIMIT = 64 * 1024;

export type SymbolConfigVersion = { path: string; version: string | null };

export async function readSymbolConfigFile(cwd: string, path: string) {
  try {
    const entry = await inspectSymbolPathEntry(cwd, path);
    if (entry.status === "blocked") return { status: "unreadable" as const };
    if (entry.status === "missing") return { status: "missing" as const };
    const file = await checked(cwd, path);
    if (file.stat.size > SYMBOL_CONFIG_BYTE_LIMIT)
      return { status: "unreadable" as const };
    const content = text(await readCheckedBytes(file));
    return {
      status: "file" as const,
      content,
      version: fileTextVersion(content),
    };
  } catch {
    return { status: "unreadable" as const };
  }
}

export async function matchSymbolConfigVersions(
  cwd: string,
  versions: readonly SymbolConfigVersion[],
) {
  if (versions.length > SYMBOL_CONFIG_PROBE_LIMIT) return false;
  for (const { path, version } of versions) {
    const file = await readSymbolConfigFile(cwd, path);
    if (
      version === null
        ? file.status !== "missing"
        : file.status !== "file" || file.version !== version
    )
      return false;
  }
  return true;
}
