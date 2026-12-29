import {
  mkdtemp,
  open,
  rm,
  writeFile,
  type FileHandle,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

export const SCRIPT_SOURCE_FD = 3;

export async function openScriptSnapshot(bytes: Buffer) {
  const directory = await mkdtemp(join(tmpdir(), "grove-script-"));
  const snapshot = join(directory, "script");
  let source: FileHandle | undefined;
  try {
    try {
      await writeFile(snapshot, bytes, { mode: 0o600, flag: "wx" });
      source = await open(snapshot, "r");
    } finally {
      // The interpreter opens the inherited descriptor. Removing the name
      // before spawn keeps the launch independent of later pathname changes.
      await rm(directory, { recursive: true, force: true });
    }
    return source;
  } catch (error) {
    await source?.close();
    throw error;
  }
}
