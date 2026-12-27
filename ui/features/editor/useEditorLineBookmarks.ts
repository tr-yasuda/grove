import { useLayoutEffect, useRef, type RefObject } from "react";
import type { editor } from "monaco-editor/editor/editor.api.js";
import type {
  LineBookmarkJump,
  useLineBookmarks,
} from "../workspace/lineBookmarks.ts";
import { tr } from "../../shared/ja.ts";
import {
  locateLineBookmark,
  locateLineBookmarks,
} from "./lineBookmarkAnchor.ts";
import type { trackLineBookmarks } from "./lineBookmarkTracker.ts";

const BOOKMARK_LOOKUP_IDLE_MS = 180;

export type EditorLineBookmarkActions = {
  store: ReturnType<typeof useLineBookmarks>;
  jump?: LineBookmarkJump;
  finishJump: (request: LineBookmarkJump) => void;
};

export function useEditorLineBookmarks(
  path: string,
  editing: RefObject<editor.IStandaloneCodeEditor | null>,
  trackedBookmarks: RefObject<
    ReturnType<typeof trackLineBookmarks> | undefined
  >,
  bookmarkActions: EditorLineBookmarkActions | undefined,
  waitingForDraft: boolean,
  setBookmarkError: (message: string) => void,
) {
  const addingBookmark = useRef<string | undefined>(undefined);
  const bookmarksRef = useRef(bookmarkActions);
  useLayoutEffect(() => {
    bookmarksRef.current = bookmarkActions;
  });
  const savedBookmarks = bookmarkActions?.store.entries;
  useLayoutEffect(() => {
    const model = editing.current?.getModel();
    const tracker = trackedBookmarks.current;
    if (!model || !tracker || !savedBookmarks || waitingForDraft) return;
    const entries = savedBookmarks.filter((bookmark) => bookmark.path === path);
    const retained = new Set(entries.map((bookmark) => bookmark.id));
    if (addingBookmark.current) retained.add(addingBookmark.current);
    tracker.retain(retained);
    if (!entries.length) return;
    const untracked = () =>
      entries.filter((bookmark) => tracker.line(bookmark.id) === undefined);
    let lookup: AbortController | undefined;
    let retry: ReturnType<typeof setTimeout> | undefined;

    const locateMissing = () => {
      const waiting = new Map(
        untracked().map((bookmark) => [
          bookmark.id,
          {
            anchor: bookmark.anchor,
            prepared: bookmark.prepared,
          },
        ]),
      );
      if (!waiting.size) return;
      const snapshot = model.getValue(undefined, true);
      const controller = new AbortController();
      lookup = controller;
      void locateLineBookmarks(snapshot, waiting, controller.signal).then(
        (lines) => {
          if (controller.signal.aborted) return;
          for (const [id, line] of lines)
            if (bookmarksRef.current?.store.isAvailable(id))
              tracker.attach(id, line);
        },
        () => {},
      );
    };

    const changes = model.onDidChangeContent(() => {
      lookup?.abort();
      clearTimeout(retry);
      if (untracked().length)
        retry = setTimeout(locateMissing, BOOKMARK_LOOKUP_IDLE_MS);
    });
    locateMissing();
    return () => {
      lookup?.abort();
      clearTimeout(retry);
      changes.dispose();
    };
  }, [editing, path, savedBookmarks, trackedBookmarks, waitingForDraft]);

  const request = bookmarkActions?.jump;
  const requestedBookmark = savedBookmarks?.find(
    (bookmark) => bookmark.id === request?.bookmark.id,
  );
  useLayoutEffect(() => {
    const pane = editing.current;
    const model = pane?.getModel();
    if (!pane || !model || !request || waitingForDraft) return;
    const actions = bookmarksRef.current;
    if (
      !requestedBookmark ||
      !actions?.store.isAvailable(requestedBookmark.id)
    ) {
      actions?.finishJump(request);
      return;
    }
    const controller = new AbortController();
    const { signal } = controller;
    const version = model.getVersionId();
    setBookmarkError("");
    const unavailable = tr(
      "ブックマークの行を確認できません。目的の行を確認して登録し直してください。",
      "Couldn't verify the bookmarked line. Find the intended line and bookmark it again.",
    );
    const tracker = trackedBookmarks.current;
    const tracked = tracker?.line(request.bookmark.id);
    const locate =
      tracked === undefined
        ? locateLineBookmark(
            model.getValue(undefined, true),
            requestedBookmark,
            signal,
          )
        : Promise.resolve(tracked);
    void locate
      .then((line) => {
        if (
          signal.aborted ||
          model.isDisposed() ||
          !bookmarksRef.current?.store.isAvailable(request.bookmark.id)
        )
          return;
        if (line === undefined || model.getVersionId() !== version) {
          setBookmarkError(unavailable);
          return;
        }
        tracker?.attach(request.bookmark.id, line);
        const position = { lineNumber: line, column: 1 };
        pane.setPosition(position);
        pane.revealPositionInCenterIfOutsideViewport(position);
        pane.focus();
      })
      .catch(() => {
        if (!signal.aborted) setBookmarkError(unavailable);
      })
      .finally(() => {
        if (!signal.aborted) bookmarksRef.current?.finishJump(request);
      });
    return () => controller.abort();
  }, [
    editing,
    request,
    requestedBookmark,
    setBookmarkError,
    trackedBookmarks,
    waitingForDraft,
  ]);

  return function addLineBookmark() {
    const pane = editing.current;
    const model = pane?.getModel();
    const line = pane?.getPosition()?.lineNumber;
    const store = bookmarkActions?.store;
    const tracker = trackedBookmarks.current;
    if (
      !model ||
      line === undefined ||
      !store ||
      !tracker ||
      addingBookmark.current ||
      tracker.hasLine(line)
    )
      return;
    const id = crypto.randomUUID();
    addingBookmark.current = id;
    tracker.attach(id, line);
    setBookmarkError("");
    void store
      .add(id, path, model.getValue(undefined, true), line)
      .then((added) => {
        if (!added) tracker.remove([id]);
      })
      .catch(() => {
        tracker.remove([id]);
        setBookmarkError(
          tr(
            "行ブックマークを保存できませんでした。もう一度操作してください。",
            "Couldn't save the line bookmark. Try again.",
          ),
        );
      })
      .finally(() => {
        addingBookmark.current = undefined;
      });
  };
}
