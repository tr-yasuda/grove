import { lstat, opendir } from "node:fs/promises";
import { basename, dirname } from "node:path";
import { checked, readCheckedBytes, sameVersion } from "../git/files.ts";
import { EditorFileTooLargeError, text } from "../git/validation.ts";

const SQLITE_SIGNATURE = "SQLite format 3\0";
const SQLITE_HEADER_BYTES = 100;
const SQLITE_SIDECARS = ["-wal", "-shm", "-journal"];

export type SnapshotRead =
  | { kind: "sqlite"; bytes: ArrayBuffer }
  | { kind: "text"; text: string }
  | { kind: "unsafe" | "changed" | "invalid" };

async function hasSidecar(file: string) {
  for (const suffix of SQLITE_SIDECARS) {
    try {
      await lstat(file + suffix);
      return true;
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code === "ENAMETOOLONG") {
        // A reachable database can have a name that becomes too long only
        // after appending a sidecar suffix. Inspect sibling names directly.
        const names = SQLITE_SIDECARS.map((suffix) => basename(file) + suffix);
        for await (const entry of await opendir(dirname(file))) {
          if (names.includes(entry.name)) return true;
        }
        return false;
      }
      if (code !== "ENOENT") throw error;
    }
  }
  return false;
}

async function capture(cwd: string, path: string) {
  const checkedFile = await checked(cwd, path);
  const directory = dirname(checkedFile.file);
  return {
    path,
    checkedFile,
    directory,
    directoryStat: await lstat(directory, { bigint: true }),
  };
}

type SnapshotSource = Awaited<ReturnType<typeof capture>>;

async function sourceChange(cwd: string, source: SnapshotSource) {
  const file = await checked(cwd, source.path).catch(() => undefined);
  if (!file || !sameVersion(file.stat, source.checkedFile.stat)) return "file";
  // SQLite can create and unlink a rollback journal between both name checks.
  const before = source.directoryStat;
  const after = await lstat(source.directory, { bigint: true }).catch(
    () => undefined,
  );
  if (
    !after ||
    after.dev !== before.dev ||
    after.ino !== before.ino ||
    after.mtimeNs !== before.mtimeNs ||
    after.ctimeNs !== before.ctimeNs
  )
    return "directory";
}

async function readSource(source: SnapshotSource): Promise<SnapshotRead> {
  const sidecarBefore = await hasSidecar(source.checkedFile.file);
  const bytes = await readCheckedBytes(source.checkedFile);
  if (
    bytes.toString("latin1", 0, SQLITE_SIGNATURE.length) !== SQLITE_SIGNATURE
  ) {
    try {
      return { kind: "text", text: text(bytes) };
    } catch {
      return { kind: "invalid" };
    }
  }
  if (bytes.length < SQLITE_HEADER_BYTES) return { kind: "invalid" };
  if (sidecarBefore || (await hasSidecar(source.checkedFile.file)))
    return { kind: "unsafe" };
  if (bytes[18] === 2 || bytes[19] === 2) return { kind: "unsafe" };

  const encodedPageSize = bytes.readUInt16BE(16);
  const pageSize = encodedPageSize === 1 ? 65_536 : encodedPageSize;
  // An older SQLite writer can leave the in-header size stale.
  const headerSizeIsCurrent = bytes.readUInt32BE(24) === bytes.readUInt32BE(92);
  const headerSize = bytes.readUInt32BE(28) * pageSize;
  if (
    bytes[18] !== 1 ||
    bytes[19] !== 1 ||
    pageSize < 512 ||
    pageSize - bytes[20] < 480 ||
    (headerSizeIsCurrent && headerSize > bytes.length) ||
    (pageSize & (pageSize - 1)) !== 0 ||
    bytes.length % pageSize !== 0 ||
    bytes[21] !== 64 ||
    bytes[22] !== 32 ||
    bytes[23] !== 32
  ) {
    return { kind: "invalid" };
  }

  return { kind: "sqlite", bytes: Uint8Array.from(bytes).buffer };
}

export async function sqliteSnapshot(
  cwd: string,
  path: string,
): Promise<SnapshotRead> {
  const source = await capture(cwd, path);
  const snapshot = await readSource(source);
  return snapshot.kind === "sqlite" && (await sourceChange(cwd, source))
    ? { kind: "changed" }
    : snapshot;
}

export type SnapshotSide = "before" | "after";

type PairReadFailure = {
  kind: "unsafe" | "changed" | "invalid" | "unreadable" | "fileLimit";
  side: SnapshotSide | "both";
};

export type SnapshotPairRead =
  | { kind: "sqlite"; before: ArrayBuffer; after: ArrayBuffer }
  | PairReadFailure;

async function captureSide(
  cwd: string,
  path: string,
  side: SnapshotSide,
): Promise<{ kind: "captured"; source: SnapshotSource } | PairReadFailure> {
  try {
    return { kind: "captured", source: await capture(cwd, path) };
  } catch (error) {
    return {
      kind:
        error instanceof EditorFileTooLargeError ? "fileLimit" : "unreadable",
      side,
    };
  }
}

async function readSide(
  source: SnapshotSource,
  side: SnapshotSide,
): Promise<Extract<SnapshotRead, { kind: "sqlite" }> | PairReadFailure> {
  try {
    const result = await readSource(source);
    if (result.kind === "sqlite") return result;
    return { kind: result.kind === "text" ? "invalid" : result.kind, side };
  } catch {
    return { kind: "unreadable", side };
  }
}

export async function sqliteSnapshotPair(
  cwd: string,
  beforePath: string,
  afterPath: string,
): Promise<SnapshotPairRead> {
  const before = await captureSide(cwd, beforePath, "before");
  if (before.kind !== "captured") return before;
  const after = await captureSide(cwd, afterPath, "after");
  if (after.kind !== "captured") return after;

  const beforeSnapshot = await readSide(before.source, "before");
  const afterSnapshot = await readSide(after.source, "after");
  const [beforeChange, afterChange] = await Promise.all([
    sourceChange(cwd, before.source),
    sourceChange(cwd, after.source),
  ]);
  // A file replacement also changes its directory. Identify the actual file
  // when both copies share the directory.
  if (beforeChange === "file") return { kind: "changed", side: "before" };
  if (afterChange === "file") return { kind: "changed", side: "after" };
  if (beforeSnapshot.kind === "unsafe") return beforeSnapshot;
  if (afterSnapshot.kind === "unsafe") return afterSnapshot;
  if (beforeChange && afterChange) return { kind: "changed", side: "both" };
  if (beforeChange) return { kind: "changed", side: "before" };
  if (afterChange) return { kind: "changed", side: "after" };

  if (beforeSnapshot.kind !== "sqlite") return beforeSnapshot;
  if (afterSnapshot.kind !== "sqlite") return afterSnapshot;
  return {
    kind: "sqlite",
    before: beforeSnapshot.bytes,
    after: afterSnapshot.bytes,
  };
}
