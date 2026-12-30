import { createHash } from "node:crypto";
import { lstat, readlink, realpath } from "node:fs/promises";
import { dirname, join } from "node:path";
import { gitReadLocal, gitReadLocalText } from "./cli.ts";
import {
  changedFileStage,
  trackedFileCrlfMode,
  fileStageAttributes,
  hasFileStageFilter,
  fileStageHead,
  fileStageRawDiffOptions,
  readStageAutoCrlf,
} from "./fileStage.ts";
import {
  checkedRegularFile,
  openForRead,
  readBytes,
  sameVersion,
} from "./files.ts";
import {
  matchesStageCache,
  parseStageCacheStat,
  stageCacheCutoff,
  type StageCacheStat,
} from "./fileStageStat.ts";
import { installedIndexIdentity } from "./partialIndex.ts";
import { pathFields } from "./pathFields.ts";
import { rawDiffEntries } from "./rawDiff.ts";
import { settleTogether } from "./settle.ts";
import { revision, text, validatePath } from "./validation.ts";

const changeStatus = {
  A: "added",
  M: "modified",
  D: "deleted",
  T: "type-changed",
  U: "unmerged",
} as const;
type FileChange = {
  path: string;
  status: (typeof changeStatus)[keyof typeof changeStatus];
  unsupportedLabel?: string;
};
type IndexEntry = {
  path: string;
  flag: string;
  stage: string;
  mode: string;
  oid: string;
  unsupportedLabel?: string;
  cacheStat?: StageCacheStat;
};

const noFsmonitor = ["-c", "core.fsmonitor=false"];

function stagedChanges(data: Buffer) {
  return Array.from(rawDiffEntries(data), ({ file }): FileChange => {
    const status = changeStatus[file.status as keyof typeof changeStatus];
    if (!status) throw Error("Git の変更状態を確認できません。");
    return {
      path: file.path,
      status,
      ...(file.unsupportedLabel && { unsupportedLabel: file.unsupportedLabel }),
    };
  });
}

function trackedEntries(data: Buffer, withCacheStat = false) {
  const entries: IndexEntry[] = [];
  // Compare path bytes independently of metadata. A non-UTF-8 path cannot
  // be inspected through the desktop IPC, even when its metadata is valid.
  for (let start = 0; start < data.length;) {
    const end = data.indexOf(0, start);
    if (end === -1) throw Error("Git のパス一覧が途中で途切れました。");
    const tab = data.indexOf(9, start);
    if (tab < start || tab >= end)
      throw Error("Git のインデックスを確認できません。");
    const fields = /^([A-Za-z?]) ([0-7]{6}) ([a-f0-9]+) ([0-3])$/.exec(
      data.toString("ascii", start, tab),
    );
    if (!fields) throw Error("Git のインデックスを確認できません。");
    const [, flag, mode, oid, stage] = fields;
    const [path] = pathFields(data.subarray(tab + 1, end + 1));
    start = end + 1;
    const cache = withCacheStat ? parseStageCacheStat(data, start) : undefined;
    if (withCacheStat && !cache)
      throw Error("Git の stat 形式を確認できません。");
    if (cache) start = cache.end;
    const metadata = {
      flag,
      stage,
      mode,
      oid: revision(oid),
      cacheStat: cache?.stat,
    };
    if (typeof path === "string") entries.push({ ...metadata, path });
    else
      entries.push({ ...metadata, path: "", unsupportedLabel: path.escaped });
  }
  return entries;
}

async function readTrackedEntries(
  cwd: string,
  cacheCutoff: bigint | undefined,
) {
  const args = [...noFsmonitor, "ls-files", "-v", "--stage", "-z"];
  if (cacheCutoff !== undefined) {
    try {
      return trackedEntries(
        await gitReadLocal(cwd, [...args, "--debug", "--"]),
        true,
      );
    } catch {
      // Unrecognized diagnostics can still be read through Git's normal list.
    }
  }
  return trackedEntries(await gitReadLocal(cwd, [...args, "--"]));
}

function hashBlob(oid: string, size: number) {
  return createHash(oid.length === 40 ? "sha1" : "sha256").update(
    "blob " + size + "\0",
  );
}

async function regularBlobId(cwd: string, path: string, oid: string) {
  const { file, stat } = await checkedRegularFile(cwd, path);
  const hash = hashBlob(oid, stat.size);
  const handle = await openForRead(file);
  try {
    if (!sameVersion(await handle.stat(), stat)) throw changedFileStage();
    let hasCrlf = false;
    let endsWithCr = false;
    if (stat.size > 0) {
      for await (const chunk of handle.createReadStream({
        autoClose: false,
        start: 0,
        end: stat.size - 1,
      })) {
        hash.update(chunk);
        hasCrlf ||= (endsWithCr && chunk[0] === 10) || chunk.includes("\r\n");
        endsWithCr = chunk.at(-1) === 13;
      }
    }
    if (!sameVersion(await handle.stat(), stat)) throw changedFileStage();
    return { oid: hash.digest("hex"), hasCrlf };
  } finally {
    await handle.close();
  }
}

function gitAutoText(bytes: Buffer) {
  // Git's automatic text mode keeps bare CR, NUL and control-heavy data
  // unchanged. Normalizing those bytes here would hide a real modification.
  const printableControls = [8, 9, 12, 27];
  let printable = 0;
  let nonprintable = bytes.at(-1) === 26 ? -1 : 0;
  for (let index = 0; index < bytes.length; index++) {
    const byte = bytes[index];
    if (byte === 0 || (byte === 13 && bytes[index + 1] !== 10)) return false;
    if (byte === 13 || byte === 10) continue;
    if ((byte >= 32 && byte !== 127) || printableControls.includes(byte))
      printable++;
    else nonprintable++;
  }
  return nonprintable * 128 <= printable;
}

