import { open, unlink } from "node:fs/promises";
import { checkedRegularFile, openForRead, sameVersion } from "../git/files.ts";

const MAX_JFR_BYTES = 64 * 1024 * 1024;
const COPY_BUFFER_BYTES = 1024 * 1024;
const JFR_MAGIC = Buffer.from("FLR\0");

export async function copyRecording(
  cwd: string,
  path: string,
  destination: string,
  signal: AbortSignal,
) {
  const original = await checkedRegularFile(cwd, path).catch(() => undefined);
  if (!original) return { kind: "changed" } as const;
  if (original.stat.size > MAX_JFR_BYTES) return { kind: "sizeLimit" } as const;
  if (original.stat.size < JFR_MAGIC.length)
    return { kind: "invalid" } as const;
  const recording = await openForRead(original.file).catch(() => undefined);
  if (!recording) return { kind: "changed" } as const;
  try {
    if (!sameVersion(await recording.stat(), original.stat))
      return { kind: "changed" } as const;
    const copy = await open(destination, "wx+", 0o600);
    let complete = false;
    try {
      // Keep only an open descriptor before reading any JFR bytes, so an
      // ungraceful exit cannot leave recording contents at a temporary path.
      await unlink(destination);
      const buffer = Buffer.allocUnsafe(COPY_BUFFER_BYTES);
      let offset = 0;
      while (offset < original.stat.size) {
        signal.throwIfAborted();
        const length = Math.min(buffer.length, original.stat.size - offset);
        const { bytesRead } = await recording.read(buffer, 0, length, offset);
        if (!bytesRead) return { kind: "changed" } as const;
        if (
          offset === 0 &&
          (bytesRead < JFR_MAGIC.length ||
            !buffer.subarray(0, JFR_MAGIC.length).equals(JFR_MAGIC))
        )
          return { kind: "invalid" } as const;
        let written = 0;
        while (written < bytesRead) {
          const { bytesWritten } = await copy.write(
            buffer,
            written,
            bytesRead - written,
            offset + written,
          );
          if (!bytesWritten) throw Error("JFR copy could not be written");
          written += bytesWritten;
        }
        offset += bytesRead;
      }
      const current = await checkedRegularFile(cwd, path).catch(
        () => undefined,
      );
      if (
        !current ||
        !sameVersion(await recording.stat(), original.stat) ||
        !sameVersion(current.stat, original.stat)
      )
        return { kind: "changed" } as const;
      complete = true;
      return { kind: "copied", descriptor: copy } as const;
    } finally {
      if (!complete) await copy.close();
    }
  } finally {
    await recording.close();
  }
}
