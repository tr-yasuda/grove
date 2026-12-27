import { constants, lstatSync, type BigIntStats } from "node:fs";
import { open, realpath, type FileHandle } from "node:fs/promises";
import { basename, join } from "node:path";
import { readCheckedBytes, sameVersion } from "../git/files.ts";
import { MAX_COMPARISON_PNG_BYTES } from "../../persistence/comparisonScreenshots.ts";
import type { ScreenshotCapture } from "./comparisonScreenshot.ts";
import { validateScreenshotPng } from "./validateScreenshotPng.ts";

function inspectPngPath(cwd: string, path: string) {
  const components = path.split("/");
  let file = cwd;
  for (const [index, component] of components.entries()) {
    file = join(file, component);
    const stat = lstatSync(file, { throwIfNoEntry: false });
    if (!stat) return { status: "missing" } as const;
    if (index === components.length - 1) {
      if (!stat.isFile() || stat.nlink !== 1)
        return { status: "unsafe" } as const;
      return { status: "file", file, stat } as const;
    }
    if (!stat.isDirectory()) return { status: "unsafe" } as const;
  }
  return { status: "unsafe" } as const;
}

export function screenshotDestinationProblem(cwd: string, path: string) {
  try {
    const existing = inspectPngPath(cwd, path);
    if (existing.status === "file") return "exists";
    if (existing.status === "unsafe") return "unsafe";
  } catch {
    return "unsafe";
  }
}

// O_NOFOLLOW on the PNG alone does not protect workspace subdirectories from replacement.
async function pinLinuxPngParent(
  cwd: string,
  path: string,
  verifyRoot: (directory: BigIntStats) => void,
) {
  const flags =
    constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW;
  let directory = await open(cwd, flags);
  try {
    verifyRoot(await directory.stat({ bigint: true }));
    for (const component of path.split("/").slice(0, -1)) {
      const previous = directory;
      directory = await open(
        `/proc/self/fd/${previous.fd}/${component}`,
        flags,
      );
      await previous.close();
    }
    return directory;
  } catch (error) {
    await directory.close();
    throw error;
  }
}

export async function captureComparisonScreenshot(
  cwd: string,
  path: string,
  verifyRoot: (directory: BigIntStats) => void,
): Promise<ScreenshotCapture> {
  let directory: FileHandle | undefined;
  try {
    const output = inspectPngPath(cwd, path);
    if (output.status !== "file") return { status: output.status };
    if (output.stat.size > MAX_COMPARISON_PNG_BYTES)
      return { status: "tooLarge" };
    if (process.platform === "linux")
      directory = await pinLinuxPngParent(cwd, path, verifyRoot);
    const file = directory
      ? `/proc/self/fd/${directory.fd}/${basename(path)}`
      : output.file;
    if ((await realpath(file)) !== output.file) return { status: "changed" };
    const png = await readCheckedBytes({ file, stat: output.stat });
    const current = inspectPngPath(cwd, path);
    if (
      current.status !== "file" ||
      !sameVersion(current.stat, output.stat) ||
      (await realpath(current.file)) !== current.file
    )
      return { status: "changed" };
    return await validateScreenshotPng(png);
  } catch {
    return { status: "changed" };
  } finally {
    await directory?.close();
  }
}