async function unstagedStatus(
  cwd: string,
  entry: IndexEntry,
  fileMode: boolean,
  autoCrlf: boolean,
  cacheCutoff: bigint | undefined,
): Promise<FileChange["status"] | undefined> {
  if (entry.stage !== "0") return "unmerged";
  if (entry.flag !== "H") return;
  validatePath(entry.path);
  const file = join(cwd, entry.path);
  let stat;
  try {
    if ((await realpath(dirname(file))) !== dirname(file))
      return "type-changed";
    stat = await lstat(file, { bigint: true });
  } catch (error) {
    const { code } = error as NodeJS.ErrnoException;
    if (code === "ENOENT" || code === "ENOTDIR") return "deleted";
    throw error;
  }
  if (stat.isSymbolicLink()) {
    if (entry.mode !== "120000") return "type-changed";
    const target = await readlink(file, { encoding: "buffer" });
    return hashBlob(entry.oid, target.length).update(target).digest("hex") !==
      entry.oid
      ? "modified"
      : undefined;
  }
  if (stat.isDirectory() && entry.mode === "160000") return;
  if (
    !stat.isFile() ||
    !["100644", "100755"].includes(entry.mode) ||
    stat.nlink !== 1n
  )
    return "type-changed";
  const modeMatches = (stat.mode & 0o100n ? "100755" : "100644") === entry.mode;
  if (fileMode && !modeMatches) return "modified";
  if (
    modeMatches &&
    entry.cacheStat &&
    cacheCutoff !== undefined &&
    matchesStageCache(entry.cacheStat, stat, cacheCutoff)
  )
    return;
  const disk = await regularBlobId(cwd, entry.path, entry.oid);
  if (disk.oid === entry.oid) return;
  if (disk.hasCrlf) {
    const attrs = await fileStageAttributes(cwd, entry.path);
    if (!hasFileStageFilter(attrs)) {
      const mode = await trackedFileCrlfMode(cwd, entry.path, autoCrlf);
      if (mode !== "none") {
        const bytes = await readBytes(cwd, entry.path);
        if (mode === "text" || gitAutoText(bytes)) {
          const normalized = Buffer.from(text(bytes).replace(/\r\n/g, "\n"));
          if (
            hashBlob(entry.oid, normalized.length)
              .update(normalized)
              .digest("hex") === entry.oid
          )
            return;
        }
      }
    }
  }
  return "modified";
}

async function unstagedChanges(
  cwd: string,
  entries: IndexEntry[],
  fileMode: boolean,
  autoCrlf: boolean,
  cacheCutoff: bigint | undefined,
) {
  const checked: (FileChange | undefined)[] = [];
  const pending = entries.entries();
  // Git can run clean filters when a file and its index entry have overlapping
  // timestamps. Inspect the disk bytes directly, with bounded file reads.
  const readers = Array.from({ length: 8 }, async () => {
    for (const [position, entry] of pending) {
      if (entry.unsupportedLabel) {
        checked[position] = {
          path: "",
          status: entry.stage === "0" ? "modified" : "unmerged",
          unsupportedLabel: entry.unsupportedLabel,
        };
        continue;
      }
      try {
        const status = await unstagedStatus(
          cwd,
          entry,
          fileMode,
          autoCrlf,
          cacheCutoff,
        );
        if (status) checked[position] = { path: entry.path, status };
      } catch {
        checked[position] = {
          path: entry.path,
          status: "modified",
          unsupportedLabel: entry.path,
        };
      }
    }
  });
  await settleTogether(readers);
  const changes = new Map<string, FileChange>();
  for (const file of checked) {
    if (file)
      changes.set(
        file.unsupportedLabel ? "\0" + file.unsupportedLabel : file.path,
        file,
      );
  }
  return changes;
}

export async function fileStagePaths(cwd: string) {
  const [head, index, cacheCutoff] = await settleTogether([
    fileStageHead(cwd),
    installedIndexIdentity(cwd),
    stageCacheCutoff(cwd).catch(() => undefined),
  ]);
  const [staged, tracked, untracked, fileMode, autoCrlf] = await settleTogether(
    [
      gitReadLocal(cwd, [
        ...noFsmonitor,
        "diff-index",
        "--cached",
        ...fileStageRawDiffOptions,
        head,
        "--",
      ]),
      readTrackedEntries(cwd, cacheCutoff),
      gitReadLocal(cwd, [
        ...noFsmonitor,
        "ls-files",
        "--others",
        "--exclude-standard",
        "-z",
        "--",
      ]),
      gitReadLocalText(cwd, [
        "config",
        "--get",
        "--type=bool",
        "--default=true",
        "core.filemode",
      ]),
      readStageAutoCrlf(cwd),
    ],
  );
  const unstaged = await unstagedChanges(
    cwd,
    tracked,
    fileMode === "true",
    autoCrlf,
    cacheCutoff,
  );
  for (const path of pathFields(untracked)) {
    if (typeof path !== "string")
      unstaged.set("\0" + path.escaped, {
        path: "",
        status: "added",
        unsupportedLabel: path.escaped,
      });
    else if (!unstaged.has(path)) unstaged.set(path, { path, status: "added" });
  }
  const [currentHead, currentIndex] = await settleTogether([
    fileStageHead(cwd),
    installedIndexIdentity(cwd),
  ]);
  if (currentHead !== head || currentIndex !== index) throw changedFileStage();
  return { staged: stagedChanges(staged), unstaged: [...unstaged.values()] };
}
