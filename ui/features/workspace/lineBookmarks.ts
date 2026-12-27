import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { z } from "zod";
import {
  bookmarkVersion,
  captureLineBookmark,
  captureLineBookmarks,
  lineBookmarkAnchor,
} from "../editor/lineBookmarkAnchor.ts";
import { textVersion } from "../editor/textVersion.ts";
import { storedBookmarks } from "./bookmarkStorage.ts";

const lineBookmark = z.object({
  id: z.string(),
  path: z.string(),
  name: z.string().optional(),
  anchor: lineBookmarkAnchor,
  prepared: bookmarkVersion.optional(),
  observed: bookmarkVersion.optional(),
  priorPreparations: z.array(bookmarkVersion).optional(),
});
export type LineBookmark = z.infer<typeof lineBookmark>;
export type LineBookmarkJump = { session: string; bookmark: LineBookmark };

type StoredLineBookmarks = { session: string; entries?: LineBookmark[] };

export function useLineBookmarks(session: string) {
  const [stored, setStored] = useState<StoredLineBookmarks>();
  const latest = useRef<StoredLineBookmarks | undefined>(undefined);
  const activeSession = useRef(session);
  const removing = useRef(new Set<string>());
  useLayoutEffect(() => {
    activeSession.current = session;
  }, [session]);

  function publish(view: StoredLineBookmarks) {
    if (activeSession.current !== view.session) return;
    latest.current = view;
    setStored(view);
  }
  const [attempt, setAttempt] = useState(0);
  const writes = useRef(new Map<string, Promise<unknown>>());
  useEffect(() => {
    if (!session) return;
    let live = true;
    void sessionLineBookmarks(session).then(
      (entries) => {
        if (live) publish({ session, entries });
      },
      () => {
        if (live) publish({ session });
      },
    );
    return () => {
      live = false;
    };
  }, [session, attempt]);

  async function update(change: (entries: LineBookmark[]) => LineBookmark[]) {
    const entries = await sessionLineBookmarks(session, change);
    publish({ session, entries });
    return entries;
  }

  function enqueue<T>(write: () => Promise<T>) {
    const pending = writes.current.get(session) ?? Promise.resolve();
    const operation = pending.catch(() => {}).then(write);
    writes.current.set(session, operation);
    return operation.finally(() => {
      if (writes.current.get(session) === operation)
        writes.current.delete(session);
    });
  }

  function add(id: string, path: string, text: string, line: number) {
    return enqueue(async () => {
      const anchor = await captureLineBookmark(text, line);
      const entries = await update((entries) =>
        entries.some(
          (entry) =>
            entry.path === path &&
            entry.anchor.line === anchor.line &&
            entry.anchor.documentVersion === anchor.documentVersion,
        )
          ? entries
          : [{ id, path, anchor }, ...entries],
      );
      return entries.some((entry) => entry.id === id);
    });
  }

  function prepareSave(
    path: string,
    text: string,
    positions: ReadonlyMap<string, number | null>,
  ) {
    return enqueue(async () => {
      const lines = [...positions.values()].filter(
        (line): line is number => line !== null,
      );
      const anchors = await captureLineBookmarks(text, lines);
      const version =
        anchors.values().next().value?.documentVersion ??
        (await textVersion(text));
      await update((entries) =>
        entries.map((bookmark) => {
          if (bookmark.path !== path) return bookmark;
          const line = positions.get(bookmark.id);
          const anchor =
            typeof line === "number" ? anchors.get(line) : undefined;
          const prior = new Map<string, z.infer<typeof bookmarkVersion>>();
          for (const candidate of [
            ...(bookmark.priorPreparations ?? []),
            bookmark.observed,
            bookmark.prepared,
          ]) {
            if (candidate && candidate.version !== version)
              prior.set(candidate.version, candidate);
          }
          return {
            ...bookmark,
            observed: undefined,
            priorPreparations: [...prior.values()],
            prepared: { version, anchor },
          };
        }),
      );
      return () =>
        enqueue(async () => {
          await update((entries) =>
            entries.map((bookmark) => {
              const prepared = bookmark.prepared;
              if (bookmark.path !== path || prepared?.version !== version)
                return bookmark;
              return {
                ...bookmark,
                anchor: prepared.anchor ?? bookmark.anchor,
                prepared: prepared.anchor ? undefined : prepared,
                observed: undefined,
                priorPreparations: undefined,
              };
            }),
          );
        });
    });
  }

  const scope = stored?.session === session ? stored : undefined;
  return {
    entries: scope?.entries,
    loading: !!session && !scope,
    loadFailed: !!scope && !scope.entries,
    reload: () => {
      latest.current = undefined;
      setStored(undefined);
      setAttempt((attempt) => attempt + 1);
    },
    add,
    isAvailable: (id: string) =>
      activeSession.current === session &&
      latest.current?.session === session &&
      !removing.current.has(id) &&
      !!latest.current.entries?.some((entry) => entry.id === id),
    prepareSave,
    rename: async (id: string, name: string) => {
      await update((entries) =>
        entries.map((bookmark) =>
          bookmark.id === id
            ? { ...bookmark, name: name || undefined }
            : bookmark,
        ),
      );
    },
    remove: async (id: string) => {
      removing.current.add(id);
      try {
        await update((entries) =>
          entries.filter((bookmark) => bookmark.id !== id),
        );
      } finally {
        removing.current.delete(id);
      }
    },
  };
}

function sessionLineBookmarks(
  session: string,
  update?: (entries: LineBookmark[]) => LineBookmark[],
) {
  return storedBookmarks(
    [session, "lines"],
    (candidate): candidate is LineBookmark =>
      lineBookmark.safeParse(candidate).success,
    update,
  );
}
