import { authorPage, type AuthorPageRequest } from "./gitAuthorPage.ts";
import { assertOwner } from "../git/worktrees.ts";
import {
  gitRevisionFile,
  listGitRevisionRefs,
} from "../git/revisionComparison.ts";
import {
  commitHistoryChanges,
  listCommitHistory,
  searchCommitHistory,
  type CommitHistorySearch,
  type CommitHistoryCursor,
} from "../git/commitHistory.ts";
import type { Store } from "../../store.ts";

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
        commitHistoryChanges(cwd, commit, signal, parent),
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
    gitCommitHistorySearch: (
      session: string,
      criteria: CommitHistorySearch,
      cursor: CommitHistoryCursor | null,
      request: string,
    ) =>
      this.read(session, request, (cwd, signal) =>
        searchCommitHistory(cwd, criteria, cursor, signal),
      ),
    gitCommitHistoryChanges: (
      session: string,
      commit: string,
      request: string,
    ) =>
      this.read(session, request, (cwd, signal) =>
        commitHistoryChanges(cwd, commit, signal),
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
