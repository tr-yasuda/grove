import { opendir, realpath } from "node:fs/promises";
import { basename, dirname, resolve } from "node:path";
import type {
  ComparisonMode,
  FolderApi,
} from "../modules/folderComparison/contract.ts";
import { scanFolders } from "../modules/folderComparison/scan.ts";
import { withWorktreeDirectory } from "../modules/git/worktreeDirectory.ts";

const unavailable = () => Error("比較するフォルダーを選び直してください。");

// OS の選択画面では不正なバイト列と本物の U+FFFD が同じパス文字列になり得る。
async function checkFolderNames(path: string, signal: AbortSignal) {
  for (
    let current = path;
    current !== dirname(current) && current.includes("\uFFFD");
    current = dirname(current)
  ) {
    const name = basename(current);
    if (!name.includes("\uFFFD")) continue;
    const exact = Buffer.from(name);
    const directory = await opendir(dirname(current), { encoding: "latin1" });
    for await (const entry of directory) {
      signal.throwIfAborted();
      const raw = Buffer.from(entry.name, "latin1");
      if (!raw.equals(exact) && raw.toString("utf8") === name)
        throw unavailable();
    }
  }
}

async function root(path: string, signal: AbortSignal) {
  signal.throwIfAborted();
  const absolute = resolve(path);
  const canonical = await realpath(path);
  if (canonical.split("/").some((part) => part.toLowerCase() === ".git"))
    throw unavailable();
  const alias =
    process.platform === "darwin" &&
    /^\/(?:tmp|var|etc)(?:\/|$)/u.test(absolute) &&
    canonical === "/private" + absolute;
  if (canonical !== absolute && !alias) throw unavailable();
  await checkFolderNames(canonical, signal);
  const identity = await withWorktreeDirectory(
    canonical,
    ".",
    async (dir) => dir.identity,
  );
  return { path: canonical, identity };
}
type Root = Awaited<ReturnType<typeof root>>;
type Comparison = {
  session: string;
  controller: AbortController;
  roots?: [Root, Root];
  scan?: Awaited<ReturnType<typeof scanFolders>>;
  pending?: Promise<void>;
  latest?: symbol;
};

export function folderComparison(
  pick: (side: "left" | "right") => Promise<string | undefined>,
) {
  let active: Comparison | undefined;
  let selecting: Comparison | undefined;
  function reset() {
    selecting?.controller.abort();
    selecting = undefined;
    active?.controller.abort();
    active = undefined;
  }
  function current(session: string) {
    if (!active || active.session !== session) throw unavailable();
    return active;
  }
  async function checked<T>(
    comparison: Comparison,
    operation: (left: string, right: string) => Promise<T>,
  ) {
    if (!comparison.roots) throw unavailable();
    const [left, right] = comparison.roots;
    async function verify() {
      for (const dir of [left, right]) {
        if (
          (await root(dir.path, comparison.controller.signal)).identity !==
          dir.identity
        )
          throw unavailable();
      }
      comparison.controller.signal.throwIfAborted();
    }
    const request = Symbol();
    comparison.latest = request;
    const pending = (comparison.pending ?? Promise.resolve()).then(async () => {
      if (request !== comparison.latest) throw unavailable();
      await verify();
      const value = await operation(left.path, right.path);
      await verify();
      if (request !== comparison.latest) throw unavailable();
      return value;
    });
    comparison.pending = pending.then(
      () => undefined,
      () => undefined,
    );
    return pending;
  }
  async function scan(comparison: Comparison, mode: ComparisonMode) {
    comparison.scan = undefined;
    const snapshot = await checked(comparison, (left, right) =>
      scanFolders(left, right, mode, comparison.controller.signal),
    );
    comparison.scan = snapshot;
    return snapshot.result;
  }
  const api: FolderApi = {
    async chooseComparisonFolders(session) {
      selecting?.controller.abort();
      const comparison: Comparison = {
        session,
        controller: new AbortController(),
      };
      selecting = comparison;
      try {
        const first = await pick("left");
        if (!first || selecting !== comparison) return;
        const left = await root(first, comparison.controller.signal);
        if (selecting !== comparison) return;
        const second = await pick("right");
        if (!second || selecting !== comparison) return;
        const right = await root(second, comparison.controller.signal);
        if (left.identity === right.identity) throw unavailable();
        comparison.roots = [left, right];
        const result = await scan(comparison, "bytes");
        if (selecting !== comparison) return;
        active?.controller.abort();
        active = comparison;
        return result;
      } finally {
        if (selecting === comparison) selecting = undefined;
      }
    },
    async refreshComparisonFolders(session, mode) {
      return scan(current(session), mode);
    },
    async readFolderDifference(session, revision, id) {
      const comparison = current(session);
      const snapshot = comparison.scan;
      if (!snapshot || snapshot.result.revision !== revision)
        throw unavailable();
      return checked(comparison, () => snapshot.read(id));
    },
    closeFolderComparison(session) {
      if (active?.session === session) {
        active.controller.abort();
        active = undefined;
      }
      if (selecting?.session === session) {
        selecting.controller.abort();
        selecting = undefined;
      }
    },
  };
  return { api, reset };
}
