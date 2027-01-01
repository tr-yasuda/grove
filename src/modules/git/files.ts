import { assertOwner } from "./worktrees.ts";
import { createHash, randomUUID } from "node:crypto";
import { constants, type Stats } from "node:fs";
import {
  type FileHandle,
  access,
  lstat,
  open,
  realpath,
  rename,
  rm,
} from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import { withWorktreeLock } from "./serialize.ts";
import { validatePath, text, assertEditorSize } from "./validation.ts";

export async function checkedRegularFile(cwd: string, path: string) {
  validatePath(path);
  if ((await realpath(cwd)) !== resolve(cwd))
    throw new Error("作業ツリーのルートが移動しました。");
  const file = join(resolve(cwd), path);
  const stat = await lstat(file);
  if (!stat.isFile() || stat.nlink !== 1 || (await realpath(file)) !== file) {
    throw new Error(
      "作業ツリー内の通常ファイルのみ編集できます。リンクは編集できません。",
    );
  }
  return { file, stat };
}

export async function checkoutEntryStat(cwd: string, path: string) {
  validatePath(path);
  const target = join(resolve(cwd), path);
  if ((await realpath(dirname(target))) !== dirname(target))
    throw Error("作業ツリー内のディレクトリーを確認できませんでした。");
  try {
    return await lstat(target);
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT")
      return undefined;
    throw error;
  }
}

export async function checked(cwd: string, path: string) {
  const target = await checkedRegularFile(cwd, path);
  assertEditorSize(target.stat.size);
  return target;
}

function sameInode(current: Stats, original: Stats) {
  return current.dev === original.dev && current.ino === original.ino;
}

export function renamedFileIdentity(stat: Stats) {
  // A rename changes ctime. Compare it separately when the name has not moved.
  const { dev, ino, size, mode, mtimeMs } = stat;
  return createHash("sha256")
    .update(JSON.stringify([dev, ino, size, mode, mtimeMs]))
    .digest("hex");
}

export function fileBirthIdentity(stat: Stats) {
  const { dev, ino, birthtimeMs, uid } = stat;
  return createHash("sha256")
    .update(JSON.stringify([dev, ino, birthtimeMs, uid]))
    .digest("hex");
}

export function fileIdentity(stat: Stats) {
  return createHash("sha256")
    .update(JSON.stringify([renamedFileIdentity(stat), stat.ctimeMs]))
    .digest("hex");
}

export function sameVersion(current: Stats, original: Stats) {
  return (
    sameInode(current, original) &&
    current.isFile() &&
    current.nlink === 1 &&
    current.size === original.size &&
    current.mode === original.mode &&
    current.mtimeMs === original.mtimeMs &&
    current.ctimeMs === original.ctimeMs
  );
}

export function openForRead(file: string) {
  return open(
    file,
    constants.O_RDONLY |
      (constants.O_NOFOLLOW ?? 0) |
      (constants.O_NONBLOCK ?? 0),
  );
}

// Limit reads to the size of the validated file. Compilers and editors
// may replace or extend files between the directory lookup and open().
export async function readExactBytes(
  fd: FileHandle,
  size: number,
  onEarlyEnd: () => Error,
) {
  const bytes = Buffer.alloc(size);
  let offset = 0;
  while (offset < bytes.length) {
    const { bytesRead } = await fd.read(
      bytes,
      offset,
      bytes.length - offset,
      offset,
    );
    if (bytesRead === 0) throw onEarlyEnd();
    offset += bytesRead;
  }
  return bytes;
}

export async function readBytes(cwd: string, path: string, maxBytes?: number) {
  const target = await checked(cwd, path);
  if (maxBytes !== undefined && target.stat.size > maxBytes)
    throw new Error("ファイルが読み込み上限を超えています。");
  return readCheckedBytes(target);
}

export async function readCheckedBytes(
  { file, stat }: Awaited<ReturnType<typeof checked>>,
  options?: { verifyEnd: boolean },
) {
  const fd = await openForRead(file);
  const changed = () =>
    Error("ファイルが読み込み中に変更されました。開き直してください。");
  const verify = async () => {
    if (!sameVersion(await fd.stat(), stat)) throw changed();
  };
  try {
    await verify();
    const bytes = await readExactBytes(fd, stat.size, changed);
    // 作業ツリー外の仮想ファイルは stat.size がゼロでも内容を返すことがある。
    if (
      options?.verifyEnd &&
      (await fd.read(Buffer.alloc(1), 0, 1, stat.size)).bytesRead !== 0
    )
      throw changed();
    await verify();
    return bytes;
  } finally {
    await fd.close();
  }
}

export async function read(cwd: string, path: string, maxBytes?: number) {
  return text(await readBytes(cwd, path, maxBytes));
}

export async function write(
  cwd: string,
  path: string,
  expected: string,
  value: string,
  repository?: string,
) {
  await withWorktreeLock(cwd, async () => {
    // Ownership may have changed while an earlier snapshot occupied the queue.
    if (repository !== undefined) await assertOwner(cwd, repository);
    await saveUnderLock(cwd, path, expected, value);
  });
}

