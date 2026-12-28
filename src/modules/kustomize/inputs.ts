import type { Stats } from "node:fs";
import { lstat } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import type { KustomizeFile } from "../../platform/kustomizeSandbox.ts";
import { gitReadLocal, nulFields } from "../git/cli.ts";
import { openForRead, readExactBytes, sameVersion } from "../git/files.ts";
import { revision, validatePath } from "../git/validation.ts";
import { withWorktreeDirectory } from "../git/worktreeDirectory.ts";
import type { KustomizeRequest } from "./contract.ts";

// Each projected file uses a Bubblewrap argument and a descriptor. Bound both
// separately from the total number of bytes collected for a render.
const MAX_FILES = 240;
const MAX_INPUT_BYTES = 8 * 1024 * 1024;
const kustomizationNames = [
  "kustomization.yaml",
  "kustomization.yml",
  "Kustomization",
];

function projectPath(root: string, gitPath: string) {
  if (root === ".") {
    validatePath(gitPath);
    return gitPath;
  }
  if (gitPath.startsWith(root + "/")) {
    validatePath(gitPath);
    return gitPath.slice(root.length + 1);
  }
}

function firstProjectDirectory(root: string) {
  return root === "." ? [] : [root.split("/")[0]];
}

function missingFile(error: unknown) {
  return error instanceof Error && "code" in error && error.code === "ENOENT";
}

function inputChanged() {
  return Error("Kustomize input changed during capture");
}

async function verifyWorktreeOverlay(cwd: string, overlay: string) {
  let parent = ".";
  const folders = overlay === "." ? [] : overlay.split("/");
  for (const component of folders) {
    const entry = await withWorktreeDirectory(cwd, parent, ({ path }) =>
      lstat(join(path, component)),
    ).catch((error: unknown) => {
      if (!missingFile(error)) throw error;
    });
    if (!entry) return;
    if (!entry.isDirectory())
      throw Error("The overlay path is not a directory");
    parent = join(parent, component);
  }
  await withWorktreeDirectory(cwd, overlay, async ({ path }) => {
    for (const name of kustomizationNames) {
      const file = await lstat(join(path, name)).catch((error: unknown) => {
        if (!missingFile(error)) throw error;
      });
      if (file && (!file.isFile() || file.nlink !== 1))
        throw Error("The overlay configuration is not a regular file");
    }
  });
}

function isSelectedKustomization(path: string, overlay: string) {
  return (
    dirname(path) === overlay && kustomizationNames.includes(basename(path))
  );
}

function blocksOverlayDirectory(path: string, overlay: string) {
  return path === overlay || overlay.startsWith(path + "/");
}

export function hasKustomization(files: KustomizeFile[], overlay: string) {
  return files.some(({ path }) => isSelectedKustomization(path, overlay));
}

function inputLimit(files: number, bytes: number) {
  if (files > MAX_FILES || bytes > MAX_INPUT_BYTES)
    throw Error("Kustomize input exceeds the limit");
}

export async function committedKustomizeFiles(
  cwd: string,
  request: KustomizeRequest,
  signal: AbortSignal,
) {
  const overlay = join(request.root, request.overlay);
  const scope = firstProjectDirectory(request.root);
  const listing = await gitReadLocal(
    cwd,
    ["ls-tree", "-rtlz", revision(request.base), "--", ...scope],
    { signal },
  );
  const entries = [];
  let totalBytes = 0;
  for (const item of nulFields(listing)) {
    const entry = /^(\d{6}) (?:blob|commit|tree) ([a-f0-9]+) +(\d+|-)\t/.exec(
      item,
    );
    if (!entry) throw Error("Unexpected Git tree entry");
    const gitPath = item.slice(entry[0].length);
    if (entry[1] === "040000") {
      if (isSelectedKustomization(gitPath, overlay))
        throw Error("The overlay configuration is not a regular file");
      continue;
    }
    if (blocksOverlayDirectory(gitPath, overlay))
      throw Error("The overlay path is not a directory");
    const path = projectPath(request.root, gitPath);
    if (path === undefined) continue;
    if (entry[1] !== "100644" && entry[1] !== "100755") {
      if (isSelectedKustomization(path, request.overlay))
        throw Error("The overlay configuration is not a regular file");
      continue;
    }
    const size = Number(entry[3]);
    totalBytes += size;
    inputLimit(entries.length + 1, totalBytes);
    entries.push({ path, oid: revision(entry[2]), size });
  }
  if (!entries.length) return [];
  const batch = await gitReadLocal(cwd, ["cat-file", "--batch"], {
    input: entries.map(({ oid }) => oid + "\n").join(""),
    signal,
  });
  let offset = 0;
  const files = entries.map(({ path, oid, size }) => {
    const header = `${oid} blob ${size}\n`;
    const start = offset + header.length;
    const end = start + size;
    if (batch.toString("ascii", offset, start) !== header || batch[end] !== 10)
      throw Error("Git did not return the requested input");
    offset = end + 1;
    return { path, bytes: batch.subarray(start, end) };
  });
  if (offset !== batch.length) throw Error("Unexpected Git data");
  return files;
}

