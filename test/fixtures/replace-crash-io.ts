import { constants } from "node:fs";
import {
  mkdir as makeDirectory,
  open as openFile,
  rename as renameFile,
} from "node:fs/promises";
import { basename } from "node:path";

export * from "node:fs/promises";

export async function rename(...[from, to]: Parameters<typeof renameFile>) {
  const selected =
    basename(String(to)) === process.env.GROVE_REPLACEMENT_FAULT_FILE;
  if (selected && process.env.GROVE_REPLACEMENT_FAULT_MODE === "before")
    process.kill(process.pid, "SIGKILL");
  await renameFile(from, to);
  if (selected && process.env.GROVE_REPLACEMENT_FAULT_MODE === "after")
    process.kill(process.pid, "SIGKILL");
}

export async function mkdir(...args: Parameters<typeof makeDirectory>) {
  const directory = await makeDirectory(...args);
  if (
    process.env.GROVE_REPLACEMENT_FAULT_MODE === "restore-mkdir" &&
    basename(String(args[0])).startsWith(".grove-replace-")
  )
    process.kill(process.pid, "SIGKILL");
  return directory;
}

export async function open(...args: Parameters<typeof openFile>) {
  const descriptor = await openFile(...args);
  const [path, flags] = args;
  if (
    process.env.GROVE_REPLACEMENT_FAULT_MODE === "restore-open" &&
    flags === "wx" &&
    basename(String(path)).endsWith("-restored")
  )
    process.kill(process.pid, "SIGKILL");
  if (
    process.env.GROVE_REPLACEMENT_FAULT_MODE === "sync" &&
    typeof flags === "number" &&
    (flags & constants.O_DIRECTORY) !== 0 &&
    path === process.env.GROVE_REPLACEMENT_FAULT_DIRECTORY
  ) {
    descriptor.sync = async () => {
      throw Object.assign(new Error("Simulated EIO"), { code: "EIO" });
    };
  }
  return descriptor;
}
