import { gitReadLocal, gitReadLocalText } from "./cli.ts";
import { rawDiffEntries, type RawDiffEntry } from "./rawDiff.ts";
import { settleTogether } from "./settle.ts";
import { stagedIndexVersion } from "./stagedCommitIndex.ts";
import { assertEditorSize, revision, text } from "./validation.ts";

export async function checkoutHead(cwd: string, signal?: AbortSignal) {
  try {
    return revision(
      await gitReadLocalText(
        cwd,
        ["rev-parse", "--verify", "--quiet", "HEAD"],
        {
          signal,
        },
      ),
    );
  } catch (error) {
    if (
      error instanceof Error &&
      "code" in error &&
      error.code === 1 &&
      "stderr" in error &&
      Buffer.isBuffer(error.stderr) &&
      error.stderr.length === 0
    ) {
      // A missing symbolic HEAD is valid on a branch before its first commit.
      await gitReadLocal(cwd, ["symbolic-ref", "--quiet", "HEAD"], { signal });
      return null;
    }
    throw error;
  }
}

export async function checkoutBranch(cwd: string, signal?: AbortSignal) {
  try {
    return await gitReadLocalText(
      cwd,
      ["symbolic-ref", "--quiet", "--no-recurse", "HEAD"],
      { signal },
    );
  } catch (error) {
    if ((error as { code?: unknown }).code === 1) return null;
    throw error;
  }
}

export async function inspectStagedReview(cwd: string, signal: AbortSignal) {
  const head = await checkoutHead(cwd, signal);
  const [branch, index] = await settleTogether([
    checkoutBranch(cwd, signal),
    stagedIndexVersion(cwd, signal),
  ]);
  const base =
    head ??
    revision(
      await gitReadLocalText(cwd, ["hash-object", "-t", "tree", "--stdin"], {
        input: "",
        signal,
      }),
    );
  const compare = (renames: "-M" | "--no-renames") =>
    gitReadLocal(
      cwd,
      [
        "-c",
        "core.fsmonitor=false",
        "diff-index",
        "--cached",
        "--raw",
        "--no-abbrev",
        "--ita-invisible-in-index",
        "--ignore-submodules=none",
        "--no-ext-diff",
        "--no-textconv",
        "-O/dev/null",
        "-z",
        renames,
        base,
        "--",
      ],
      { signal },
    );
  let output: Buffer;
  let renameDetectionUnavailable = false;
  try {
    output = await compare("-M");
  } catch (renameError) {
    signal.throwIfAborted();
    // Similarity can require blobs that have not been fetched in a partial clone.
    output = await compare("--no-renames").catch(() => {
      throw renameError;
    });
    renameDetectionUnavailable = true;
  }
  if ((await checkoutHead(cwd, signal)) !== head)
    throw Error("一覧の取得中に HEAD が変わりました。一覧を更新してください。");
  const [currentBranch, currentIndex] = await settleTogether([
    checkoutBranch(cwd, signal),
    stagedIndexVersion(cwd, signal),
  ]);
  return {
    head,
    entries: Array.from(rawDiffEntries(output)),
    renameDetectionUnavailable,
    commitVersion:
      branch &&
      branch === currentBranch &&
      index &&
      currentIndex?.identity === index.identity &&
      currentIndex.path === index.path
        ? { branch, index }
        : undefined,
  };
}

async function stagedSide(
  cwd: string,
  mode: string,
  oid: string,
  signal: AbortSignal,
) {
  if (mode === "000000") return "";
  const id = revision(oid);
  if (mode === "160000") return `Subproject commit ${id}\n`;
  const info = await gitReadLocalText(
    cwd,
    ["cat-file", "--batch-check=%(objecttype) %(objectsize)"],
    { input: id + "\n", signal },
  );
  const size = /^blob ([0-9]+)$/.exec(info)?.[1];
  if (size === undefined) throw Error("Git に保存された本文を読み取れません。");
  assertEditorSize(Number(size));
  return text(await gitReadLocal(cwd, ["cat-file", "blob", id], { signal }));
}

export async function readStagedReviewFile(
  cwd: string,
  entry: RawDiffEntry,
  signal: AbortSignal,
) {
  const [before, after] = await settleTogether([
    stagedSide(cwd, entry.beforeMode, entry.beforeOid, signal),
    stagedSide(cwd, entry.afterMode, entry.afterOid, signal),
  ]);
  return { before, after };
}
