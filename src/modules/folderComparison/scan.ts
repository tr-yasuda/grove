import { posix } from "node:path";
import { randomUUID } from "node:crypto";
import {
  assertEditorSize,
  EditorFileTooLargeError,
  text,
} from "../git/validation.ts";
import {
  FileChanged,
  checkDifferentLengths,
  pairContents,
  previewPair,
  verifyPair,
  type ComparisonPair,
} from "./content.ts";
import {
  displayPath,
  foldersUnchanged,
  inventoryFolder,
  locate,
  type FileEntry,
} from "./inventory.ts";
import type {
  ComparisonMode,
  FolderDetail,
  FolderResult,
  FolderRow,
} from "./contract.ts";

// Cap total content reads per scan because equal-size files may require reading both in full.
const MAX_COMPARISON_READ_BYTES = 64 * 1024 * 1024;

function normalizedText(bytes: Buffer) {
  return text(bytes)
    .replace(/^\uFEFF/u, "")
    .replace(/\r\n?/gu, "\n");
}

function metadata(file: FileEntry) {
  return {
    size: Number(file.stat.size),
    modifiedNs: file.stat.mtimeNs.toString(),
  };
}

async function comparePair(
  pair: ComparisonPair,
  mode: ComparisonMode,
  budget: { remaining: number },
  signal: AbortSignal,
): Promise<FolderRow["status"]> {
  const before = pair[0].stat;
  const after = pair[1].stat;
  if (!before || !after || mode === "size" || mode === "modified") {
    await verifyPair(pair, signal);
    if (!before) return "right";
    if (!after) return "left";
    return before.size === after.size &&
      (mode === "size" || before.mtimeNs === after.mtimeNs)
      ? "same"
      : "different";
  }
  if (mode === "bytes" && before.size !== after.size) {
    const leftIsShorter = before.size < after.size;
    await checkDifferentLengths(
      pair,
      leftIsShorter ? "left" : "right",
      leftIsShorter ? before.size : after.size,
      signal,
    );
    return "different";
  }
  assertEditorSize(Number(before.size));
  assertEditorSize(Number(after.size));
  const byteCount = Number(before.size + after.size);
  if (byteCount > budget.remaining) throw new EditorFileTooLargeError();
  budget.remaining -= byteCount;
  const { leftBytes, rightBytes } = await pairContents(pair, signal);
  if (mode === "bytes")
    return leftBytes.equals(rightBytes) ? "same" : "different";
  try {
    return normalizedText(leftBytes) === normalizedText(rightBytes)
      ? "same"
      : "different";
  } catch {
    return "unavailable";
  }
}

export async function scanFolders(
  left: string,
  right: string,
  mode: ComparisonMode,
  signal: AbortSignal,
): Promise<{
  result: FolderResult;
  read: (id: number) => Promise<FolderDetail>;
}> {
  const leftInventory = await inventoryFolder(left, signal);
  const rightInventory = await inventoryFolder(right, signal);
  const result: FolderResult = {
    revision: randomUUID(),
    left,
    right,
    mode,
    incomplete: leftInventory.truncated || rightInventory.truncated,
    rows: [],
  };
  const pairs = new Map<number, ComparisonPair>();
  const budget = { remaining: MAX_COMPARISON_READ_BYTES };
  const paths = [
    ...new Set([
      ...leftInventory.entries.keys(),
      ...rightInventory.entries.keys(),
    ]),
  ].sort();
  const parents = new Set(paths.map((path) => posix.dirname(path)));
  for (const path of paths) {
    signal.throwIfAborted();
    const before = locate(leftInventory, path);
    const after = locate(rightInventory, path);
    const row: FolderRow = {
      id: result.rows.length,
      path: displayPath(path),
      status: "unavailable",
    };
    if (before.kind === "file") row.left = metadata(before);
    if (after.kind === "file") row.right = metadata(after);
    if (before.kind === "unavailable") {
      row.reason = before.reason;
    } else if (after.kind === "unavailable") {
      row.reason = after.reason;
    } else if (before.kind !== "file" && after.kind !== "file") {
      if (parents.has(path) || before.kind === after.kind) continue;
      row.path += "/";
      row.directory = true;
      row.status = before.kind === "directory" ? "left" : "right";
    } else if (before.kind === "directory" || after.kind === "directory") {
      row.reason = "type";
    } else {
      const pair: ComparisonPair = [before.observation, after.observation];
      pairs.set(row.id, pair);
      try {
        row.status = await comparePair(pair, mode, budget, signal);
        if (row.status === "unavailable") row.reason = "encoding";
      } catch (error) {
        signal.throwIfAborted();
        if (error instanceof EditorFileTooLargeError) row.reason = "limit";
        else if (error instanceof FileChanged) row.reason = "changed";
        else row.reason = "unreadable";
      }
    }
    if (row.reason) result.incomplete = true;
    result.rows.push(row);
  }
  if (
    !(await foldersUnchanged(leftInventory, signal)) ||
    !(await foldersUnchanged(rightInventory, signal))
  )
    result.incomplete = true;
  return {
    result,
    async read(id) {
      const pair = pairs.get(id);
      return pair ? previewPair(pair, signal) : { status: "unavailable" };
    },
  };
}
