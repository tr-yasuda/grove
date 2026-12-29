import { constants, lstatSync, rmdirSync } from "node:fs";
import { lstat, mkdtemp, open, readdir, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileBirthIdentity } from "../git/files.ts";

export type QuarkusHome = { path: string; identity: string };

export async function createQuarkusHome(): Promise<QuarkusHome> {
  const path = await mkdtemp(join(await realpath(tmpdir()), "grove-quarkus-"));
  return { path, identity: fileBirthIdentity(await lstat(path)) };
}

export async function removeQuarkusHome(home: QuarkusHome) {
  try {
    const owner = await open(
      home.path,
      constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW,
    );
    try {
      if (fileBirthIdentity(await owner.stat()) !== home.identity) return false;
      // Recursive deletion follows the directory we opened, even if its name moves.
      const pinned = `/proc/self/fd/${owner.fd}`;
      const entries = await readdir(pinned);
      if (fileBirthIdentity(lstatSync(home.path)) !== home.identity)
        return false;
      for (const entry of entries)
        await rm(join(pinned, entry), { recursive: true, force: true });
      if (fileBirthIdentity(lstatSync(home.path)) !== home.identity)
        return false;
      rmdirSync(home.path);
      return true;
    } finally {
      await owner.close();
    }
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "ENOENT";
  }
}
