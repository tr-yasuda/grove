import {
  closeSync,
  constants,
  fstatSync,
  lstatSync,
  openSync,
  readSync,
  readlinkSync,
  realpathSync,
  type BigIntStats,
} from "node:fs";
import { basename, join, relative, resolve, sep } from "node:path";
import { validatePath, text } from "../git/validation.ts";
import type { DependencyTypeError } from "./dependencyTypeContract.ts";

const MAX_LOOKUPS = 1_024;
const MAX_LINKS_PER_LOOKUP = 40;
const MAX_FILE_BYTES = 1024 * 1024;
const MAX_TOTAL_READ_BYTES = 4 * 1024 * 1024;

export class DependencyTypeFailure extends Error {
  readonly status: DependencyTypeError;

  constructor(status: DependencyTypeError) {
    super(status);
    this.status = status;
  }
}

function fail(status: DependencyTypeError): never {
  throw new DependencyTypeFailure(status);
}

function sameFile(left: BigIntStats, right: BigIntStats) {
  return (
    left.dev === right.dev &&
    left.ino === right.ino &&
    left.mode === right.mode &&
    left.nlink === right.nlink &&
    left.size === right.size &&
    left.mtimeNs === right.mtimeNs &&
    left.ctimeNs === right.ctimeNs
  );
}

