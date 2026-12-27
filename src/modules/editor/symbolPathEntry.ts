import { lstat } from "node:fs/promises";
import { join } from "node:path";
import { validatePath } from "../git/validation.ts";

async function existing(path: string) {
  return lstat(path).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== "ENOENT") throw error;
    return undefined;
  });
}

export async function inspectSymbolPathEntry(cwd: string, path: string) {
  validatePath(path);
  const components = path.split("/");
  let directory = cwd;
  for (const part of components.slice(0, -1)) {
    directory = join(directory, part);
    const parent = await existing(directory);
    if (parent?.isSymbolicLink()) return { status: "blocked" as const };
    if (!parent?.isDirectory()) return { status: "missing" as const };
  }
  const stat = await existing(join(cwd, path));
  return !stat || stat.isDirectory()
    ? { status: "missing" as const }
    : { status: "present" as const };
}
