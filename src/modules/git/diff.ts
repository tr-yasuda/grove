import { nulFields, git, gitText } from "./cli.ts";
import {
  revision,
  validatePath,
  text,
  assertEditorSize,
} from "./validation.ts";

export async function changes(
  cwd: string,
  base: string,
  target: string,
  includeVersions = false,
) {
  const parts = nulFields(
    await git(cwd, [
      "diff",
      "--raw",
      "--no-abbrev",
      "--no-ext-diff",
      "--no-textconv",
      "-M",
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
    modeChange?: { before: string; after: string };
  }[] = [];
  for (let i = 0; i < parts.length;) {
    // With -z the metadata and each literal path occupy separate fields.
    const header =
      /^:([0-7]{6}) ([0-7]{6}) [0-9a-f]+ [0-9a-f]+ ([A-Z])[0-9]*$/.exec(
        parts[i++],
      );
    if (!header) throw new Error("Git の差分ヘッダーが無効です。");
    const [, before, after, status] = header;
    const oldPath = parts[i++];
    const path = status === "R" || status === "C" ? parts[i++] : oldPath;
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

export async function content(cwd: string, rev: string, path: string) {
  // A missing side of an addition/deletion is an empty diff buffer.
  return (await readEntry(cwd, rev, path, "diff")).text;
}

export async function snapshotFile(cwd: string, rev: string, path: string) {
  return readEntry(cwd, rev, path, "diagnostic");
}

async function readEntry(
  cwd: string,
  rev: string,
  path: string,
  purpose: "diagnostic" | "diff",
) {
  validatePath(path);
  const entry = await gitText(cwd, [
    "ls-tree",
    "--long",
    "-z",
    revision(rev),
    "--",
    path,
  ]);
  if (!entry) return { exists: false, text: "" };
  const [mode, type, hash, size] = entry.split("\t", 1)[0].split(/ +/);
  if (mode === "120000" && purpose === "diagnostic")
    return { exists: true, symlink: true, text: "" };
  if (type === "tree") return { exists: false, text: "" };
  if (type === "commit")
    return { exists: false, text: `Subproject commit ${hash}\n` };
  const id = revision(hash);
  if (type !== "blob" || !/^\d+$/.test(size))
    throw new Error("Git オブジェクトのサイズが無効です。");
  assertEditorSize(Number(size));
  return { exists: true, text: text(await git(cwd, ["cat-file", "blob", id])) };
}