function lstat(path: string) {
  try {
    return lstatSync(path, { bigint: true });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
}

export function dependencyTypeFiles(root: string) {
  const canPinDirectory = process.platform === "linux";
  const observations = new Map<
    string,
    { path: string; stat: BigIntStats } | undefined
  >();
  const texts = new Map<string, string>();
  const originalRoot = lstatSync(root, { bigint: true });
  let totalBytes = 0;

  function toRelative(path: string) {
    const name = relative(root, path);
    if (!name) return "";
    const normalized = name.split(sep).join("/");
    try {
      validatePath(normalized);
    } catch {
      return fail("scope");
    }
    return normalized;
  }

  function lookup<T>(
    path: string,
    use?: (entry: string, path: string, stat: BigIntStats) => T,
  ) {
    if (realpathSync(root) !== root) fail("scope");
    let links = 0;
    function walk(
      name: string,
      readEntry?: (entry: string, path: string, stat: BigIntStats) => T,
    ): { path: string; stat: BigIntStats; value?: T } | undefined {
      let physical = root;
      let directory: number | undefined;
      try {
        if (canPinDirectory) {
          directory = openSync(
            root,
            constants.O_DIRECTORY | constants.O_NOFOLLOW,
          );
          if (realpathSync(`/proc/self/fd/${directory}`) !== root)
            fail("changed");
        }
        const rootStat =
          directory === undefined
            ? lstatSync(root, { bigint: true })
            : fstatSync(directory, { bigint: true });
        if (
          rootStat.dev !== originalRoot.dev ||
          rootStat.ino !== originalRoot.ino
        )
          fail("changed");
        const parts = name ? name.split("/") : [];
        for (const [index, part] of parts.entries()) {
          const entry = join(
            directory === undefined ? physical : `/proc/self/fd/${directory}`,
            part,
          );
          const stat = lstat(entry);
          if (!stat) return undefined;
          if (stat.isSymbolicLink()) {
            if (++links > MAX_LINKS_PER_LOOKUP) fail("unreadable");
            const target = readlinkSync(entry);
            // Normalizing `a/..` before resolving a could bypass a symlink.
            const targetParts = target.split(sep);
            const firstName = targetParts.findIndex(
              (part) => part && part !== "." && part !== "..",
            );
            if (
              firstName >= 0 &&
              targetParts.slice(firstName + 1).includes("..")
            )
              fail("scope");
            const destination = walk(toRelative(resolve(physical, target)));
            if (!destination) return fail("unreadable");
            return walk(
              toRelative(join(destination.path, ...parts.slice(index + 1))),
              readEntry,
            );
          }
          physical = join(physical, part);
          if (directory === undefined && realpathSync(physical) !== physical)
            fail("changed");
          if (index === parts.length - 1)
            return {
              path: physical,
              stat,
              value: readEntry?.(entry, physical, stat),
            };
          if (!stat.isDirectory()) return undefined;
          if (directory !== undefined) {
            const next = openSync(
              entry,
              constants.O_DIRECTORY | constants.O_NOFOLLOW,
            );
            closeSync(directory);
            directory = next;
            const pinnedPath = realpathSync(`/proc/self/fd/${directory}`);
            if (pinnedPath !== physical) fail("changed");
          }
        }
        return { path: root, stat: rootStat };
      } finally {
        if (directory !== undefined) closeSync(directory);
      }
    }
    return walk(toRelative(path), use);
  }

  function observe(path: string) {
    if (observations.has(path)) return observations.get(path);
    if (observations.size >= MAX_LOOKUPS) fail("limit");
    const entry = lookup(path);
    observations.set(path, entry);
    return entry;
  }

  function assertSame(
    before: ReturnType<typeof observe>,
    after: ReturnType<typeof observe>,
  ) {
    if (before === undefined && after === undefined) return;
    if (
      !before ||
      !after ||
      before.path !== after.path ||
      !sameFile(before.stat, after.stat)
    )
      fail("changed");
  }

  function readFile(path: string) {
    const previous = texts.get(path);
    if (previous !== undefined) return previous;
    const observed = observe(path);
    if (!observed || observed.stat.isDirectory()) return undefined;
    const read = lookup(path, (file, physical, checked) => {
      if (!checked.isFile()) fail("unreadable");
      if (checked.nlink !== 1n) fail("hardlink");
      assertSame(observed, { path: physical, stat: checked });
      const size = Number(checked.size);
      if (size > MAX_FILE_BYTES || (totalBytes += size) > MAX_TOTAL_READ_BYTES)
        fail("limit");
      const fd = openSync(
        file,
        constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
      );
      try {
        const pinnedPath = canPinDirectory ? `/proc/self/fd/${fd}` : file;
        if (
          realpathSync(pinnedPath) !== physical ||
          !sameFile(fstatSync(fd, { bigint: true }), checked)
        )
          fail("changed");
        const bytes = Buffer.alloc(size);
        for (let offset = 0; offset < size;) {
          const count = readSync(fd, bytes, offset, size - offset, offset);
          if (!count) fail("changed");
          offset += count;
        }
        if (!sameFile(fstatSync(fd, { bigint: true }), checked))
          fail("changed");
        return text(bytes);
      } finally {
        closeSync(fd);
      }
    });
    assertSame(observed, read);
    const content = read?.value;
    if (content !== undefined) texts.set(path, content);
    return content;
  }

  function canonicalPath(path: string) {
    return observe(path)?.path ?? path;
  }

  return {
    toRelative,
    getCurrentDirectory: () => root,
    // The bundled resolver otherwise searches above the worktree for packages.
    getGlobalTypingsCacheLocation: () => root.split(sep).join("/"),
    useCaseSensitiveFileNames: true,
    fileExists(path: string) {
      const entry = observe(path);
      if (!entry || entry.stat.isDirectory()) return false;
      if (!entry.stat.isFile()) fail("unreadable");
      if (entry.stat.nlink !== 1n) fail("hardlink");
      return true;
    },
    directoryExists: (path: string) =>
      observe(path)?.stat.isDirectory() ?? false,
    canonicalPath,
    realpath(path: string) {
      const entry = observe(path);
      if (!entry) return path;
      if (
        !entry.stat.isDirectory() ||
        toRelative(entry.path).split("/").includes("node_modules")
      )
        return entry.path;
      // The bundled compiler derives peer lookups from the last node_modules
      // in a package directory. Use the installed name for workspace links,
      // and the worktree's node_modules for directories from explicit typeRoots.
      return toRelative(path).split("/").includes("node_modules")
        ? path
        : join(root, "node_modules", basename(path));
    },
    readFile,
    verify() {
      for (const [path, observation] of observations)
        assertSame(observation, lookup(path));
    },
  };
}