type SaveChecks = {
  staging?: { directory: string; identity: string; name: string };
  created?: (stat: Stats) => void;
  renamed?: (stat: Stats) => void;
  expectedStat?: Stats;
  prepared?: (stat: Stats) => void;
  verify?: () => Promise<void>;
  beforeRename?: () => void;
};

export async function saveUnderLock(
  cwd: string,
  path: string,
  expected: string,
  value: string,
  checks: SaveChecks = {},
) {
  const { file, stat } = await checked(cwd, path);
  if (checks.expectedStat && !sameVersion(stat, checks.expectedStat))
    throw changedBeforeSave();
  await access(file, constants.W_OK);
  const bytes = Buffer.from(value);
  if (text(bytes) !== value)
    throw new Error("UTF-8 として保存できない文字があります。");
  const directory = dirname(file);
  const parent =
    process.platform === "linux"
      ? await open(
          directory,
          constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW,
        )
      : undefined;
  let stagingParent: FileHandle | undefined;
  try {
    const pinned = parent ? `/proc/self/fd/${parent.fd}` : undefined;
    const target = pinned ? join(pinned, basename(file)) : file;
    const staging = checks.staging;
    if (staging && process.platform === "linux")
      stagingParent = await open(
        staging.directory,
        constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW,
      );
    const stagedParent = stagingParent
      ? `/proc/self/fd/${stagingParent.fd}`
      : staging?.directory;
    const temporary = join(
      stagedParent ?? dirname(target),
      staging?.name ?? `.ade-${randomUUID()}`,
    );
    const verifyParents = async () => {
      if (pinned && (await realpath(pinned)) !== directory)
        throw Error("保存先のディレクトリーが変更されました。");
      if (staging && stagedParent) {
        const current = stagingParent
          ? await stagingParent.stat()
          : await lstat(staging.directory);
        if (
          !current.isDirectory() ||
          current.dev !== stat.dev ||
          fileBirthIdentity(current) !== staging.identity ||
          (await realpath(stagedParent)) !== staging.directory
        )
          throw Error(
            "保存用のディレクトリーが変更されたか、別のファイルシステムにあります。",
          );
      }
    };
    await verifyParents();
    await replaceFile(
      cwd,
      path,
      expected,
      bytes,
      target,
      temporary,
      stat,
      checks,
      verifyParents,
    );
    if (parent) await syncDirectory(parent);
    if (stagingParent) await syncDirectory(stagingParent);
  } finally {
    try {
      await stagingParent?.close();
    } finally {
      await parent?.close();
    }
  }
}

// fsync on the file alone does not make the rename durable. A failure here
// occurs after the content changed, so never retry or roll back automatically.
async function syncDirectory(parent: FileHandle) {
  try {
    await parent.sync();
  } catch (cause) {
    const code = (cause as NodeJS.ErrnoException).code;
    throw new Error(
      `書き込み済みですが、保存先の永続化を確認できませんでした（${code ?? String(cause)}）。ファイルを開き直して内容を確認してください。`,
      { cause },
    );
  }
}

export async function confirmRenameDurability(file: string) {
  if (process.platform !== "linux") return;
  const parent = await open(
    dirname(file),
    constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW,
  );
  try {
    await syncDirectory(parent);
  } finally {
    await parent.close();
  }
}

function changedBeforeSave() {
  return Error(
    "ファイルが外部で変更されました。編集内容をコピーして開き直し、変更を確認してください。",
  );
}

async function replaceFile(
  cwd: string,
  path: string,
  expected: string,
  bytes: Buffer,
  file: string,
  temporaryPath: string,
  original: Stats,
  checks: SaveChecks,
  verifyParent: () => Promise<void>,
) {
  const temporary = await open(temporaryPath, "wx", 0o600);
  let created: Stats | undefined;
  let committed = false;
  try {
    let prepared: Stats;
    try {
      created = await temporary.stat();
      checks.created?.(created);
      await temporary.writeFile(bytes);
      await temporary.chmod(original.mode & 0o777);
      prepared = await temporary.stat();
      await temporary.sync();
    } finally {
      await temporary.close();
    }
    checks.prepared?.(prepared);
    await checks.verify?.();
    await verifyParent();
    // Recheck both names after the content comparison, including permissions.
    // These checks narrow the race with external writers, not an atomic CAS.
    const currentText = await read(cwd, path);
    const [current, staged] = await Promise.all([
      lstat(file),
      lstat(temporaryPath),
    ]);
    if (currentText !== expected || !sameVersion(current, original))
      throw changedBeforeSave();
    if (!sameVersion(staged, prepared))
      throw new Error(
        "一時ファイルが外部で変更されたため、保存を中止しました。",
      );
    checks.beforeRename?.();
    await rename(temporaryPath, file);
    committed = true;
    if (checks.renamed) {
      const saved = await lstat(file);
      if (
        saved.nlink !== 1 ||
        renamedFileIdentity(saved) !== renamedFileIdentity(prepared)
      )
        throw changedBeforeSave();
      checks.renamed(saved);
    }
  } finally {
    if (!committed && created) {
      const remaining = await lstat(temporaryPath).catch(
        (error: NodeJS.ErrnoException) => {
          if (error.code !== "ENOENT") throw error;
        },
      );
      if (remaining && sameInode(remaining, created))
        await rm(temporaryPath, { force: true });
    }
  }
}
