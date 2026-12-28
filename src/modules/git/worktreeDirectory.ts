import { constants } from "node:fs";
import { lstat, open, realpath, type FileHandle } from "node:fs/promises";
import { join, resolve } from "node:path";
import { validatePath } from "./validation.ts";

const directoryFlags =
  constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW;

// Darwin's open(2) rejects symlinks in all components with O_NOFOLLOW_ANY.
// Node exposes only O_NOFOLLOW, which protects the final component.
const DARWIN_O_NOFOLLOW_ANY = 0x20000000;

const fdPath = (directory: FileHandle) => `/proc/self/fd/${directory.fd}`;

// Pin each component on Linux so a concurrent link replacement cannot redirect
// writes through an ancestor.
async function pinLinuxDirectory(cwd: string, folder: string) {
  let directory = await open(cwd, directoryFlags);
  try {
    for (const component of folder === "." ? [] : folder.split("/")) {
      const parent = directory;
      directory = await open(join(fdPath(parent), component), directoryFlags);
      await parent.close();
    }
    return directory;
  } catch (error) {
    await directory.close();
    throw error;
  }
}

type Creation =
  | { status: "created"; atDestination: () => Promise<boolean> }
  | { status: "duplicate" | "folderChanged" | "uncertain" | "unavailable" };

export async function withWorktreeDirectory<T>(
  cwd: string,
  folder: string,
  operation: (directory: {
    path: string;
    identity: string;
    openRegularFile: (filename: string) => Promise<FileHandle>;
    createEmptyFile: (
      filename: string,
      writable: () => boolean,
    ) => Promise<Creation>;
  }) => Promise<T>,
) {
  if (folder !== ".") validatePath(folder);
  const root = resolve(cwd);
  const expected = resolve(root, folder);
  const unavailable = () =>
    Error("作業ツリー内の実在するフォルダーを指定してください。");
  if (
    (await realpath(root)) !== root ||
    (await realpath(expected)) !== expected
  )
    throw unavailable();
  const directory =
    process.platform === "linux"
      ? await pinLinuxDirectory(root, folder)
      : undefined;
  const path = directory ? fdPath(directory) : expected;
  try {
    const opened = directory
      ? await directory.stat({ bigint: true })
      : await lstat(expected, { bigint: true });
    const atExpectedPath = async () => {
      const current = await lstat(expected, { bigint: true });
      return (
        current.isDirectory() &&
        opened.dev === current.dev &&
        opened.ino === current.ino &&
        (await realpath(path)) === expected
      );
    };
    if (!(await atExpectedPath())) throw unavailable();
    return await operation({
      path,
      identity: `${opened.dev}:${opened.ino}:${opened.birthtimeNs}`,
      async openRegularFile(filename) {
        validatePath(filename);
        if (filename.includes("/") || !(await atExpectedPath()))
          throw unavailable();
        const noFollow = directory
          ? constants.O_NOFOLLOW
          : DARWIN_O_NOFOLLOW_ANY;
        if (!directory && process.platform !== "darwin") throw unavailable();
        const file = await open(
          join(path, filename),
          constants.O_RDONLY | constants.O_NONBLOCK | noFollow,
        );
        try {
          const stat = await file.stat();
          if (!stat.isFile() || stat.nlink !== 1) throw unavailable();
          return file;
        } catch (error) {
          await file.close();
          throw error;
        }
      },
      async createEmptyFile(filename, writable) {
        validatePath(filename);
        if (filename.includes("/")) throw unavailable();
        const noFollow = directory
          ? constants.O_NOFOLLOW
          : DARWIN_O_NOFOLLOW_ANY;
        if (!directory && process.platform !== "darwin") throw unavailable();
        if (!(await atExpectedPath())) return { status: "folderChanged" };
        const target = join(path, filename);
        const flags =
          constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | noFollow;
        if (!writable()) return { status: "unavailable" };
        const file = await open(target, flags).catch(
          (error: NodeJS.ErrnoException) => {
            if (error.code !== "EEXIST") throw error;
          },
        );
        if (!file) return { status: "duplicate" };
        try {
          // After open() succeeds a concurrent rename can move the new file.
          // Do not retry or delete anything when its destination is uncertain.
          const created = await file.stat({ bigint: true });
          const atDestination = async () => {
            if (!(await atExpectedPath())) return false;
            const current = await lstat(join(expected, filename), {
              bigint: true,
            });
            return (
              current.isFile() &&
              current.nlink === 1n &&
              current.dev === created.dev &&
              current.ino === created.ino
            );
          };
          return (await atDestination())
            ? { status: "created", atDestination }
            : { status: "uncertain" };
        } catch {
          return { status: "uncertain" };
        } finally {
          await file.close();
        }
      },
    });
  } finally {
    await directory?.close();
  }
}
