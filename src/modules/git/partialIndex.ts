import {
  copyFile,
  lstat,
  mkdtemp,
  open,
  readFile,
  rename,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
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
          await git(
            cwd,
            ["update-index", "--cacheinfo", mode, blob, path],
            copy,
          );
          await handle.writeFile(await readFile(copy));
          await handle.sync();
          if (!(await ownsLock())) throw Error("Git のロックが変わりました。");
          await verify();
          if (!(await ownsLock())) throw Error("Git のロックが変わりました。");
          await rename(lock, index);
          installed = true;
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
