import { once } from "node:events";
import { Worker } from "node:worker_threads";
import { z } from "zod";
import { git } from "../git/cli.ts";
import {
  clearIndexReadHints,
  privateCheckoutIndexConfig,
  withPrivateCheckoutIndex,
} from "../git/privateIndex.ts";
import { revision } from "../git/validation.ts";
import { editorLines } from "../editor/location.ts";
import type {
  TodoMarker,
  TodoSyntaxRequest,
  TodoSyntaxResponse,
} from "./todoSyntaxWorker.ts";
import {
  listSearchPaths,
  scanWorktreeText,
  searchTextQuery,
  type SearchTextCursor,
} from "./searchText.ts";

const script = /\.(?:[cm]?[jt]s|[jt]sx)$/i;
const taskMarkers = {
  all: /\b(?:TODO|FIXME)\b/i,
  TODO: /\bTODO\b/i,
  FIXME: /\bFIXME\b/i,
};

export const todoSearchFilters = z.strictObject({
  scope: z.enum(["worktree", "changed"]),
  marker: z.enum(["all", "TODO", "FIXME"]),
  filter: z.union([z.literal(""), searchTextQuery]),
});
export type TodoSearchFilters = z.infer<typeof todoSearchFilters>;

// Syntax trees can take substantially more memory than the source text.
const MAX_TODO_FILE_BYTES = 512 * 1024;
const syntaxWorkerEntry = new URL(
  import.meta.url.endsWith(".ts")
    ? "./todoSyntaxWorker.ts"
    : "./todoSyntaxWorker.js",
  import.meta.url,
);

async function* matchingLines(
  content: string,
  markers: readonly TodoMarker[],
  fromLine: number,
  signal?: AbortSignal,
) {
  if (!markers.length) return;
  let next = 0;
  for await (const row of editorLines(content, fromLine, undefined, signal)) {
    while (next < markers.length && markers[next].offset < row.start) next++;
    const marker = markers[next];
    if (!marker) return;
    if (marker.offset < row.end)
      yield {
        ...row,
        column: marker.offset - row.start + 1,
        match: marker.text,
      };
  }
}

async function listChangedPaths(
  cwd: string,
  base: string,
  signal?: AbortSignal,
) {
  const changes = await withPrivateCheckoutIndex(
    cwd,
    async (index) => {
      // 欠けた疎チェックアウトのファイルまで差分に出るため、削除は除外する。
      await clearIndexReadHints(cwd, index, {
        checkSkippedFiles: true,
        signal,
      });
      return git(
        cwd,
        [
          ...privateCheckoutIndexConfig,
          "diff",
          "--name-only",
          "--no-renames",
          "--no-ext-diff",
          "--no-textconv",
          "--ignore-submodules=all",
          "--diff-filter=d",
          "-z",
          revision(base),
          "--",
        ],
        index,
        undefined,
        signal,
      );
    },
    signal,
  );
  const untracked = await git(
    cwd,
    ["ls-files", "--others", "--exclude-standard", "-z"],
    undefined,
    undefined,
    signal,
  );
  return Buffer.concat([changes, untracked]);
}

export async function searchTodos(
  cwd: string,
  session: string,
  base: string,
  filters: TodoSearchFilters,
  cursor?: SearchTextCursor,
  signal?: AbortSignal,
) {
  const { scope, marker, filter } = todoSearchFilters.parse(filters);
  const textFilter = filter.toLowerCase();
  const listing =
    scope === "changed"
      ? await listChangedPaths(cwd, base, signal)
      : await listSearchPaths(cwd, signal);
  const syntax: { worker?: Worker } = {};
  try {
    return await scanWorktreeText(
      cwd,
      session,
      listing,
      {
        key: JSON.stringify(["todo-comments", scope, marker, filter, base]),
        accepts: (path) => script.test(path),
        maxFileBytes: MAX_TODO_FILE_BYTES,
        lines: async (path, content, fromLine, signal) => {
          if (!taskMarkers[marker].test(content))
            return matchingLines(content, [], fromLine, signal);
          const request: TodoSyntaxRequest = {
            path,
            content,
            marker,
            filter: path.toLowerCase().includes(textFilter) ? "" : textFilter,
          };
          const worker = (syntax.worker ??= new Worker(syntaxWorkerEntry));
          const response = once(worker, "message", { signal });
          worker.postMessage(request);
          const [markers] = (await response) as [TodoSyntaxResponse];
          if (markers) return matchingLines(content, markers, fromLine, signal);
        },
      },
      cursor,
      signal,
    );
  } finally {
    await syntax.worker?.terminate();
  }
}
