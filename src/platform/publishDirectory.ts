import { spawn } from "node:child_process";

const PUBLISH_TIMEOUT_MS = 10_000;

// Node's rename() permits replacing an empty directory. Pass the pinned parents
// to renameat2 so publication has no pathname lookup above either directory.
const renameDirectory = `
import ctypes
import errno
import os
import sys

rename = ctypes.CDLL(None, use_errno=True).renameat2
rename.argtypes = (ctypes.c_int, ctypes.c_char_p, ctypes.c_int, ctypes.c_char_p, ctypes.c_uint)
rename.restype = ctypes.c_int
RENAME_NOREPLACE = 1

def move(source, target):
    result = rename(3, os.fsencode(source), 4, os.fsencode(target), RENAME_NOREPLACE)
    return 0 if result == 0 else 10 if ctypes.get_errno() == errno.EEXIST else 1

if sys.argv[1] == "host":
    sys.exit(0)
elif sys.argv[1] == "probe":
    source, target = "probe-source", "probe-target"
    try:
        os.mkdir(source, 0o700, dir_fd=3)
        if move(source, target) != 0:
            sys.exit(1)
        os.mkdir(source, 0o700, dir_fd=3)
        sys.exit(0 if move(source, target) == 10 else 1)
    finally:
        for name in source, target:
            try:
                os.rmdir(name, dir_fd=3)
            except FileNotFoundError:
                pass
else:
    sys.exit(move(*sys.argv[2:]))
`;

function renameWithPinnedParents(
  sourceParentFd: number | "ignore",
  targetParentFd: number | "ignore",
  ...args: string[]
): Promise<number | null> {
  return new Promise((resolve) => {
    const child = spawn(
      "python3",
      ["-I", "-S", "-c", renameDirectory, ...args],
      {
        stdio: ["ignore", "ignore", "ignore", sourceParentFd, targetParentFd],
        signal: AbortSignal.timeout(PUBLISH_TIMEOUT_MS),
      },
    );
    // An abort can occur after the syscall succeeds. The caller verifies
    // which path still names the staged directory after the child closes.
    child.on("error", () => {});
    child.once("close", resolve);
  });
}

export async function canPublishOnLinux() {
  return (
    process.platform === "linux" &&
    (await renameWithPinnedParents("ignore", "ignore", "host")) === 0
  );
}

export async function supportsDirectoryPublication(parentFd: number) {
  return (await renameWithPinnedParents(parentFd, parentFd, "probe")) === 0;
}

export async function publishDirectory(
  sourceParentFd: number,
  targetParentFd: number,
  source: string,
  target: string,
): Promise<"published" | "exists" | "unavailable"> {
  if (
    ![source, target].every(
      (name) =>
        name.length > 0 &&
        name !== "." &&
        name !== ".." &&
        !name.includes("/") &&
        !name.includes("\0"),
    )
  )
    return "unavailable";
  const code = await renameWithPinnedParents(
    sourceParentFd,
    targetParentFd,
    "publish",
    source,
    target,
  );
  return code === 0 ? "published" : code === 10 ? "exists" : "unavailable";
}
