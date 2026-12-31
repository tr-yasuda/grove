import { useCallback, useLayoutEffect, useRef, useState } from "react";
import type {
  CommitHistoryCursor,
  CommitHistorySearch,
} from "../../../src/modules/git/commitHistory.ts";
import { call } from "../../shared/bridge.ts";

type SearchPage = Awaited<ReturnType<typeof call<"gitCommitHistorySearch">>>;
type SearchResults = SearchPage & {
  criteria: CommitHistorySearch;
  firstAdded?: string;
};

export function useCommitHistorySearch(
  session: string,
  {
    beforeFinishing,
    onFirstPage,
  }: {
    beforeFinishing: () => void;
    onFirstPage: (criteria: CommitHistorySearch) => void;
  },
) {
  const [results, setResults] = useState<SearchResults>();
  const [pending, setPending] = useState(false);
  const [issue, setIssue] = useState<"changed" | "failed" | "code-failed">();
  const active = useRef<string | undefined>(undefined);
  const cancel = useCallback(() => {
    const request = active.current;
    active.current = undefined;
    if (request)
      void call("gitCommitHistoryCancel", session, request).catch(() => {});
  }, [session]);
  useLayoutEffect(() => cancel, [cancel]);

  const stop = useCallback(() => {
    cancel();
    setPending(false);
  }, [cancel]);
  const reset = useCallback(() => {
    stop();
    setIssue(undefined);
    setResults(undefined);
  }, [stop]);

  async function search(
    criteria: CommitHistorySearch,
    cursor: CommitHistoryCursor | null = null,
  ) {
    if (active.current) return;
    const request = crypto.randomUUID();
    active.current = request;
    setIssue(undefined);
    setPending(true);
    try {
      const page = await call(
        "gitCommitHistorySearch",
        session,
        criteria,
        cursor,
        request,
      );
      if (active.current !== request) return;
      if (page.changed) {
        setResults((current) =>
          current ? { ...current, next: null, firstAdded: undefined } : current,
        );
        setIssue("changed");
        return;
      }
      setResults({
        ...page,
        criteria,
        commits:
          cursor && results
            ? [...results.commits, ...page.commits]
            : page.commits,
        firstAdded: cursor ? page.commits[0]?.id : undefined,
      });
      if (!cursor) onFirstPage(criteria);
    } catch {
      if (active.current === request)
        setIssue(criteria.code ? "code-failed" : "failed");
    } finally {
      if (active.current === request) {
        active.current = undefined;
        beforeFinishing();
        setPending(false);
      }
    }
  }

  return { results, pending, issue, search, stop, reset };
}
