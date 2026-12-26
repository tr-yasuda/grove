import { assertOwner } from "./worktrees.ts";
import { randomUUID } from "node:crypto";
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
import { dirname, join, resolve } from "node:path";
import { withWorktreeLock } from "./serialize.ts";
import { validatePath, text, assertEditorSize } from "./validation.ts";

export async function checked(cwd: string, path: string) {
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
  assertEditorSize(stat.size);
  return { file, stat };
}

function sameInode(current: Stats, original: Stats) {
  return current.dev === original.dev && current.ino === original.ino;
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

export async function readBytes(cwd: string, path: string) {
  return readCheckedBytes(await checked(cwd, path));
}

export async function readCheckedBytes({
  file,
  stat,
}: Awaited<ReturnType<typeof checked>>) {
  const fd = await openForRead(file);
  const changed = () =>
    Error("ファイルが読み込み中に変更されました。開き直してください。");
  const verify = async () => {
    if (!sameVersion(await fd.stat(), stat)) throw changed();
  };
  try {
    await verify();
    const bytes = await readExactBytes(fd, stat.size, changed);
    await verify();
    return bytes;
  } finally {
    await fd.close();
  }
}

export async function read(cwd: string, path: string) {
  return text(await readBytes(cwd, path));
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

export async function saveUnderLock(
  cwd: string,
  path: string,
  expected: string,
  value: string,
  beforeRename?: () => void,
) {
  const { file, stat } = await checked(cwd, path);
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
  try {
    await replaceFile(cwd, path, expected, bytes, file, stat, beforeRename);
    if (parent) await syncDirectory(parent);
  } finally {
    await parent?.close();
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

async function replaceFile(
  cwd: string,
  path: string,
  expected: string,
  bytes: Buffer,
  file: string,
  original: Stats,
  beforeRename?: () => void,
) {
  const temporaryPath = join(dirname(file), `.ade-${randomUUID()}`);
  const temporary = await open(temporaryPath, "wx", 0o600);
  let created: Stats | undefined;
  let committed = false;
  try {
    let prepared: Stats;
    try {
      created = await temporary.stat();
      await temporary.writeFile(bytes);
      await temporary.chmod(original.mode & 0o777);
      prepared = await temporary.stat();
      await temporary.sync();
    } finally {
      await temporary.close();
    }
    // Recheck both names after the content comparison, including permissions.
    // These checks narrow the race with external writers, not an atomic CAS.
    const currentText = await read(cwd, path);
    const [current, staged] = await Promise.all([
      lstat(file),
      lstat(temporaryPath),
    ]);
    if (currentText !== expected || !sameVersion(current, original)) {
      throw new Error(
        "ファイルが外部で変更されました。編集内容をコピーして開き直し、変更を確認してください。",
      );
    }
    if (!sameVersion(staged, prepared))
      throw new Error(
        "一時ファイルが外部で変更されたため、保存を中止しました。",
      );
    beforeRename?.();
    await rename(temporaryPath, file);
    committed = true;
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
