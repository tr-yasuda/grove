import { isAbsolute, resolve } from "node:path";
import { assertEditorSize } from "../modules/git/validation.ts";
import { lstat, realpath } from "node:fs/promises";
import {
  fileIdentity,
  openForRead,
  sameVersion,
} from "../modules/git/files.ts";

// Chromium は /proc/uptime のような仮想ファイルでも size と読み取り結果を共に 0 とする。
export async function selectedBinaryVersion(path: unknown, size: unknown) {
  if (
    typeof path !== "string" ||
    !isAbsolute(path) ||
    path !== resolve(path) ||
    typeof size !== "number" ||
    !Number.isSafeInteger(size) ||
    size < 0
  )
    return undefined;
  try {
    const canonical = await realpath(path);
    const alias =
      process.platform === "darwin" &&
      /^\/(?:tmp|var|etc)\//u.test(path) &&
      canonical === "/private" + path;
    if (canonical !== path && !alias) return undefined;
    const stat = await lstat(canonical);
    if (!stat.isFile() || stat.nlink !== 1 || stat.size !== size)
      return undefined;
    assertEditorSize(size);
    const handle = await openForRead(canonical);
    try {
      if (!sameVersion(await handle.stat(), stat)) return undefined;
      if ((await handle.read(Buffer.alloc(1), 0, 1, size)).bytesRead !== 0)
        return undefined;
      return sameVersion(await handle.stat(), stat) &&
        sameVersion(await lstat(canonical), stat) &&
        (await realpath(path)) === canonical
        ? fileIdentity(stat)
        : undefined;
    } finally {
      await handle.close();
    }
  } catch {
    return undefined;
  }
}
