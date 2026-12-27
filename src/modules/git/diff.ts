import { pathFields } from "./pathFields.ts";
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
) {
  const read = (args: string[]) =>
    source ? gitReadLocal(cwd, args, { signal }) : git(cwd, args);
  const parts = pathFields(
    await read([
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
    ]),
  );
  const result: {
    path: string;
    oldPath: string;
    status: string;
    version?: string;
    unsupportedLabel?: string;
    modeChange?: { before: string; after: string };
  }[] = [];
  for (let i = 0; i < parts.length;) {
    const metadata = parts[i++];
    const header =
      typeof metadata === "string" &&
      /^:([0-7]{6}) ([0-7]{6}) [0-9a-f]+ [0-9a-f]+ ([A-Z])[0-9]*$/.exec(
        metadata,
      );
    if (!header) throw new Error("Git の差分ヘッダーが無効です。");
    const [, before, after, status] = header;
    const oldPath = parts[i++];
    const hasTwoPaths = status === "R" || status === "C";
    const path = hasTwoPaths ? parts[i++] : oldPath;
    if (!oldPath || !path) throw Error("Git の差分にパスがありません。");
    if (typeof path !== "string" || typeof oldPath !== "string") {
      const from =
        typeof oldPath === "string" ? JSON.stringify(oldPath) : oldPath.escaped;
      const to = typeof path === "string" ? JSON.stringify(path) : path.escaped;
      result.push({
        status,
        path: "",
        oldPath: "",
        unsupportedLabel: hasTwoPaths ? `${from} → ${to}` : to,
      });
      continue;
    }
    // --raw has both modes, full object IDs and status. Preserve the original
    // path too, so an inferred rename cannot inherit a different review.
    const change = {
      status,
      path,
      oldPath,
      ...(includeVersions && { version: JSON.stringify([oldPath, header[0]]) }),
    };
    if (before !== after && status !== "A" && status !== "D")
      result.push({ ...change, modeChange: { before, after } });
    else result.push(change);
  }
  return result;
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

export function historyFile(cwd: string, rev: string, path: string) {
  return readEntry(cwd, rev, path, "history");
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
  return {
    exists: true,
    blob: id,
    text: text(await read([...options, "cat-file", "blob", id])),
  };
}
