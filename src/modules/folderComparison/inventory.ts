import type { BigIntStats } from "node:fs";
import { lstat, opendir, stat } from "node:fs/promises";
import { join } from "node:path";
import { utf8 } from "../git/validation.ts";
import { withWorktreeDirectory } from "../git/worktreeDirectory.ts";
import type { FolderRow } from "./contract.ts";

type Reason = NonNullable<FolderRow["reason"]>;
export type FileEntry = { kind: "file"; stat: BigIntStats };
export type DirectoryEntry = {
  kind: "directory";
  identity: string;
  ctimeNs: bigint;
  mtimeNs: bigint;
};
type Entry =
  | FileEntry
  | DirectoryEntry
  | { kind: "unavailable"; reason: Reason };
export type Inventory = {
  root: string;
  entries: Map<string, Entry>;
  truncated: boolean;
};

// Both inventories and the IPC result must remain bounded, even for very broad
// paths and directories that contain no comparable regular files.
const MAX_ENTRIES_PER_FOLDER_TREE = 4_096;
const MAX_PATH_BYTES_PER_FOLDER_TREE = 512 * 1024;

function directoryIdentity(stat: BigIntStats) {
  return `${stat.dev}:${stat.ino}:${stat.birthtimeNs}`;
}

function invalidName(bytes: Buffer) {
  return [...bytes]
    .map((byte) => `\\x${byte.toString(16).padStart(2, "0")}`)
    .join("");
}

export function displayPath(path: string) {
  const invalid = path.indexOf("\0");
  const readable = path.slice(0, invalid < 0 ? undefined : invalid);
  const escaped = readable.replace(
    /[\\\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu,
    (character) => {
      if (character === "\\") return "\\\\";
      if (character === "\n") return "\\n";
      if (character === "\r") return "\\r";
      if (character === "\t") return "\\t";
      return `\\u{${character.codePointAt(0)?.toString(16)}}`;
    },
  );
  return invalid < 0
    ? escaped
    : escaped + invalidName(Buffer.from(path.slice(invalid + 1), "hex"));
}

export async function inventoryFolder(
  root: string,
  signal: AbortSignal,
): Promise<Inventory> {
  const entries = new Map<string, Entry>();
  const pending: { path: string; identity?: string }[] = [{ path: "." }];
  let entryCount = 0;
  let pathBytes = 0;
  let truncated = false;
  for (const { path, identity } of pending) {
    signal.throwIfAborted();
    if (truncated) break;
    try {
      await withWorktreeDirectory(root, path, async (directory) => {
        if (identity !== undefined && identity !== directory.identity) {
          entries.set(path, { kind: "unavailable", reason: "changed" });
          return;
        }
        const opened = await stat(directory.path, { bigint: true });
        // UTF-8 decoding would merge distinct ill-formed names before validation.
        const stream = await opendir(directory.path, { encoding: "latin1" });
        try {
          for (
            let child = await stream.read();
            child;
            child = await stream.read()
          ) {
            signal.throwIfAborted();
            const rawName = Buffer.from(child.name, "latin1");
            const prefix = path === "." ? "" : path + "/";
            entryCount++;
            pathBytes += Buffer.byteLength(prefix) + rawName.length;
            if (
              entryCount > MAX_ENTRIES_PER_FOLDER_TREE ||
              pathBytes > MAX_PATH_BYTES_PER_FOLDER_TREE
            ) {
              truncated = true;
              break;
            }
            let name: string;
            try {
              name = utf8(rawName);
            } catch {
              entries.set(prefix + "\0" + rawName.toString("hex"), {
                kind: "unavailable",
                reason: "nameEncoding",
              });
              continue;
            }
            if (/^\.git$/i.test(name)) continue;

            const relativePath = prefix + name;
            const stat = await lstat(join(directory.path, name), {
              bigint: true,
            }).catch(() => undefined);
            if (stat?.isDirectory()) {
              const identity = directoryIdentity(stat);
              entries.set(relativePath, {
                kind: "directory",
                identity,
                ctimeNs: stat.ctimeNs,
                mtimeNs: stat.mtimeNs,
              });
              pending.push({ path: relativePath, identity });
            } else if (stat?.isFile() && stat.nlink === 1n) {
              entries.set(relativePath, { kind: "file", stat });
            } else {
              entries.set(relativePath, {
                kind: "unavailable",
                reason: stat ? "unsupported" : "unreadable",
              });
            }
          }
          const current = await lstat(join(root, path), { bigint: true });
          if (
            !current.isDirectory() ||
            directoryIdentity(current) !== directory.identity ||
            current.ctimeNs !== opened.ctimeNs ||
            current.mtimeNs !== opened.mtimeNs
          ) {
            entries.set(path, { kind: "unavailable", reason: "changed" });
          } else {
            entries.set(path, {
              kind: "directory",
              identity: directory.identity,
              ctimeNs: current.ctimeNs,
              mtimeNs: current.mtimeNs,
            });
          }
        } finally {
          await stream.close();
        }
      });
    } catch {
      signal.throwIfAborted();
      entries.set(path, { kind: "unavailable", reason: "unreadable" });
    }
  }
  return { root, entries, truncated };
}

export type Observation = {
  root: string;
  folder: string;
  name: string;
  directoryIdentity: string;
  stat?: FileEntry["stat"];
};

type LocatedEntry =
  | { kind: "unavailable"; reason: Reason }
  | { kind: "directory" }
  | { kind: "file"; stat: FileEntry["stat"]; observation: Observation }
  | { kind: "missing"; observation: Observation };

export function locate(inventory: Inventory, path: string): LocatedEntry {
  let folder = ".";
  const rootEntry = inventory.entries.get(folder);
  if (!rootEntry || rootEntry.kind !== "directory")
    return {
      kind: "unavailable",
      reason:
        rootEntry?.kind === "unavailable" ? rootEntry.reason : "unreadable",
    };

  let directory = rootEntry;
  const components = path.split("/");
  for (const [index, name] of components.entries()) {
    const relativePath = folder === "." ? name : folder + "/" + name;
    const entry = inventory.entries.get(relativePath);
    const observation = {
      root: inventory.root,
      folder,
      name,
      directoryIdentity: directory.identity,
    };
    if (!entry) {
      return inventory.truncated
        ? { kind: "unavailable", reason: "limit" }
        : { kind: "missing", observation };
    }
    if (entry.kind === "unavailable") return entry;
    if (entry.kind === "file") {
      if (index !== components.length - 1)
        return { kind: "unavailable", reason: "type" };
      return { ...entry, observation: { ...observation, stat: entry.stat } };
    }
    directory = entry;
    folder = relativePath;
  }
  return { kind: "directory" };
}

export async function foldersUnchanged(
  inventory: Inventory,
  signal: AbortSignal,
) {
  for (const [path, entry] of inventory.entries) {
    if (entry.kind !== "directory") continue;
    signal.throwIfAborted();
    const current = await lstat(join(inventory.root, path), {
      bigint: true,
    }).catch(() => undefined);
    if (
      !current?.isDirectory() ||
      directoryIdentity(current) !== entry.identity ||
      current.ctimeNs !== entry.ctimeNs ||
      current.mtimeNs !== entry.mtimeNs
    )
      return false;
  }
  return true;
}
