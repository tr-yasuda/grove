import { readdir, realpath } from "node:fs/promises";
import { resolve, posix } from "node:path";
import { gitReadLocal } from "../git/cli.ts";
import { checked, readCheckedBytes, sameVersion } from "../git/files.ts";
import { pathFields } from "../git/pathFields.ts";
import { revision } from "../git/validation.ts";

export class BundleSizeError extends Error {}
export class BundleChangedError extends Error {}
export const propertiesSuffix = ".properties";

export async function worktreeBundleNames(
  cwd: string,
  folder: string,
  allowMissingFolder = false,
) {
  const directory = resolve(cwd, folder);
  try {
    if ((await realpath(directory)) !== directory)
      throw Error("Directory moved");
    return await readdir(directory);
  } catch (error) {
    if (
      allowMissingFolder &&
      (error as NodeJS.ErrnoException).code === "ENOENT"
    )
      return [];
    throw error;
  }
}

export async function worktreeProperties(
  cwd: string,
  folder: string,
  allowMissingFolder = false,
) {
  const list = async () =>
    new Set(
      (await worktreeBundleNames(cwd, folder, allowMissingFolder)).filter(
        (name) => name.endsWith(propertiesSuffix),
      ),
    );
  const names = await list();
  const versions = new Map<
    string,
    Awaited<ReturnType<typeof checked>>["stat"]
  >();
  return {
    names,
    revision: undefined,
    async read(name: string, remainingBytes: number) {
      const entry = await checked(cwd, posix.join(folder, name));
      if (entry.stat.size > remainingBytes) throw new BundleSizeError();
      const bytes = await readCheckedBytes(entry);
      versions.set(name, entry.stat);
      return bytes;
    },
    async verify(selected: ReadonlySet<string>) {
      const present = await list();
      for (const name of selected) {
        if (names.has(name) !== present.has(name))
          throw new BundleChangedError();
      }
      for (const [name, earlier] of versions) {
        const { stat } = await checked(cwd, posix.join(folder, name));
        if (!sameVersion(stat, earlier)) throw new BundleChangedError();
      }
    },
  };
}

function treeEntries(data: Buffer) {
  const entries = new Map<
    string,
    { mode: string; object: string; size: string }
  >();
  for (const field of pathFields(data)) {
    if (typeof field !== "string") continue;
    const end = field.indexOf("\t");
    const [mode, , object, size] = field.slice(0, end).trim().split(/ +/);
    entries.set(field.slice(end + 1), { mode, object: revision(object), size });
  }
  return entries;
}

export async function snapshotProperties(
  cwd: string,
  tree: string,
  folder: string,
) {
  let directory = revision(tree);
  if (folder !== ".") {
    const entries = treeEntries(
      await gitReadLocal(cwd, ["ls-tree", "-l", "-z", directory, "--", folder]),
    );
    const entry = entries.get(folder);
    directory = entry?.mode === "040000" ? entry.object : "";
  }
  const entries: ReturnType<typeof treeEntries> = directory
    ? treeEntries(await gitReadLocal(cwd, ["ls-tree", "-l", "-z", directory]))
    : new Map();
  return {
    names: new Set<string>(
      [...entries.keys()].filter((name) => name.endsWith(propertiesSuffix)),
    ),
    revision: tree,
    async read(name: string, remainingBytes: number) {
      const entry = entries.get(name);
      if (
        !entry ||
        !/^100[0-7]{3}$/.test(entry.mode) ||
        !/^\d+$/.test(entry.size)
      )
        throw Error("Not a regular properties file");
      if (Number(entry.size) > remainingBytes) throw new BundleSizeError();
      return gitReadLocal(cwd, ["cat-file", "blob", entry.object]);
    },
  };
}
