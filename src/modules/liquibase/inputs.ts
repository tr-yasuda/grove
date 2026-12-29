import type { Stats } from "node:fs";
import { lstat } from "node:fs/promises";
import { basename, dirname, join } from "node:path/posix";
import { gitReadLocal, gitReadLocalPreview, nulFields } from "../git/cli.ts";
import { readExactBytes, sameVersion } from "../git/files.ts";
import { revision, text, validatePath } from "../git/validation.ts";
import { withWorktreeDirectory } from "../git/worktreeDirectory.ts";
import type { LiquibaseIssueCode } from "./contract.ts";

// Bound the inputs handed to an in-process parser, distinct from graph limits.
export const MAX_LIQUIBASE_FILE_BYTES = 256 * 1024;

export class LiquibaseInputError extends Error {
  readonly kind: LiquibaseIssueCode | "inputChanged";

  constructor(kind: LiquibaseIssueCode | "inputChanged") {
    super(kind);
    this.kind = kind;
  }
}

type ReadInput = (path: string) => Promise<string | undefined>;

export function committedLiquibaseInput(
  cwd: string,
  base: string,
  signal: AbortSignal,
): ReadInput {
  const directories = new Map<string, boolean>([[".", true]]);
  async function entry(path: string) {
    signal.throwIfAborted();
    validatePath(path);
    const matches = nulFields(
      await gitReadLocal(cwd, ["ls-tree", "-lz", base, "--", path], { signal }),
    );
    if (!matches.length) return undefined;
    const [, mode, oid, size] =
      /^(\d{6}) (?:tree|blob|commit) ([0-9a-f]+) +([0-9]+|-)\t/.exec(
        matches[0],
      ) ?? [];
    if (matches.length !== 1 || !mode)
      throw new LiquibaseInputError("unreadable");
    return { mode, oid, size: Number(size) };
  }
  async function hasDirectory(path: string): Promise<boolean> {
    const cached = directories.get(path);
    if (cached !== undefined) return cached;
    if (!(await hasDirectory(dirname(path)))) return false;
    const found = await entry(path);
    if (found && found.mode !== "040000")
      throw new LiquibaseInputError("unsafePath");
    directories.set(path, Boolean(found));
    return Boolean(found);
  }
  return async (path) => {
    if (!(await hasDirectory(dirname(path)))) return undefined;
    const found = await entry(path);
    if (!found) return undefined;
    if (found.mode !== "100644" && found.mode !== "100755")
      throw new LiquibaseInputError("unsafePath");
    if (found.size > MAX_LIQUIBASE_FILE_BYTES)
      throw new LiquibaseInputError("limit");
    const { stdout, truncated } = await gitReadLocalPreview(
      cwd,
      ["cat-file", "blob", revision(found.oid)],
      MAX_LIQUIBASE_FILE_BYTES,
      signal,
    );
    if (truncated || stdout.length !== found.size)
      throw new LiquibaseInputError("unreadable");
    return text(stdout);
  };
}

async function entryStat(path: string) {
  try {
    return await lstat(path);
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT")
      return undefined;
    throw error;
  }
}

export function worktreeLiquibaseInput(cwd: string, signal: AbortSignal) {
  type ObservedFile = { info: Stats; directory: string };
  const observed = new Map<string, ObservedFile | undefined>();
  const changed = () => new LiquibaseInputError("inputChanged");

  const captureFolders = new Map<string, boolean>();
  async function hasDirectory(
    path: string,
    checkedFolders: Map<string, boolean>,
  ): Promise<boolean> {
    if (path === ".") return true;
    const cached = checkedFolders.get(path);
    if (cached !== undefined) return cached;
    signal.throwIfAborted();
    const folder = dirname(path);
    const exists =
      (await hasDirectory(folder, checkedFolders)) &&
      (await withWorktreeDirectory(cwd, folder, async ({ path: parent }) => {
        const info = await entryStat(join(parent, basename(path)));
        if (!info) return false;
        if (!info.isDirectory()) throw new LiquibaseInputError("unsafePath");
        return withWorktreeDirectory(cwd, path, async ({ path: directory }) => {
          if (await entryStat(join(directory, ".git")))
            throw new LiquibaseInputError("unsafePath");
          return true;
        });
      }));
    checkedFolders.set(path, exists);
    return exists;
  }

  const read: ReadInput = async (path) => {
    signal.throwIfAborted();
    const folder = dirname(path);
    if (!(await hasDirectory(folder, captureFolders))) {
      observed.set(path, undefined);
      return undefined;
    }
    return withWorktreeDirectory(cwd, folder, async (directory) => {
      const name = basename(path);
      const filename = join(directory.path, name);
      const info = await entryStat(filename);
      if (!info) {
        observed.set(path, undefined);
        return undefined;
      }
      if (!info.isFile() || info.nlink !== 1)
        throw new LiquibaseInputError("unsafePath");
      if (info.size > MAX_LIQUIBASE_FILE_BYTES)
        throw new LiquibaseInputError("limit");
      const file = await directory.openRegularFile(name).catch(() => {
        throw changed();
      });
      try {
        if (!sameVersion(await file.stat(), info)) throw changed();
        const bytes = await readExactBytes(file, info.size, changed);
        if (!sameVersion(await file.stat(), info)) throw changed();
        observed.set(path, { info, directory: directory.identity });
        return text(bytes);
      } finally {
        await file.close();
      }
    });
  };

  async function verify() {
    // Recheck cached parents and nested repositories using the current checkout.
    const verifiedFolders = new Map<string, boolean>();
    for (const [path, previous] of observed) {
      signal.throwIfAborted();
      const folder = dirname(path);
      try {
        if (!(await hasDirectory(folder, verifiedFolders))) {
          if (previous) throw changed();
          continue;
        }
        await withWorktreeDirectory(cwd, folder, async (directory) => {
          const info = await entryStat(join(directory.path, basename(path)));
          if (previous === undefined && info === undefined) return;
          if (
            !previous ||
            !info ||
            directory.identity !== previous.directory ||
            !sameVersion(info, previous.info)
          )
            throw changed();
        });
      } catch {
        throw changed();
      }
    }
  }

  return { read, verify };
}
