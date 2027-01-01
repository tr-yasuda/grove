import { containingBranches } from "../git/containingBranches.ts";
import { authorPage, type AuthorPageRequest } from "./gitAuthorPage.ts";
import { EditorFileTooLargeError } from "../git/validation.ts";
import { historyFile, HistoryTextError } from "../git/diff.ts";
import { selectionHistory } from "../git/selectionHistory.ts";
import { assertOwner } from "../git/worktrees.ts";
import { readGitRevisionContents } from "../git/revisionContents.ts";
import {
  gitRevisionFile,
  listGitRevisionRefs,
  resolveCommit,
} from "../git/revisionComparison.ts";
import {
  commitHistoryChanges,
  exclusiveCommits,
  listCommitHistory,
  searchCommitHistory,
  type CommitHistorySearch,
  type CommitHistoryCursor,
} from "../git/commitHistory.ts";
import type { Store } from "../../store.ts";

type SelectedLines = {
  tip: string | null;
  source: string;
  start: number;
  end: number;
};

async function selectedLineHistory(
  cwd: string,
  path: string,
  { tip, source, start, end }: SelectedLines,
  signal: AbortSignal,
) {
  const revision = await resolveCommit(cwd, tip ?? "HEAD", signal);
  const file = await historyFile(cwd, revision, path, signal).catch(
    (error: unknown) => {
      if (
        error instanceof EditorFileTooLargeError ||
        error instanceof HistoryTextError
      )
        return null;
      throw error;
    },
  );
  if (!file || file.symlink) return { kind: "unsupported" } as const;
  if (!file.exists) return { kind: "missing" } as const;
  if (/\r(?!\n)/u.test(file.text)) return { kind: "unsupported" } as const;
  // Git counts LF separators. Monaco normalizes CRLF and shows an extra empty row after a trailing LF.
  const head = file.text.replaceAll("\r\n", "\n");
  if (!head) return { kind: "empty" } as const;
  if (source.replaceAll("\r\n", "\n") !== head)
    return { kind: "choose", head, tip: revision } as const;
  let lines = head.endsWith("\n") ? 0 : 1;
  for (let index = 0; index < head.length; index++)
    if (head.charCodeAt(index) === 10) lines++;
  if (start < 1 || end < start || end > lines)
    return { kind: "range" } as const;
  try {
    const result = await selectionHistory(
      cwd,
      revision,
      path,
      start,
      end,
      signal,
    );
    return { kind: "history" as const, ...result };
  } catch (error) {
    if (error instanceof DOMException && error.name === "TimeoutError")
      return { kind: "timeout" } as const;
    throw error;
  }
}

export class GitHistoryReads {
  private readonly pending = new Map<
    string,
    {
      session: string;
      controller: AbortController;
      result: Promise<unknown>;
    }
  >();
  private closing = false;

  private readonly store: Store;

  constructor(store: Store) {
    this.store = store;
  }

  readonly api = {
    gitLineAuthorChanges: (
      session: string,
      commit: string,
      parent: string,
      request: string,
    ) =>
      this.read(session, request, (cwd, signal) =>
        commitHistoryChanges(cwd, commit, signal, { lineParent: parent }),
      ),
    gitLineAuthors: (
      session: string,
      path: string,
      selection: AuthorPageRequest,
      request: string,
    ) =>
      this.read(session, request, (cwd, signal) =>
        authorPage(cwd, path, selection, signal),
      ),
    gitSelectionHistory: (
      session: string,
      path: string,
      selection: SelectedLines,
      request: string,
    ) =>
      this.read(session, request, (cwd, signal) =>
        selectedLineHistory(cwd, path, selection, signal),
      ),
    gitCommitHistoryRefs: (session: string, request: string) =>
      this.read(session, request, listGitRevisionRefs),
    gitCommitHistory: (
      session: string,
      selection: string,
      path: string | null,
      request: string,
    ) =>
      this.read(session, request, (cwd, signal) =>
        listCommitHistory(cwd, selection, path, signal),
      ),
    gitExclusiveCommits: (
      session: string,
      before: string,
      after: string,
      side: "before" | "after",
      cursor: CommitHistoryCursor | null,
      request: string,
    ) =>
      this.read(session, request, (cwd, signal) =>
        exclusiveCommits(cwd, before, after, side, cursor, signal),
      ),
    gitCommitHistorySearch: (
      session: string,
      criteria: CommitHistorySearch,
      cursor: CommitHistoryCursor | null,
      request: string,
    ) =>
      this.read(session, request, (cwd, signal) =>
        searchCommitHistory(cwd, criteria, cursor, signal),
      ),
    gitContainingBranches: (session: string, commit: string, request: string) =>
      this.read(session, request, (cwd, signal) =>
        containingBranches(cwd, commit, signal),
      ),
    gitCommitHistoryChanges: (
      session: string,
      commit: string,
      request: string,
      code?: CommitHistorySearch["code"],
    ) =>
      this.read(session, request, (cwd, signal) =>
        commitHistoryChanges(cwd, commit, signal, code),
      ),
    gitCommitHistoryFile: (
      session: string,
      before: string,
      after: string,
      oldPath: string | null,
      path: string | null,
      request: string,
    ) =>
      this.read(session, request, (cwd, signal) =>
        gitRevisionFile(cwd, before, after, oldPath, path, signal),
      ),
    gitRevisionContents: (
      session: string,
      before: string,
      after: string,
      oldPath: string | null,
      path: string | null,
      request: string,
    ) =>
      this.read(session, request, (cwd, signal) =>
        readGitRevisionContents(cwd, before, after, oldPath, path, signal),
      ),
    gitCommitHistoryCancel: (session: string, request: string) => {
      const read = this.pending.get(request);
      if (read?.session === session) read.controller.abort();
    },
  };

  cancelAll() {
    for (const read of this.pending.values()) read.controller.abort();
  }

  async shutdown() {
    this.closing = true;
    this.cancelAll();
    await Promise.allSettled(
      [...this.pending.values()].map(({ result }) => result),
    );
  }

  private async read<T>(
    session: string,
    request: string,
    load: (cwd: string, signal: AbortSignal) => Promise<T>,
  ) {
    if (this.closing || this.pending.has(request))
      throw Error("Git の履歴を読み込めません。");
    const { cwd, repo } = this.store.get(session);
    const controller = new AbortController();
    const { signal } = controller;
    const result = assertOwner(
      cwd,
      repo,
      session.slice(0, 8),
      undefined,
      signal,
    ).then(() => {
      signal.throwIfAborted();
      return load(cwd, signal);
    });
    this.pending.set(request, { session, controller, result });
    try {
      const value = await result;
      signal.throwIfAborted();
      return value;
    } finally {
      this.pending.delete(request);
    }
  }
}
