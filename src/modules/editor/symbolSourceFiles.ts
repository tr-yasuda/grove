import type { Stats } from "node:fs";
import { git, nulFields } from "../git/cli.ts";
import { inspectSymbolPathEntry } from "./symbolPathEntry.ts";
import { checked, readCheckedBytes } from "../git/files.ts";
import { text } from "../git/validation.ts";
import { fileTextVersion } from "./location.ts";

export const SYMBOL_SOURCE_LIMIT = 256;

export type SymbolSourceVersion = { path: string; version: string };

function sourceVersion(stat: Stats) {
  return fileTextVersion(
    JSON.stringify([
      stat.dev,
      stat.ino,
      stat.mode,
      stat.size,
      stat.mtimeMs,
      stat.ctimeMs,
    ]),
  );
}

export async function readSymbolSource(cwd: string, path: string) {
  try {
    const file = await checked(cwd, path);
    const bytes = await readCheckedBytes(file);
    const version = sourceVersion(file.stat);
    try {
      return {
        status: "file" as const,
        content: text(bytes),
        version,
      };
    } catch {
      return { status: "unreadable" as const, version };
    }
  } catch {
    return { status: "unreadable" as const };
  }
}

export async function verifySymbolSourceVersions(
  cwd: string,
  sources: readonly SymbolSourceVersion[],
) {
  if (sources.length > SYMBOL_SOURCE_LIMIT)
    return { current: false, removed: [] };
  const matches = await Promise.all(
    sources.map(async ({ path, version }) => {
      try {
        return {
          matches: sourceVersion((await checked(cwd, path)).stat) === version,
        };
      } catch {
        const entry = await inspectSymbolPathEntry(cwd, path).catch(
          () => undefined,
        );
        return {
          matches: false,
          missing: entry?.status === "missing" ? path : undefined,
        };
      }
    }),
  );
  return {
    current: matches.every(({ matches }) => matches),
    removed: matches.flatMap(({ missing }) =>
      missing === undefined ? [] : [missing],
    ),
  };
}

export async function findNewSymbolSources(
  cwd: string,
  candidates: readonly string[],
) {
  if (candidates.length > SYMBOL_SOURCE_LIMIT)
    throw new Error("検索候補が上限を超えました。");
  const present = await Promise.all(
    candidates.map(async (path) =>
      (await inspectSymbolPathEntry(cwd, path)).status === "present"
        ? path
        : undefined,
    ),
  );
  const paths = present.filter((path): path is string => path !== undefined);
  if (!paths.length) return [];
  const visible = new Set(
    nulFields(
      await git(cwd, [
        "--literal-pathspecs",
        "ls-files",
        "--cached",
        "--others",
        "--exclude-standard",
        "--deduplicate",
        "-z",
        "--",
        ...paths,
      ]),
    ),
  );
  return paths.filter((path) => visible.has(path));
}
