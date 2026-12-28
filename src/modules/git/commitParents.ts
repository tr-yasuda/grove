import { gitReadLocal } from "./cli.ts";
import { revision } from "./validation.ts";

export async function readCommitParents(
  cwd: string,
  commit: string,
  signal?: AbortSignal,
) {
  // Traversal can omit or replace parents at shallow boundaries and grafts.
  const object = await gitReadLocal(
    cwd,
    ["cat-file", "commit", revision(commit)],
    {
      signal,
    },
  );
  const headerEnd = object.indexOf("\n\n");
  if (headerEnd < 0) throw Error("Git のコミットヘッダーが無効です。");
  return object
    .toString("latin1", 0, headerEnd)
    .split("\n")
    .filter((header) => header.startsWith("parent "))
    .map((header) => revision(header.slice("parent ".length)));
}
