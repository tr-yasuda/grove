import { createHash } from "node:crypto";
import { lstatSync, realpathSync } from "node:fs";
import { dirname, posix } from "node:path";
import { z } from "zod";
import { git } from "../git/cli.ts";
import { pathFields } from "../git/pathFields.ts";
import { validatePath } from "../git/validation.ts";

export const modulePathSchema = z.string().refine((path) => {
  if (/\p{Cc}/u.test(path)) return false;
  try {
    validatePath(path);
    return true;
  } catch {
    return false;
  }
});

export type ModuleDirectory = {
  path: string;
  definitions: ReadonlySet<string>;
};

export async function buildDirectories(
  cwd: string,
  buildFiles: string[],
): Promise<ModuleDirectory[]> {
  const names = pathFields(
    await git(cwd, [
      "--no-literal-pathspecs",
      "ls-files",
      "--cached",
      "--others",
      "--exclude-standard",
      "-z",
      "--",
      ...buildFiles.map((name) => `:(glob)**/${name}`),
    ]),
  );
  const directories = new Map<string, Set<string>>();
  for (const name of names) {
    if (typeof name !== "string") continue;
    const path = posix.dirname(name);
    if (!modulePathSchema.safeParse(path).success) continue;
    const definitions = directories.get(path) ?? new Set<string>();
    definitions.add(posix.basename(name));
    directories.set(path, definitions);
  }
  return [...directories]
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([path, definitions]) => ({ path, definitions }));
}

export function parentDirectories(cwd: string, root: string) {
  const parents: string[] = [];
  for (let directory = cwd; directory !== root;) {
    directory = dirname(directory);
    parents.push(directory);
  }
  return parents;
}

export function isUnavailableBuildPath(error: unknown) {
  const code = (error as NodeJS.ErrnoException).code;
  return (
    code === "ENOENT" ||
    code === "ENOTDIR" ||
    code === "ELOOP" ||
    code === "EACCES" ||
    code === "EPERM"
  );
}

export function statIfPresent(path: string) {
  try {
    return lstatSync(path, { bigint: true });
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "ENOENT" || code === "ENOTDIR") return;
    throw error;
  }
}

export function buildModuleVersion(
  cwd: string,
  inputs: string[] = [],
  installedLauncher?: string,
) {
  try {
    const directory = statIfPresent(cwd);
    if (!directory?.isDirectory() || realpathSync(cwd) !== cwd) return;
    const identity = createHash("sha256").update(
      [
        directory.dev,
        directory.ino,
        directory.birthtimeNs,
        directory.mode,
      ].join(":"),
    );
    const files = installedLauncher ? [...inputs, installedLauncher] : inputs;
    for (const file of files) {
      const stat = statIfPresent(file);
      if (!stat && file !== installedLauncher) {
        identity.update("|missing");
        continue;
      }
      if (
        !stat?.isFile() ||
        (file !== installedLauncher && stat.nlink !== 1n) ||
        realpathSync(file) !== file
      )
        return;
      identity.update(
        `|${stat.dev}:${stat.ino}:${stat.mode}:${stat.size}:${stat.mtimeNs}:${stat.ctimeNs}`,
      );
    }
    return identity.digest("hex");
  } catch (error) {
    if (!isUnavailableBuildPath(error)) throw error;
  }
}
