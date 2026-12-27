import { pathFields } from "./pathFields.ts";

export type RawDiffFile = {
  path: string;
  oldPath: string;
  status: string;
  unsupportedLabel?: string;
  modeChange?: { before: string; after: string };
};

export type RawDiffEntry = {
  file: RawDiffFile;
  metadata: string;
  beforeMode: string;
  afterMode: string;
  beforeOid: string;
  afterOid: string;
};

export function* rawDiffEntries(output: Buffer): Generator<RawDiffEntry> {
  const parts = pathFields(output);

  for (let index = 0; index < parts.length;) {
    const metadata = parts[index++];
    const header =
      typeof metadata === "string" &&
      /^:([0-7]{6}) ([0-7]{6}) ([0-9a-f]+) ([0-9a-f]+) ([A-Z])[0-9]*$/.exec(
        metadata,
      );
    if (!header) throw Error("Git の差分ヘッダーが無効です。");
    const [, beforeMode, afterMode, beforeOid, afterOid, status] = header;
    const oldPath = parts[index++];
    const hasTwoPaths = status === "R" || status === "C";
    const path = hasTwoPaths ? parts[index++] : oldPath;
    if (!oldPath || !path) throw Error("Git の差分にパスがありません。");

    const file: RawDiffFile = { status, path: "", oldPath: "" };
    if (typeof path === "string" && typeof oldPath === "string") {
      file.path = path;
      file.oldPath = oldPath;
      if (beforeMode !== afterMode && status !== "A" && status !== "D") {
        file.modeChange = { before: beforeMode, after: afterMode };
      }
    } else {
      const before =
        typeof oldPath === "string" ? JSON.stringify(oldPath) : oldPath.escaped;
      const after =
        typeof path === "string" ? JSON.stringify(path) : path.escaped;
      file.unsupportedLabel = hasTwoPaths ? `${before} → ${after}` : after;
    }
    yield {
      file,
      metadata: header[0],
      beforeMode,
      afterMode,
      beforeOid,
      afterOid,
    };
  }
}
