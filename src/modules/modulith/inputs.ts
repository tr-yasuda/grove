import { replacementRefsPresent } from "../git/cherryPick.ts";
import { gitReadLocal, gitReadLocalText } from "../git/cli.ts";
import { rawDiffEntries } from "../git/rawDiff.ts";
import { revision, text, validatePath } from "../git/validation.ts";
import {
  PACKAGE_INFO_MAX_BYTES,
  PACKAGE_INFO_MAX_PATH_LENGTH,
  type ReviewIssue,
  type SpringModulithComparison,
} from "./contract.ts";

// Bound the number of javac units and the total bytes staged across both sides.
const MAX_CHANGED_FILES = 128;
const MAX_COMPARISON_SOURCE_BYTES = 2 * 1024 * 1024;
type SourceEntry = Pick<ReviewIssue, "side" | "path"> & { object: string };
type SizedSource = SourceEntry & { size: number };
const regularModes = new Set(["100644", "100755"]);

export async function readInputs(
  cwd: string,
  { base, target }: SpringModulithComparison,
  signal: AbortSignal,
) {
  if (await replacementRefsPresent(cwd, signal))
    return { kind: "replacements" as const };
  const output = await gitReadLocal(
    cwd,
    [
      "--no-literal-pathspecs",
      "diff",
      "--raw",
      "-z",
      "--no-abbrev",
      "--no-renames",
      "--no-ext-diff",
      "--no-textconv",
      "--no-relative",
      "--ignore-submodules=none",
      "-O/dev/null",
      base,
      target,
      "--",
      ":(glob)**/package-info.java",
    ],
    { signal },
  );
  const changedPaths: string[] = [];
  const entries: SourceEntry[] = [];
  const issues: ReviewIssue[] = [];
  let fileCount = 0;
  for (const {
    file,
    beforeMode,
    afterMode,
    beforeOid,
    afterOid,
  } of rawDiffEntries(output)) {
    if (++fileCount > MAX_CHANGED_FILES) return { kind: "limit" as const };
    if (!file.unsupportedLabel) changedPaths.push(file.path);
    const sides = [
      { side: "base", mode: beforeMode, object: beforeOid },
      { side: "target", mode: afterMode, object: afterOid },
    ] as const;
    for (const { side, mode, object } of sides) {
      if (mode === "000000") continue;
      if (file.unsupportedLabel) {
        issues.push({
          side,
          path: file.unsupportedLabel,
          reason: "input",
          escapedPath: true,
        });
      } else if (!regularModes.has(mode) || !supportedPath(file.path)) {
        issues.push({ side, path: file.path, reason: "input" });
      } else {
        entries.push({ side, path: file.path, object: revision(object) });
      }
    }
  }
  const sized = await sizePackageInfo(cwd, entries, issues, signal);
  if (
    sized.reduce((bytes, { size }) => bytes + size, 0) >
    MAX_COMPARISON_SOURCE_BYTES
  )
    return { kind: "limit" as const };
  const files = await readPackageInfo(cwd, sized, issues, signal);
  return {
    kind: "inputs" as const,
    changedPaths: changedPaths.sort(),
    files,
    issues,
  };
}

function supportedPath(path: string) {
  if (path.length > PACKAGE_INFO_MAX_PATH_LENGTH) return false;
  try {
    validatePath(path);
    return true;
  } catch {
    return false;
  }
}

async function sizePackageInfo(
  cwd: string,
  entries: SourceEntry[],
  issues: ReviewIssue[],
  signal: AbortSignal,
) {
  if (!entries.length) return [];
  const output = await gitReadLocalText(cwd, ["cat-file", "--batch-check"], {
    input: entries.map(({ object }) => object + "\n").join(""),
    signal,
  });
  const rows = output.split("\n");
  if (rows.length !== entries.length)
    throw Error("Git のファイル一覧が不正です。");
  return entries.flatMap((entry, index): SizedSource[] => {
    const { side, path, object } = entry;
    const row = rows[index];
    if (row === `${object} missing`) {
      issues.push({ side, path, reason: "input" });
      return [];
    }
    const [id, type, sizeField] = row.split(" ");
    if (id !== object || type !== "blob" || !/^\d+$/.test(sizeField))
      throw Error("Git が返したファイルを照合できません。");
    const size = Number(sizeField);
    if (size > PACKAGE_INFO_MAX_BYTES) {
      issues.push({ side, path, reason: "limit" });
      return [];
    }
    return [{ ...entry, size }];
  });
}

async function readPackageInfo(
  cwd: string,
  entries: SizedSource[],
  issues: ReviewIssue[],
  signal: AbortSignal,
) {
  if (!entries.length) return [];
  const batch = await gitReadLocal(cwd, ["cat-file", "--batch"], {
    input: entries.map(({ object }) => object + "\n").join(""),
    signal,
  });
  let offset = 0;
  const files = entries.flatMap(({ path, side, object, size }) => {
    const header = `${object} blob ${size}\n`;
    const start = offset + header.length;
    const end = start + size;
    if (batch.toString("ascii", offset, start) !== header || batch[end] !== 10)
      throw Error("Git が返したファイルを照合できません。");
    offset = end + 1;
    try {
      const content = text(batch.subarray(start, end));
      return [{ path, side, content, fileName: "package-info.java" }];
    } catch {
      issues.push({ side, path, reason: "input" });
      return [];
    }
  });
  if (offset !== batch.length) throw Error("Git のファイル一覧が不正です。");
  return files;
}
