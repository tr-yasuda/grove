import { createHash } from "node:crypto";
import { lstat, realpath } from "node:fs/promises";
import { dirname, join } from "node:path";
import { git, gitText, nulFields } from "./cli.ts";
import { checked, readCheckedBytes } from "./files.ts";
import { withIndexLock } from "./partialIndex.ts";
import { pathFields } from "./pathFields.ts";
import {
  assertEditorSize,
  revision,
  text,
  validatePath,
} from "./validation.ts";

type ConflictStage = {
  number: 1 | 2 | 3;
  mode: string;
  oid: string;
};
type WorkingFile =
  | { kind: "text"; text: string; mode: "100644" | "100755"; version: number[] }
  | { kind: "missing" | "unsupported"; text?: never };

function conflictChanged() {
  return Error("競合のインデックスか作業ファイルが変わりました。");
}

export async function conflictingPaths(cwd: string) {
  const entries = pathFields(
    await git(cwd, ["ls-files", "--unmerged", "-z", "--format=%(path)"]),
  );
  const paths = new Set<string>();
  const unsupportedPaths = new Set<string>();
  for (const path of entries) {
    if (typeof path === "string") paths.add(path);
    else unsupportedPaths.add(path.escaped);
  }
  return { paths: [...paths], unsupportedPaths: [...unsupportedPaths] };
}

async function conflictStages(cwd: string, path: string) {
  const result = await git(cwd, ["ls-files", "--stage", "-z", "--", path]);
  const stages: ConflictStage[] = [];
  let directoryConflict = false;
  for (const entry of nulFields(result)) {
    const match = /^([0-7]{6}) ([0-9a-f]+) ([0-3])\t/.exec(entry);
    if (!match) throw conflictChanged();
    if (entry.slice(match[0].length) !== path) {
      directoryConflict = true;
      continue;
    }
    if (match[3] === "0") throw conflictChanged();
    const number = match[3] === "1" ? 1 : match[3] === "2" ? 2 : 3;
    stages.push({ number, mode: match[1], oid: revision(match[2]) });
  }
  if (!stages.length) throw conflictChanged();
  return { stages, directoryConflict };
}

async function stageContents(cwd: string, stage: ConflictStage) {
  if (stage.mode !== "100644" && stage.mode !== "100755") return;
  const result = await gitText(cwd, [
    "--no-replace-objects",
    "cat-file",
    "-s",
    stage.oid,
  ]);
  try {
    assertEditorSize(Number(result));
    return text(
      await git(cwd, ["--no-replace-objects", "cat-file", "blob", stage.oid]),
    );
  } catch {
    return undefined;
  }
}

async function localParent(cwd: string, file: string) {
  for (let parent = dirname(file); parent !== cwd; parent = dirname(parent)) {
    try {
      const stat = await lstat(parent);
      return stat.isDirectory() && (await realpath(parent)) === parent;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") return false;
    }
  }
  return (await realpath(cwd)) === cwd;
}

async function workingFile(cwd: string, path: string): Promise<WorkingFile> {
  try {
    const file = await checked(cwd, path);
    const { dev, ino, mode, mtimeMs, ctimeMs } = file.stat;
    return {
      kind: "text",
      text: text(await readCheckedBytes(file)),
      mode: mode & 0o100 ? "100755" : "100644",
      version: [dev, ino, mode, mtimeMs, ctimeMs],
    };
  } catch (error) {
    if (
      (error as NodeJS.ErrnoException).code === "ENOENT" &&
      (await localParent(cwd, join(cwd, path)))
    )
      return { kind: "missing" };
    return { kind: "unsupported" };
  }
}

const DEFAULT_MARKER_SIZE = 7;

function hasConflictMarkers(contents: string, configured: string | undefined) {
  const length = Number(configured);
  let openingSize: number | undefined;
  let sawSeparator = false;
  for (const match of contents
    .replace(/^\uFEFF/, "")
    .matchAll(/^(([<>=|])\2*)(?:[ \t]([^\r\n]*))?\r?$/gm)) {
    const [, marker, kind, label] = match;
    const size = marker.length;
    // Git's labels can survive a change to conflict-marker-size. A separator
    // alone is also valid file content, such as a Markdown Setext heading.
    if (
      kind !== "=" &&
      (size === length ||
        size === DEFAULT_MARKER_SIZE ||
        (label?.trim() &&
          (size >= 3 || /^(HEAD|ours|theirs|base)$/.test(label.trim()))))
    )
      return true;

    if (kind === "<") {
      openingSize = size;
      sawSeparator = false;
    } else if (kind === "=" && openingSize === size) {
      sawSeparator = true;
    } else if (kind === ">") {
      if (openingSize === size && sawSeparator) return true;
      openingSize = undefined;
    }
  }
  return false;
}

