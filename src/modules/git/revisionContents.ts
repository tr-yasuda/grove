import { gitReadLocal } from "./cli.ts";
import { settleTogether } from "./settle.ts";
import {
  MAX_EDITOR_BYTES,
  revision,
  utf8,
  validatePath,
} from "./validation.ts";

export type GitRevisionContent =
  | { kind: "absent" }
  | { kind: "submodule"; id: string }
  | { kind: "missing"; id: string }
  | { kind: "large"; id: string; size: number }
  | { kind: "file" | "symlink"; id: string; bytes: Uint8Array };

export async function readGitRevisionContents(
  cwd: string,
  before: string,
  after: string,
  oldPath: string | null,
  path: string | null,
  signal: AbortSignal,
) {
  const [original, modified] = await settleTogether([
    readSide(cwd, before, oldPath, signal),
    readSide(cwd, after, path, signal),
  ]);
  return { before: original, after: modified };
}

async function readSide(
  cwd: string,
  commit: string,
  path: string | null,
  signal: AbortSignal,
): Promise<GitRevisionContent> {
  if (path === null) return { kind: "absent" };
  validatePath(path);
  const entry = utf8(
    await gitReadLocal(
      cwd,
      ["ls-tree", "--long", "-z", revision(commit), "--", path],
      { signal },
    ),
  );
  const separator = entry.indexOf("\t");
  if (separator < 0 || entry.slice(separator + 1) !== path + "\0")
    throw Error("指定したコミットにファイルがありません。");
  const [mode, type, hash, sizeField] = entry.slice(0, separator).split(/ +/);
  const id = revision(hash);
  if (type === "commit" && mode === "160000") return { kind: "submodule", id };
  if (type !== "blob")
    throw Error("Git オブジェクトはファイルではありません。");
  if (sizeField === "BAD") return { kind: "missing", id };
  const size = Number(sizeField);
  if (!/^\d+$/.test(sizeField) || !Number.isSafeInteger(size))
    throw Error("Git オブジェクトのサイズが無効です。");
  if (size > MAX_EDITOR_BYTES) return { kind: "large", id, size };
  const bytes = await gitReadLocal(cwd, ["cat-file", "blob", id], { signal });
  if (bytes.length !== size)
    throw Error("Git オブジェクトのサイズが一致しません。");
  return {
    kind: mode === "120000" ? "symlink" : "file",
    id,
    bytes: new Uint8Array(bytes),
  };
}
