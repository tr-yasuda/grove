import type { BigIntStats } from "node:fs";
import { lstat, type FileHandle } from "node:fs/promises";
import { join } from "node:path";
import { readExactBytes } from "../git/files.ts";
import {
  assertEditorSize,
  EditorFileTooLargeError,
  text,
} from "../git/validation.ts";
import { withWorktreeDirectory } from "../git/worktreeDirectory.ts";
import type { FolderDetail } from "./contract.ts";
import type { Observation } from "./inventory.ts";

export class FileChanged extends Error {}

function sameFile(current: BigIntStats, expected: BigIntStats) {
  return (
    current.isFile() &&
    current.nlink === 1n &&
    current.dev === expected.dev &&
    current.ino === expected.ino &&
    current.size === expected.size &&
    current.mode === expected.mode &&
    current.mtimeNs === expected.mtimeNs &&
    current.ctimeNs === expected.ctimeNs
  );
}

async function entryStat(path: string) {
  try {
    return await lstat(path, { bigint: true });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
}

async function observeFile<T>(
  observation: Observation,
  signal: AbortSignal,
  read?: (file: FileHandle, size: bigint) => Promise<T>,
): Promise<T | undefined> {
  signal.throwIfAborted();
  const { root, folder, name, directoryIdentity, stat } = observation;
  try {
    return await withWorktreeDirectory(root, folder, async (directory) => {
      if (directory.identity !== directoryIdentity) throw new FileChanged();
      const path = join(directory.path, name);
      const before = await entryStat(path);
      if (!stat) {
        if (before) throw new FileChanged();
        return;
      }
      if (!before || !sameFile(before, stat)) throw new FileChanged();

      const file = await directory.openRegularFile(name);
      try {
        if (!sameFile(await file.stat({ bigint: true }), stat))
          throw new FileChanged();
        if (!read) return;
        const value = await read(file, stat.size);
        signal.throwIfAborted();
        const current = await entryStat(path);
        if (
          !current ||
          !sameFile(await file.stat({ bigint: true }), stat) ||
          !sameFile(current, stat)
        )
          throw new FileChanged();
        return value;
      } finally {
        await file.close();
      }
    });
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "ENOENT" || code === "ENOTDIR" || code === "ELOOP")
      throw new FileChanged();
    throw error;
  }
}

async function hasByteAt(file: FileHandle, position: number) {
  const { bytesRead } = await file.read(Buffer.alloc(1), 0, 1, position);
  return bytesRead === 1;
}

async function readBody(file: FileHandle, length: bigint) {
  const size = Number(length);
  assertEditorSize(size);
  const bytes = await readExactBytes(file, size, () => new FileChanged());
  // Some virtual files report a length of zero even when they return data.
  if (await hasByteAt(file, size)) throw new FileChanged();
  return bytes;
}

export type ComparisonPair = [Observation, Observation];

export async function verifyPair(
  [left, right]: ComparisonPair,
  signal: AbortSignal,
) {
  await observeFile(left, signal);
  await observeFile(right, signal);
}

export async function pairContents(
  [left, right]: ComparisonPair,
  signal: AbortSignal,
) {
  const leftBytes = await observeFile(left, signal, readBody);
  const rightBytes = await observeFile(right, signal, readBody);
  await verifyPair([left, right], signal);
  return {
    leftBytes: leftBytes ?? Buffer.alloc(0),
    rightBytes: rightBytes ?? Buffer.alloc(0),
  };
}

export async function checkDifferentLengths(
  [left, right]: ComparisonPair,
  shorterSide: "left" | "right",
  shorterSize: bigint,
  signal: AbortSignal,
) {
  const offset = Number(shorterSize);
  if (!Number.isSafeInteger(offset)) throw new EditorFileTooLargeError();
  const hasByte = (file: FileHandle) => hasByteAt(file, offset);
  const leftHasByte = await observeFile(left, signal, hasByte);
  const rightHasByte = await observeFile(right, signal, hasByte);
  await verifyPair([left, right], signal);
  if (
    leftHasByte !== (shorterSide === "right") ||
    rightHasByte !== (shorterSide === "left")
  )
    throw new FileChanged();
}

export async function previewPair(
  pair: ComparisonPair,
  signal: AbortSignal,
): Promise<FolderDetail> {
  try {
    const { leftBytes, rightBytes } = await pairContents(pair, signal);
    try {
      return {
        status: "ready",
        left: text(leftBytes),
        right: text(rightBytes),
      };
    } catch {
      return { status: "binary" };
    }
  } catch (error) {
    signal.throwIfAborted();
    if (error instanceof FileChanged) return { status: "changed" };
    if (error instanceof EditorFileTooLargeError) return { status: "large" };
    return { status: "unavailable" };
  }
}
