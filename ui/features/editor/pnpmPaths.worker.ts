import { pnpmPaths, readPnpmLockfile } from "./pnpmLockfile.ts";
import type { PnpmPathsReply, PnpmPathsRequest } from "./pnpmPathsProtocol.ts";

let loaded: ReturnType<typeof readPnpmLockfile> | undefined;

self.onmessage = ({ data }: MessageEvent<PnpmPathsRequest>) => {
  if (data.type === "load") {
    loaded = readPnpmLockfile(data.text);
    const reply: PnpmPathsReply =
      "error" in loaded
        ? { type: "error", error: loaded.error }
        : { type: "projects", projects: [...loaded.lockfile.importers.keys()] };
    self.postMessage(reply);
    return;
  }

  const result =
    loaded && "lockfile" in loaded
      ? pnpmPaths(loaded.lockfile, data.project, data.packageName)
      : undefined;
  const reply: PnpmPathsReply = result
    ? { type: "paths", result }
    : { type: "error", error: "format" };
  self.postMessage(reply);
};
