import { lstat } from "node:fs/promises";
import { join } from "node:path";
import { withWorktreeDirectory } from "../git/worktreeDirectory.ts";
import { scanFlywayLocation } from "./scan.ts";
import { flywaySqlName, type FlywaySqlRequest } from "./names.ts";

export type FlywaySqlResult =
  | { status: "ready"; path: string; directory: string }
  | { status: "created" | "uncertain"; path: string }
  | { status: "createdWithConflict"; path: string; conflict: string }
  | { status: "duplicate" | "linked"; path: string }
  | { status: "invalid" | "folderChanged" | "unavailable" | "tooBroad" };

export async function flywaySqlFile(
  cwd: string,
  request: FlywaySqlRequest,
  confirmation?: { directory: string; writable: () => boolean },
): Promise<FlywaySqlResult> {
  const plan = flywaySqlName(request);
  if (!plan) return { status: "invalid" };
  const { filename, conflictsWith } = plan;
  const path = join(request.folder, filename);
  return withWorktreeDirectory(cwd, request.folder, async (directory) => {
    if (confirmation && directory.identity !== confirmation.directory)
      return { status: "folderChanged" };
    const target = join(directory.path, filename);
    try {
      await lstat(target);
      return { status: "duplicate", path };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
    const scan = await scanFlywayLocation(
      cwd,
      request.folder,
      directory.path,
      conflictsWith,
    );
    if (scan) return scan;
    if (!confirmation)
      return { status: "ready", path, directory: directory.identity };
    if (!confirmation.writable()) return { status: "unavailable" };
    const created = await directory.createEmptyFile(
      filename,
      confirmation.writable,
    );
    if (created.status === "folderChanged" || created.status === "unavailable")
      return { status: created.status };
    if (created.status !== "created") return { status: created.status, path };
    try {
      const after = await scanFlywayLocation(
        cwd,
        request.folder,
        directory.path,
        conflictsWith,
        path,
      );
      if (!(await created.atDestination()))
        return { status: "uncertain", path };
      if (after?.status === "duplicate")
        return { status: "createdWithConflict", path, conflict: after.path };
      return { status: after ? "uncertain" : "created", path };
    } catch {
      return { status: "uncertain", path };
    }
  });
}
