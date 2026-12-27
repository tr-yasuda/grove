import { gitReadLocal, gitReadLocalText } from "./cli.ts";
import { changes, commitFileContent } from "./diff.ts";
import { pathFields } from "./pathFields.ts";
import { revision } from "./validation.ts";

const revisionNamespaces = ["refs/heads", "refs/remotes", "refs/tags"];
const commitId = /^[0-9a-f]{4,64}$/i;

export function validateGitRevisionChoice(choice: string) {
  if (
    choice === "HEAD" ||
    commitId.test(choice) ||
    (!choice.includes("\0") &&
      revisionNamespaces.some((namespace) =>
        choice.startsWith(namespace + "/"),
      ))
  )
    return choice;
  throw Error("ブランチ、タグ、またはコミット ID を指定してください。");
}

export async function listGitRevisionRefs(cwd: string) {
  const rows = await gitReadLocal(cwd, [
    "for-each-ref",
    "--format=%(refname)",
    ...revisionNamespaces,
  ]);
  // Git ref names cannot contain an LF. Keep unreadable refs from hiding other names.
  for (let index = 0; index < rows.length; index++) {
    if (rows[index] === 10) rows[index] = 0;
  }
  return pathFields(rows).filter((ref) => typeof ref === "string");
}

export async function compareGitRevisions(
  cwd: string,
  beforeSelection: string,
  afterSelection: string,
) {
  const base = resolveCommit(cwd, beforeSelection);
  const [before, after] = await Promise.all([
    base,
    beforeSelection === afterSelection
      ? base
      : resolveCommit(cwd, afterSelection),
  ]);
  return compareFixedCommits(cwd, before, after);
}

export async function compareFixedCommits(
  cwd: string,
  before: string,
  after: string,
  signal?: AbortSignal,
) {
  try {
    const files = await changes(
      cwd,
      before,
      after,
      false,
      "commit-comparison",
      signal,
    );
    return { before, after, files };
  } catch (renameError) {
    signal?.throwIfAborted();
    // Similarity needs blobs that a partial clone may not have, even when its trees can be compared.
    const files = await changes(
      cwd,
      before,
      after,
      false,
      "commit-comparison-without-renames",
      signal,
    ).catch(() => {
      throw renameError;
    });
    return { before, after, files, renameDetectionUnavailable: true };
  }
}

export async function resolveCommit(
  cwd: string,
  selection: string,
  signal?: AbortSignal,
) {
  const choice = validateGitRevisionChoice(selection);
  let object = choice;
  if (commitId.test(choice)) {
    // A branch or tag made of hex digits must not override an entered object ID.
    object = revision(
      await gitReadLocalText(
        cwd,
        ["rev-parse", "--disambiguate=" + choice.toLowerCase()],
        { signal },
      ),
    );
  } else if (choice !== "HEAD") {
    object = revision(
      await gitReadLocalText(
        cwd,
        ["show-ref", "--verify", "--hash", "--", choice],
        { signal },
      ),
    );
  }
  return revision(
    await gitReadLocalText(
      cwd,
      ["rev-parse", "--verify", "--end-of-options", object + "^{commit}"],
      { signal },
    ),
  );
}

export async function gitRevisionFile(
  cwd: string,
  before: string,
  after: string,
  oldPath: string | null,
  path: string | null,
) {
  const [original, modified] = await Promise.all([
    oldPath === null ? "" : commitFileContent(cwd, before, oldPath),
    path === null ? "" : commitFileContent(cwd, after, path),
  ]);
  return { before: original, after: modified };
}
