import type { BigIntStats, Stats } from "node:fs";
import { lstat, opendir, stat } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { readExactBytes, sameVersion } from "../git/files.ts";
import { utf8, validatePath } from "../git/validation.ts";
import { withWorktreeDirectory } from "../git/worktreeDirectory.ts";
import type { FlywaySource } from "./reviewContract.ts";
import {
  addFlywaySource,
  captureBudget,
  FlywayReviewInputError,
  isFlywaySource,
  MAX_REVIEW_ENTRIES,
} from "./reviewInput.ts";

function directoryVersion(directory: BigIntStats) {
  return `${directory.dev}:${directory.ino}:${directory.mtimeNs}:${directory.ctimeNs}`;
}

function missing(error: unknown) {
  return error instanceof Error && "code" in error && error.code === "ENOENT";
}

async function requireNoNestedCheckout(cwd: string, relative: string) {
  await withWorktreeDirectory(cwd, relative, async ({ path }) => {
    const dotGit = await lstat(join(path, ".git")).catch((error: unknown) => {
      if (!missing(error)) throw error;
    });
    if (dotGit) throw new FlywayReviewInputError("unsupported", relative);
  });
}

export async function captureFlywayWorktree(
  cwd: string,
  roots: string[],
  signal: AbortSignal,
) {
  const sources = new Map<string, FlywaySource>();
  const rootAncestors = new Set<string>();
  const directories = new Map<string, string>();
  const files = new Map<string, Stats>();
  const addToBudget = captureBudget();
  let walked = 0;

  async function scan(relative: string) {
    if (roots.includes(relative)) {
      // A selected subdirectory can sit beneath a different Git worktree.
      for (
        let parent = dirname(relative);
        parent !== "." && !rootAncestors.has(parent);
        parent = dirname(parent)
      ) {
        await requireNoNestedCheckout(cwd, parent);
        rootAncestors.add(parent);
      }
    }
    return withWorktreeDirectory(
      cwd,
      relative,
      async ({ path, openRegularFile }) => {
        const version = await stat(path, { bigint: true });
        directories.set(relative, directoryVersion(version));
        const children: string[] = [];
        // Decode paths strictly so a malformed filename cannot resolve to a different file.
        const entries = await opendir(path, { encoding: "latin1" });
        for await (const entry of entries) {
          signal.throwIfAborted();
          if (++walked > MAX_REVIEW_ENTRIES)
            throw new FlywayReviewInputError("limited", relative);
          const name = utf8(Buffer.from(entry.name, "latin1"));
          if (name.toLowerCase() === ".git" && relative !== ".")
            throw new FlywayReviewInputError("unsupported", relative);
          if (name.startsWith(".")) continue;
          const candidate = join(relative, name);
          validatePath(candidate);
          if (entry.isDirectory()) {
            children.push(candidate);
            continue;
          }
          if (!entry.isFile())
            throw new FlywayReviewInputError("input", candidate);
          if (!isFlywaySource(candidate)) continue;
          const file = await openRegularFile(name).catch(() => {
            throw new FlywayReviewInputError("input", candidate);
          });
          try {
            const original = await file.stat();
            addToBudget(original.size, candidate);
            const changed = () =>
              new FlywayReviewInputError("changed", candidate);
            const bytes = await readExactBytes(file, original.size, changed);
            if (!sameVersion(await file.stat(), original)) throw changed();
            addFlywaySource(sources, candidate, bytes);
            files.set(candidate, original);
          } finally {
            await file.close();
          }
        }
        return children;
      },
    );
  }

  const folders = [...roots];
  for (const folder of folders) {
    signal.throwIfAborted();
    if (directories.has(folder)) continue;
    const children = await scan(folder).catch((error: unknown) => {
      if (error instanceof FlywayReviewInputError) throw error;
      if (missing(error))
        throw new FlywayReviewInputError(
          roots.includes(folder) ? "missing" : "changed",
          folder,
        );
      throw new FlywayReviewInputError("input", folder);
    });
    folders.push(...children);
  }
  for (const [path, original] of files) {
    signal.throwIfAborted();
    const current = await withWorktreeDirectory(
      cwd,
      dirname(path),
      ({ path: pinned }) => lstat(join(pinned, basename(path))),
    ).catch(() => {
      throw new FlywayReviewInputError("changed", path);
    });
    if (!sameVersion(current, original))
      throw new FlywayReviewInputError("changed", path);
  }
  for (const [path, version] of directories) {
    signal.throwIfAborted();
    const current = await withWorktreeDirectory(cwd, path, ({ path: pinned }) =>
      stat(pinned, { bigint: true }),
    ).catch(() => {
      throw new FlywayReviewInputError("changed", path);
    });
    if (directoryVersion(current) !== version)
      throw new FlywayReviewInputError("changed", path);
  }
  for (const parent of rootAncestors) {
    signal.throwIfAborted();
    await requireNoNestedCheckout(cwd, parent);
  }
  return sources;
}
