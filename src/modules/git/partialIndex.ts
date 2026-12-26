import { constants } from "node:fs";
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
import { revision } from "./validation.ts";

// Git and Grove both use the checkout's index.lock. The helper builds a new
// index on a private copy, retaining unrelated staged changes and index flags.
export async function withIndexLock<T>(
  cwd: string,
  operation: (context: {
    writeBlob: (value: string) => Promise<string>;
    stage: (
      mode: string,
      blob: string,
      path: string,
      verify: () => Promise<void>,
    ) => Promise<void>;
  }) => Promise<T>,
) {
  const index = await gitText(cwd, [
    "rev-parse",
    "--path-format=absolute",
    "--git-path",
    "index",
  ]);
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
    try {
      return await operation({
        async writeBlob(value) {
          const file = join(temp, "content");
          await writeFile(file, value, { mode: 0o600 });
          return revision(
            await gitText(cwd, [
              "hash-object",
              "-w",
              "--no-filters",
              "--",
              file,
            ]),
          );
        },
        async stage(mode, blob, path, verify) {
          const copy = join(temp, "index");
          await copyFile(index, copy);
          // Keep Git’s racy-clean check for same-size edits in unrelated files.
          await utimes(copy, current.mtime, current.mtime);
          await git(
            cwd,
            ["update-index", "--cacheinfo", mode, blob, path],
            copy,
          );
          await handle.writeFile(await readFile(copy));
          await handle.sync();
          if (!(await ownsLock())) throw Error("Git のロックが変わりました。");
          const parent =
            process.platform === "linux"
              ? await open(
                  dirname(index),
                  constants.O_RDONLY |
                    constants.O_DIRECTORY |
                    constants.O_NOFOLLOW,
                )
              : undefined;
          try {
            await verify();
            if (!(await ownsLock()))
              throw Error("Git のロックが変わりました。");
            await rename(lock, index);
            // The lock name is free again even if the directory sync fails.
            installed = true;
            await parent?.sync();
          } catch (cause) {
            if (!installed) throw cause;
            const code = (cause as NodeJS.ErrnoException).code;
            throw new Error(
              `Git インデックスは書き込み済みですが、永続化を確認できませんでした（${code ?? String(cause)}）。ステージの内容を再確認してください。`,
              { cause },
            );
          } finally {
            await parent?.close();
          }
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
