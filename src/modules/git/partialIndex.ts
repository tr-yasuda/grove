import { constants, lstatSync, renameSync, type Stats } from "node:fs";
import {
  copyFile,
  lstat,
  mkdtemp,
  open,
  readFile,
  rename,
  rm,
  utimes,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { git, gitText } from "./cli.ts";
import {
  confirmRenameDurability,
  fileBirthIdentity,
  fileIdentity,
  renamedFileIdentity,
} from "./files.ts";
import { revision } from "./validation.ts";

async function indexPath(cwd: string) {
  return gitText(cwd, [
    "rev-parse",
    "--path-format=absolute",
    "--git-path",
    "index",
  ]);
}

function installedIdentity(stat: Stats) {
  return fileBirthIdentity(stat) + renamedFileIdentity(stat);
}

export async function installedIndexIdentity(cwd: string) {
  return installedIdentity(await lstat(await indexPath(cwd)));
}

export async function confirmIndexDurability(cwd: string) {
  await confirmRenameDurability(await indexPath(cwd));
}

export class InstalledIndexDurabilityError extends Error {}

export type IndexLock = {
  writeBlob: (value: string) => Promise<string>;
  stage: (
    mode: string,
    blob: string,
    path: string,
    verify: (preparedIndex: string) => Promise<void>,
  ) => Promise<void>;
  remove: (
    path: string,
    verify: (preparedIndex: string) => Promise<void>,
  ) => Promise<void>;
  indexIdentity: () => Promise<string>;
  confirmDurability: () => Promise<void>;
};

// Git and Grove both use the checkout's index.lock. The helper builds a new
// index on a private copy, retaining unrelated staged changes and index flags.
export async function withIndexLock<T>(
  cwd: string,
  operation: (context: IndexLock) => Promise<T>,
  beforeInstall?: () => void,
) {
  const index = await indexPath(cwd);
  const current = await lstat(index);
  if (!current.isFile() || current.nlink !== 1)
    throw Error("Git インデックスを確認できません。");
  const lock = index + ".lock";
  const temp = await mkdtemp(join(tmpdir(), "grove-partial-"));
  try {
    const handle = await open(lock, "wx", current.mode & 0o777);
    const created = await handle.stat();
    let installed = false;
    async function ownsLock() {
      const entry = await lstat(lock);
      return (
        entry.dev === created.dev &&
        entry.ino === created.ino &&
        entry.nlink === 1
      );
    }
    async function install(
      args: string[],
      verify: (preparedIndex: string) => Promise<void>,
    ) {
      const copy = join(temp, "index");
      const source = await lstat(index);
      if (!source.isFile() || source.nlink !== 1)
        throw Error("Git インデックスを確認できません。");
      await copyFile(index, copy);
      // Keep Git’s racy-clean check for same-size edits in unrelated files.
      await utimes(copy, source.mtime, source.mtime);
      // The private copy shares split-index files with the live index. Git
      // must keep the live index's backing file until the replacement is installed.
      await git(
        cwd,
        [
          "-c",
          "core.fsmonitor=false",
          "-c",
          "core.hooksPath=/dev/null",
          "-c",
          "core.ignoreStat=false",
          "-c",
          "splitIndex.sharedIndexExpire=never",
          "-c",
          "core.fsync=index",
          "-c",
          "core.fsyncMethod=fsync",
          "update-index",
          ...args,
        ],
        copy,
      );
      const sharedIndex = await gitText(
        cwd,
        ["rev-parse", "--shared-index-path"],
        copy,
      );
      await handle.writeFile(await readFile(copy));
      await handle.sync();
      if (!(await ownsLock())) throw Error("Git のロックが変わりました。");
      const parent =
        process.platform === "linux"
          ? await open(
              dirname(index),
              constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW,
            )
          : undefined;
      try {
        if (sharedIndex) await parent?.sync();
        await verify(installedIdentity(await handle.stat()));
        if (!(await ownsLock())) throw Error("Git のロックが変わりました。");
        if (fileIdentity(lstatSync(index)) !== fileIdentity(source))
          throw Error(
            "Git インデックスが変わりました。差分を確認し直してください。",
          );
        if (beforeInstall) {
          // Session state changes in the same process. Do not yield between
          // rechecking that state and installing the index entry.
          beforeInstall();
          renameSync(lock, index);
        } else await rename(lock, index);
        // The lock name is free again even if the directory sync fails.
        installed = true;
        await parent?.sync();
      } catch (cause) {
        if (!installed) throw cause;
        const code = (cause as NodeJS.ErrnoException).code;
        throw new InstalledIndexDurabilityError(
          `Git インデックスは書き込み済みですが、永続化を確認できませんでした（${code ?? String(cause)}）。ステージの内容を再確認してください。`,
          { cause },
        );
      } finally {
        await parent?.close();
      }
    }
    try {
      return await operation({
        async writeBlob(value) {
          const file = join(temp, "content");
          await writeFile(file, value, { mode: 0o600 });
          return revision(
            await gitText(cwd, [
              "-c",
              "core.fsync=loose-object",
              "-c",
              "core.fsyncMethod=fsync",
              "hash-object",
              "-w",
              "--no-filters",
              "--",
              file,
            ]),
          );
        },
        stage(mode, blob, path, verify) {
          return install(["--add", "--cacheinfo", mode, blob, path], verify);
        },
        remove(path, verify) {
          return install(["--force-remove", "--", path], verify);
        },
        async indexIdentity() {
          return fileIdentity(await lstat(index));
        },
        confirmDurability() {
          return confirmRenameDurability(index);
        },
      });
    } finally {
      try {
        if (!installed && (await ownsLock())) await rm(lock);
      } finally {
        await handle.close();
      }
    }
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
}