async function attributes(cwd: string, path: string) {
  // The path and attribute values need not be UTF-8. Only the ASCII names
  // and the values of the marker-size and conversion attributes are relevant.
  const fields = (await git(cwd, ["check-attr", "--all", "-z", "--", path]))
    .toString("latin1")
    .split("\0");
  const values = new Map<string, string>();
  for (let index = 1; index + 1 < fields.length; index += 3)
    values.set(fields[index], fields[index + 1]);
  return values;
}

async function currentConflict(cwd: string, path: string) {
  validatePath(path);
  const { stages, directoryConflict } = await conflictStages(cwd, path);
  const head = revision(await gitText(cwd, ["rev-parse", "--verify", "HEAD"]));
  const attrs = await attributes(cwd, path);
  const fileMode = await gitText(cwd, [
    "config",
    "--type=bool",
    "--default=true",
    "--get",
    "core.filemode",
  ]);
  const working = await workingFile(cwd, path);
  // Git uses stage 2 when it ignores executable-bit changes. If stage 2
  // is absent, git add preserves the mode of the first unmerged entry.
  const recordedMode = (stages.find(({ number }) => number === 2) ?? stages[0])
    .mode;
  const stagedMode =
    working.kind !== "text"
      ? undefined
      : fileMode === "false"
        ? recordedMode
        : working.mode;
  let block: "unsupported" | "markers" | undefined;
  if (
    working.kind === "unsupported" ||
    directoryConflict ||
    ["filter", "ident", "working-tree-encoding"].some((name) => attrs.has(name))
  )
    block = "unsupported";
  else if (working.kind === "text") {
    if (hasConflictMarkers(working.text, attrs.get("conflict-marker-size")))
      block = "markers";
    else if (
      working.text.includes("\r\n") &&
      attrs.get("text") !== "unset" &&
      (["text", "eol", "crlf"].some((name) => attrs.has(name)) ||
        (await gitText(cwd, [
          "config",
          "--default=false",
          "--get",
          "core.autocrlf",
        ])) !== "false")
    )
      block = "unsupported";
  }
  const token = !block
    ? createHash("sha256")
        .update(
          JSON.stringify([
            cwd,
            path,
            head,
            stages,
            [...attrs],
            working,
            stagedMode,
          ]),
        )
        .digest("hex")
    : undefined;
  return { working, stagedMode, stages, block, token };
}

export async function previewConflict(cwd: string, path: string) {
  const { working, stagedMode, stages, block, token } = await currentConflict(
    cwd,
    path,
  );
  const versions = await Promise.all(
    stages.map(async (stage) => ({
      ...stage,
      text: await stageContents(cwd, stage),
    })),
  );
  const reason = versions.some((stage) => stage.text === undefined)
    ? ("unsupported" as const)
    : block;
  return {
    working,
    stagedMode,
    stages: versions,
    block: reason,
    token: reason ? undefined : token,
  };
}

export async function stageResolvedConflict(
  cwd: string,
  path: string,
  expected: string,
  verifyOwner: () => Promise<void>,
  verifyAvailable: () => void,
) {
  await withIndexLock(
    cwd,
    async (index) => {
      const { working, stagedMode, token } = await previewConflict(cwd, path);
      if (!token || expected !== token) throw conflictChanged();
      async function verify() {
        await verifyOwner();
        if ((await currentConflict(cwd, path)).token !== expected)
          throw conflictChanged();
      }
      if (working.kind === "missing") return index.remove(path, verify);
      if (working.kind !== "text" || !stagedMode) throw conflictChanged();
      const blob = await index.writeBlob(working.text);
      await index.stage(stagedMode, blob, path, verify);
    },
    verifyAvailable,
  );
}
