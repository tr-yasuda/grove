import type { BigIntStats } from "node:fs";
import { lstat, opendir, stat } from "node:fs/promises";
import { join } from "node:path";
import { withWorktreeDirectory } from "../git/worktreeDirectory.ts";

// A whole-repository selection must release the worktree queue even when it
// includes dependency or build trees. A narrower Flyway location can be used.
const MAX_FLYWAY_SCAN_FOLDERS = 512;
const MAX_FLYWAY_SCAN_ENTRIES = 10_000;

type Scan =
  | { status: "duplicate" | "linked"; path: string }
  | { status: "tooBroad" | "folderChanged" };

function listingVersion(directory: BigIntStats) {
  return `${directory.dev}:${directory.ino}:${directory.mtimeNs}:${directory.ctimeNs}`;
}

export async function scanFlywayLocation(
  cwd: string,
  folder: string,
  directory: string,
  conflictsWith: (name: string) => boolean,
  createdPath?: string,
): Promise<Scan | undefined> {
  const folders = [folder];
  const observed = new Map<string, string>();
  let inspected = 0;
  async function scan(
    relative: string,
    pinnedPath: string,
  ): Promise<Scan | undefined> {
    observed.set(
      relative,
      listingVersion(await stat(pinnedPath, { bigint: true })),
    );
    const entries = await opendir(pinnedPath);
    for await (const entry of entries) {
      if (++inspected > MAX_FLYWAY_SCAN_ENTRIES) return { status: "tooBroad" };
      if (entry.name.startsWith(".")) continue;
      const path = join(relative, entry.name);
      if (path === createdPath) continue;
      if (entry.isDirectory()) {
        if (folders.length === MAX_FLYWAY_SCAN_FOLDERS)
          return { status: "tooBroad" };
        folders.push(path);
      } else if (
        (entry.isFile() || entry.isSymbolicLink()) &&
        conflictsWith(entry.name)
      ) {
        return { status: "duplicate", path };
      } else if (entry.isSymbolicLink()) {
        return { status: "linked", path };
      }
    }
  }
  const rootResult = await scan(folder, directory);
  if (rootResult) return rootResult;
  for (let index = 1; index < folders.length; index++) {
    const child = folders[index];
    const result = await withWorktreeDirectory(cwd, child, ({ path }) =>
      scan(child, path),
    );
    if (result) return result;
  }
  for (const [relative, version] of observed) {
    const current = await lstat(join(cwd, relative), { bigint: true });
    if (!current.isDirectory() || listingVersion(current) !== version)
      return { status: "folderChanged" };
  }
}
