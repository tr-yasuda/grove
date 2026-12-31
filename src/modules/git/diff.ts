import { rawDiffEntries, type RawDiffFile } from "./rawDiff.ts";
import { git, gitReadLocal } from "./cli.ts";
import {
  revision,
  validatePath,
  text,
  assertEditorSize,
  utf8,
} from "./validation.ts";

export async function changes(
  cwd: string,
  base: string,
  target: string,
  includeVersions = false,
  source?:
    | "local-history"
    | "stash"
    | "commit-comparison"
    | "commit-comparison-without-renames"
    | "commit-history"
    | "commit-history-without-renames",
  signal?: AbortSignal,
  options?: { read: (args: string[]) => Promise<Buffer> },
) {
  const read =
    options?.read ??
    ((args: string[]) =>
      source ? gitReadLocal(cwd, args, { signal }) : git(cwd, args));
  const output = await read([
    "diff",
    "--raw",
    "--no-abbrev",
    "--no-ext-diff",
    "--no-textconv",
    // The repository's diff.orderFile may exist only in another worktree.
    ...(source === "stash" || source?.startsWith("commit-history")
      ? ["-O/dev/null"]
      : []),
    ...(source && source !== "local-history"
      ? ["--ignore-submodules=none"]
      : []),
    source?.endsWith("-without-renames") ? "--no-renames" : "-M",
    "-z",
    revision(base),
    revision(target),
    "--",
  ]);
  return Array.from(
    rawDiffEntries(output),
    ({ file, metadata }): RawDiffFile & { version?: string } =>
      includeVersions && !file.unsupportedLabel
        ? { ...file, version: JSON.stringify([file.oldPath, metadata]) }
        : file,
  );
}

export async function content(
  cwd: string,
  rev: string,
  path: string,
  localRead?: { signal?: AbortSignal },
) {
  // A missing side of an addition/deletion is an empty diff buffer.
  return (await readEntry(cwd, rev, path, "diff", localRead)).text;
}

export async function commitFileContent(
  cwd: string,
  commit: string,
  path: string,
  localRead?: { signal?: AbortSignal },
) {
  const { exists, text } = await readEntry(
    cwd,
    commit,
    path,
    "commit-comparison",
    localRead,
  );
  if (!exists) throw Error("指定したコミットにファイルがありません。");
  return text;
}

export async function snapshotFile(
  cwd: string,
  rev: string,
  path: string,
  options?: { localOnly: true },
) {
  const { exists, symlink, text } = await readEntry(
    cwd,
    rev,
    path,
    "diagnostic",
    options ? {} : undefined,
  );
  return { exists, text, ...(symlink && { symlink }) };
}

export class HistoryTextError extends Error {}

export function historyFile(
  cwd: string,
  rev: string,
  path: string,
  signal?: AbortSignal,
) {
  return readEntry(cwd, rev, path, "history", { signal });
}

async function readEntry(
  cwd: string,
  rev: string,
  path: string,
  purpose: "diagnostic" | "diff" | "history" | "commit-comparison",
  localRead?: { signal?: AbortSignal },
) {
  validatePath(path);
  const local =
    purpose === "history" ||
    purpose === "commit-comparison" ||
    localRead !== undefined;
  const options =
    !local && purpose === "diagnostic" ? ["--no-replace-objects"] : [];
  const read = (args: string[]) =>
    local ? gitReadLocal(cwd, args, localRead) : git(cwd, args);
  const entry = utf8(
    await read([
      ...options,
      "ls-tree",
      "--long",
      "-z",
      revision(rev),
      "--",
      path,
    ]),
  );
  if (!entry) return { exists: false, text: "" };
  const [mode, type, hash, size] = entry.split("\t", 1)[0].split(/ +/);
  if (mode === "120000" && (purpose === "history" || purpose === "diagnostic"))
    return { exists: true, symlink: true, text: "" };
  if (type === "tree") return { exists: false, text: "" };
  if (type === "commit")
    return {
      exists: purpose === "commit-comparison",
      text: `Subproject commit ${hash}\n`,
    };
  const id = revision(hash);
  if (type !== "blob" || !/^\d+$/.test(size))
    throw new Error("Git オブジェクトのサイズが無効です。");
  assertEditorSize(Number(size));
  const contents = await read([...options, "cat-file", "blob", id]);
  try {
    return { exists: true, blob: id, text: text(contents) };
  } catch (error) {
    if (purpose === "history" && error instanceof Error)
      throw new HistoryTextError(error.message, { cause: error });
    throw error;
  }
}
