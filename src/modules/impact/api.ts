import type { Store } from "../../store.ts";
import { nulFields } from "../git/cli.ts";
import { changes } from "../git/diff.ts";
import { revision, text, validatePath } from "../git/validation.ts";
import { assertOwner } from "../git/worktrees.ts";
import { analyze } from "./graph.ts";
import { objectReader, withPinnedGit, type ObjectReader } from "./gitView.ts";
import { supported } from "./references.ts";
import { compareSourceCycles } from "./sourceCycles.ts";
import { scanStaticReferences, scriptSource } from "./staticReferences.ts";
import { referenceExcerpt, sourceVersion } from "./sourceLines.ts";

// Bound both tokenization and the batch response for a monorepo. Count every
// skipped source so a partial scan can never be presented as exhaustive.
export const MAX_IMPACT_SOURCE_BYTES = 256 * 1024;
const MAX_SOURCE_BYTES = 6 * 1024 * 1024;
const MAX_FILES = 1024;
type Blob = { path: string; id: string; size: number };
export function selectSources(listing: Buffer) {
  const files = new Set<string>();
  const scriptFiles = new Set<string>();
  const selected: Blob[] = [];
  let sourceCount = 0;
  let bytes = 0;
  for (const record of nulFields(listing)) {
    const match = /^(\d{6}) blob ([a-f0-9]+) +(\d+|BAD)\t/.exec(record);
    if (!match) continue;
    const path = record.slice(match[0].length);
    // An import may target a JSON file or other asset we never parse.
    files.add(path);
    if (
      (match[1] !== "100644" && match[1] !== "100755") ||
      !supported.test(path)
    )
      continue;
    if (match[3] === "BAD")
      throw Error("解析に必要な Git オブジェクトが手元にありません。");
    sourceCount++;
    if (scriptSource.test(path)) scriptFiles.add(path);
    const size = Number(match[3]);
    if (
      size > MAX_IMPACT_SOURCE_BYTES ||
      bytes + size > MAX_SOURCE_BYTES ||
      selected.length >= MAX_FILES
    )
      continue;
    selected.push({ path, size, id: revision(match[2]) });
    bytes += size;
  }
  return { files, scriptFiles, selected, sourceCount };
}

async function scan(read: ObjectReader, tree: string, changed: Set<string>) {
  const listing = await read(["ls-tree", "-rlz", revision(tree)]);
  const { files, scriptFiles, selected, sourceCount } = selectSources(listing);
  const sources = await readSources(read, selected);
  return {
    impact: await analyze(files, sources, changed, sourceCount - sources.size),
    staticReferences: await scanStaticReferences(files, scriptFiles, sources),
  };
}

async function readSources(
  read: ObjectReader,
  selected: Blob[],
  signal?: AbortSignal,
) {
  const sources = new Map<string, string>();
  if (selected.length) {
    const batch = await read(["cat-file", "--batch"], {
      input: selected.map((blob) => blob.id + "\n").join(""),
      signal,
    });
    let offset = 0;
    for (const { id, size, path } of selected) {
      const header = id + " blob " + size + "\n";
      const start = offset + header.length;
      const end = start + size;
      if (
        batch.toString("ascii", offset, start) !== header ||
        batch[end] !== 10
      )
        throw Error("Git のファイル内容を確認できません。");
      offset = end + 1;
      try {
        sources.set(path, text(batch.subarray(start, end)));
      } catch {
        // Binary and malformed UTF-8 data are included in the omission count.
      }
    }
    if (offset !== batch.length) throw Error("Git の応答が不正です。");
  }
  return sources;
}
export function impactApi(store: Store) {
  const active = new Set<string>();
  return async (id: string, base: string, target: string) => {
    if (active.has(id)) throw Error("影響範囲を解析中です。");
    active.add(id);
    try {
      const { cwd, repo } = store.get(id);
      const owner = () => assertOwner(cwd, repo, id.slice(0, 8));
      await owner();
      return await withPinnedGit(cwd, async (read) => {
        const diff = await changes(
          cwd,
          base,
          target,
          false,
          undefined,
          undefined,
          { read },
        );
        const before = new Set(
          diff
            .filter((change) => change.status !== "A")
            .map((change) => change.oldPath),
        );
        const after = new Set(
          diff
            .filter((change) => change.status !== "D")
            .map((change) => change.path),
        );
        const previous = await scan(read, base, before);
        const current = await scan(read, target, after);
        const renamedPaths = new Map(
          diff
            .filter(
              (change) =>
                change.status === "R" && change.oldPath && change.path,
            )
            .map((change) => [change.oldPath, change.path]),
        );
        const cycles = compareSourceCycles(
          previous.staticReferences,
          current.staticReferences,
          renamedPaths,
        );
        await owner();
        return {
          base,
          target,
          changed: diff.length,
          previous: previous.impact,
          current: current.impact,
          cycles,
        };
      });
    } finally {
      active.delete(id);
    }
  };
}
export type ImpactReport = Awaited<ReturnType<ReturnType<typeof impactApi>>>;

export function impactSourceApi(store: Store) {
  const active = new Map<
    string,
    {
      controller: AbortController;
      result: Promise<ReturnType<typeof referenceExcerpt>>;
    }
  >();
  return async (
    id: string,
    tree: string,
    path: string,
    line: number,
    expectedSourceVersion: string,
  ) => {
    validatePath(path);
    const version = revision(tree);
    const { cwd, repo } = store.get(id);
    const read = objectReader(cwd);
    const previous = active.get(id);
    previous?.controller.abort();
    const controller = new AbortController();
    const { signal } = controller;
    const owner = () =>
      assertOwner(cwd, repo, id.slice(0, 8), "session", signal);
    const result = (async () => {
      await previous?.result.catch(() => {});
      signal.throwIfAborted();
      await owner();
      const listing = await read(["ls-tree", "-lz", version, "--", path], {
        signal,
      });
      const { selected } = selectSources(listing);
      if (selected[0]?.path !== path) return;
      const source = (await readSources(read, selected, signal)).get(path);
      await owner();
      signal.throwIfAborted();
      if (
        source === undefined ||
        sourceVersion(source) !== expectedSourceVersion
      )
        return;
      return referenceExcerpt(path, source, line);
    })();
    active.set(id, { controller, result });
    try {
      return await result;
    } finally {
      if (active.get(id)?.controller === controller) active.delete(id);
    }
  };
}
