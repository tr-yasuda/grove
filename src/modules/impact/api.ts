import type { Store } from "../../store.ts";
import { git, nulFields } from "../git/cli.ts";
import { changes } from "../git/diff.ts";
import { revision, text } from "../git/validation.ts";
import { assertOwner } from "../git/worktrees.ts";
import { analyze } from "./graph.ts";
import { supported } from "./references.ts";
import { compareSourceCycles } from "./sourceCycles.ts";
import { scanStaticReferences, scriptSource } from "./staticReferences.ts";

// Bound both tokenization and the batch response for a monorepo. Count every
// skipped source so a partial scan can never be presented as exhaustive.
const MAX_FILE_BYTES = 256 * 1024;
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
    const match = /^(\d{6}) blob ([a-f0-9]+) +(\d+)\t/.exec(record);
    if (!match) continue;
    const path = record.slice(match[0].length);
    // An import may target a JSON file or other asset we never parse.
    files.add(path);
    if (
      (match[1] !== "100644" && match[1] !== "100755") ||
      !supported.test(path)
    )
      continue;
    sourceCount++;
    if (scriptSource.test(path)) scriptFiles.add(path);
    const size = Number(match[3]);
    if (
      size > MAX_FILE_BYTES ||
      bytes + size > MAX_SOURCE_BYTES ||
      selected.length >= MAX_FILES
    )
      continue;
    selected.push({ path, size, id: revision(match[2]) });
    bytes += size;
  }
  return { files, scriptFiles, selected, sourceCount };
}

async function scan(cwd: string, tree: string, changed: Set<string>) {
  const listing = await git(cwd, ["ls-tree", "-rlz", revision(tree)]);
  const { files, scriptFiles, selected, sourceCount } = selectSources(listing);
  const sources = new Map<string, string>();
  if (selected.length) {
    const batch = await git(
      cwd,
      ["cat-file", "--batch"],
      undefined,
      selected.map((blob) => blob.id + "\n").join(""),
    );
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
  return {
    impact: await analyze(files, sources, changed, sourceCount - sources.size),
    staticReferences: await scanStaticReferences(files, scriptFiles, sources),
  };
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
      const diff = await changes(cwd, base, target);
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
      const previous = await scan(cwd, base, before);
      const current = await scan(cwd, target, after);
      const renamedPaths = new Map(
        diff
          .filter(
            (change) => change.status === "R" && change.oldPath && change.path,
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
    } finally {
      active.delete(id);
    }
  };
}
export type ImpactReport = Awaited<ReturnType<ReturnType<typeof impactApi>>>;
