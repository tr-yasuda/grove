import { lstat, opendir } from "node:fs/promises";
import { basename, dirname } from "node:path";
import { checked, readCheckedBytes, sameVersion } from "../git/files.ts";
import { text } from "../git/validation.ts";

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

export async function sqliteSnapshot(
  cwd: string,
  path: string,
): Promise<SnapshotRead> {
  const original = await checked(cwd, path);
  const directory = dirname(original.file);
  const before = await lstat(directory, { bigint: true });
  const sidecarBefore = await hasSidecar(original.file);
  const bytes = await readCheckedBytes(original);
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
  if (sidecarBefore || (await hasSidecar(original.file)))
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

  // SQLite can create and unlink a rollback journal between both name checks.
  const after = await lstat(directory, { bigint: true });
  if (
    after.dev !== before.dev ||
    after.ino !== before.ino ||
    after.mtimeNs !== before.mtimeNs ||
    after.ctimeNs !== before.ctimeNs ||
    !sameVersion((await checked(cwd, path)).stat, original.stat)
  ) {
    return { kind: "changed" };
  }
  return { kind: "sqlite", bytes: Uint8Array.from(bytes).buffer };
}