export async function worktreeKustomizeFiles(
  cwd: string,
  request: KustomizeRequest,
  signal: AbortSignal,
) {
  const overlay = join(request.root, request.overlay);
  const scope = firstProjectDirectory(request.root);
  await verifyWorktreeOverlay(cwd, overlay);
  const [untracked, tracked] = await Promise.all([
    gitReadLocal(
      cwd,
      ["ls-files", "--others", "--exclude-standard", "-z", "--", ...scope],
      { signal },
    ),
    gitReadLocal(
      cwd,
      ["ls-files", "--cached", "--stage", "-z", "--", ...scope],
      { signal },
    ),
  ]);
  const gitPaths = new Set(nulFields(untracked));
  for (const item of nulFields(tracked)) {
    const entry = /^(\d{6}) [a-f0-9]+ [0-3]\t/.exec(item);
    if (!entry) throw Error("Unexpected Git index entry");
    const path = item.slice(entry[0].length);
    if (
      entry[1] === "160000" &&
      (blocksOverlayDirectory(path, overlay) ||
        isSelectedKustomization(path, overlay))
    )
      throw Error("The overlay uses a Git submodule");
    gitPaths.add(path);
  }
  const files: KustomizeFile[] = [];
  const capturedVersions = new Map<string, Stats>();
  let totalBytes = 0;
  for (const gitPath of gitPaths) {
    signal.throwIfAborted();
    if (blocksOverlayDirectory(gitPath, overlay)) continue;
    const path = projectPath(request.root, gitPath);
    if (path === undefined) continue;
    try {
      await withWorktreeDirectory(cwd, dirname(gitPath), async (directory) => {
        const file = join(directory.path, basename(gitPath));
        const initial = await lstat(file);
        if (!initial.isFile() || initial.nlink !== 1) {
          if (isSelectedKustomization(path, request.overlay))
            throw Error("The overlay configuration is not a regular file");
          return;
        }
        totalBytes += initial.size;
        inputLimit(files.length + 1, totalBytes);
        const fd = await openForRead(file).catch(() => {
          throw inputChanged();
        });
        try {
          if (!sameVersion(await fd.stat(), initial)) throw inputChanged();
          const bytes = await readExactBytes(fd, initial.size, inputChanged);
          if (
            !sameVersion(await fd.stat(), initial) ||
            !sameVersion(
              await lstat(file).catch(() => {
                throw inputChanged();
              }),
              initial,
            )
          )
            throw inputChanged();
          files.push({ path, bytes });
          capturedVersions.set(gitPath, initial);
        } finally {
          await fd.close();
        }
      });
    } catch (error) {
      // Git's index includes deleted files until the user stages the deletion.
      if (missingFile(error)) continue;
      throw error;
    }
  }
  // A save outside Grove can replace an earlier input while a later one is read.
  for (const [gitPath, original] of capturedVersions) {
    signal.throwIfAborted();
    const current = await withWorktreeDirectory(
      cwd,
      dirname(gitPath),
      ({ path }) => lstat(join(path, basename(gitPath))),
    ).catch(() => {
      throw inputChanged();
    });
    if (!sameVersion(current, original)) throw inputChanged();
  }
  return files;
}
