import type { RunningProgram } from "../../../src/modules/runningPrograms/summary.ts";
import {
  runChanged,
  runUnavailable,
} from "../runningPrograms/runPanelFocus.ts";
import type {
  BookmarkSavePreparation,
  EditorLocation,
  EditorPoint,
} from "../editor/FileEditor.tsx";
import { textVersion } from "../editor/textVersion.ts";
import type { WorktreeLocation } from "../../../src/modules/editor/location.ts";
import type { VitePreviewExceptionRequest } from "../../../src/modules/vitePreview/contract.ts";
import { isSinceReview } from "../review/progress.ts";
import { readReviewPoint } from "../../shared/reviewStorage.ts";
import { matches, sessionRows, cycleTarget } from "../sessions/inbox.ts";
import { saveBuffer } from "../editor/saveBuffer.ts";
import {
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { flushSync } from "react-dom";
import type { Session } from "../../../src/store.ts";
import { call, type Change, type Meta } from "../../shared/bridge.ts";
import { usePref } from "../../shared/common.tsx";
import { tr } from "../../shared/ja.ts";
import type { Detail } from "../activity/Activity.tsx";
import { hasUnsavedPromptDrafts } from "../activity/useSubmission.ts";
import { type Comparison, Views } from "./switching.ts";
import { usePreview, worktreePreviewKind } from "./usePreview.ts";
import { useDesktopOpen } from "./useDesktopOpen.ts";
import { observeDomComposition } from "./domComposition.ts";
import { goToFile } from "../settings/keyboard.ts";
import {
  useLineBookmarks,
  type LineBookmark,
  type LineBookmarkJump,
} from "./lineBookmarks.ts";
import { useRecentFiles, type RecentLocation } from "./recentFiles.ts";
import { directoryEntries, parentDirectory } from "./filePaths.ts";

// Coalesce bursts of streaming notifications before querying the store.
const SESSION_REFRESH_DELAY_MS = 85;
// Keep background updates bounded while the foreground palette owns the keyboard.
const PALETTE_REFRESH_DELAY_MS = 500;
// Do not start a full worktree scan for every intermediate Ctrl+Tab stop.
// Only an immutable, previously loaded comparison may be shown during this
// interval. Explicit refreshes, saves, first opens and turn changes bypass it.
const CACHED_REVIEW_SETTLE_MS = 150;
function retainList(previous: string[] | undefined, latest: string[]) {
  return previous?.length === latest.length &&
    previous.every((value, index) => value === latest[index])
    ? previous
    : latest;
}
const emptyDetail = { events: [], notes: [], points: [], asks: [] };
const saveInProgress = tr(
  "保存が完了してから移動してください。",
  "Wait for the save to finish before switching.",
);
const searchLocationErrors = {
  unsaved: tr(
    "編集中のファイルを保存してから、もう一度検索してください。",
    "Save the current file, then search again.",
  ),
  unreadable: tr(
    "ファイルを読み込めませんでした。作業ツリーを確認して再検索してください。",
    "Could not read the file. Check the worktree and search again.",
  ),
  stale: tr(
    "ファイルが変更されたか、行が存在しません。再検索してください。",
    "The file changed or the line is missing. Search again.",
  ),
};
const viteLocationErrors = {
  unsaved: tr(
    "編集中のファイルを保存してから、例外のソースを開いてください。",
    "Save the current file before opening the exception source.",
  ),
  unreadable: tr(
    "例外のソースを読み込めませんでした。",
    "Could not read the exception source.",
  ),
  stale: tr(
    "現在の例外とソースを照合できませんでした。プレビューを再読み込みして例外を再現してください。",
    "Could not match the exception to the current source. Reload the preview and reproduce the exception.",
  ),
};
const recentLocationErrors = {
  unsaved: tr(
    "一覧を閉じて編集中のファイルを保存し、位置を選び直してください。",
    "Close this list, save the current file, and pick the location again.",
  ),
  unreadable: tr(
    "記録した位置のファイルを読み込めませんでした。作業ツリーを確認してください。",
    "Could not read the file for this location. Check the worktree.",
  ),
  stale: tr(
    "記録した位置を確認できませんでした。ファイルが変更されたか、行がありません。現在のファイルを開くか、検索し直してください。",
    "Could not verify the saved location. The file changed or the line is missing. Open the current file or search again.",
  ),
};
const markdownLinkErrors = {
  unsaved: tr(
    "編集中のファイルを保存してから、リンクを開き直してください。",
    "Save the current file, then open the link again.",
  ),
  unreadable: tr(
    "リンク先のファイルを読み込めませんでした。作業ツリーを確認してください。",
    "Could not read the linked file. Check the worktree.",
  ),
  stale: tr(
    "リンク先の位置を確認できませんでした。ファイルを確認してリンクを開き直してください。",
    "Could not verify the linked location. Check the file and open the link again.",
  ),
  missingHeading: tr(
    "リンク先の見出しが見つかりません。ファイルとリンクを確認してください。",
    "Could not find the linked heading. Check the file and the link.",
  ),
  unsupportedFile: tr(
    "リンク先のファイルをテキストエディターで開けません。",
    "Cannot open the linked file in the text editor.",
  ),
};
type MarkdownLinkLocation = {
  session: string;
  path: string;
  findMarkdownLine: ((content: string) => number | undefined) | undefined;
};
function desktopOpenPauseReason(
  dialogPending: boolean,
  composingTarget?: HTMLElement,
) {
  if (dialogPending || document.querySelector("dialog[open]"))
    return tr(
      "開いている画面を閉じてから、端末で同じコマンドを実行してください。",
      "Close the open dialog, then run the same command again.",
    );
  if (
    composingTarget?.isConnected ||
    document.querySelector("[data-editor-composing]")
  )
    return tr(
      "文字の変換を完了してから、端末で同じコマンドを実行してください。",
      "Finish composing text, then run the same command again.",
    );
  return undefined;
}

const desktopOpenErrors = {
  cancelled: tr(
    "画面または編集状態が変わったため移動しませんでした。端末で同じコマンドを実行してください。",
    "The view or edit state changed before opening. Run the same command again.",
  ),
  unsaved: tr(
    "編集中のファイルを保存してから、端末で同じコマンドを実行してください。",
    "Save the current file, then run the same command again.",
  ),
  unreadable: tr(
    "ファイルを開けませんでした。作業ツリーとテキストファイルを確認してください。",
    "Could not open the file. Check the worktree and that the file contains text.",
  ),
  stale: tr(
    "指定した位置を開けませんでした。ファイルと行・列を確認してください。",
    "Could not open the requested position. Check the file, line, and column.",
  ),
};

export function useWorkspace(independentDialogOpen = false) {
  const [loadedSessions, setSessions] = useState<Session[]>(),
    [id, selectSession] = usePref("current", "");
  const sessions = loadedSessions ?? [];
  const selectedSession = sessions.find((session) => session.id === id);
  const { recentFiles, recentLocations, rememberFile, rememberLocation } =
    useRecentFiles(id);
  const [modal, showModal] = useState(""),
    [error, reportError] = useState("");
  const [desktopComparison, setDesktopComparison] =
    useState<readonly { path: string; text: string }[]>();
  const comparisonOpen = useRef(false);
  const [awaitingStartupCommand, setAwaitingStartupCommand] = useState(
    !!window.grove.onDesktopOpen,
  );
  const [desktopOpenNotice, setDesktopOpenNotice] = useState("");
  const composingTarget = useRef<HTMLElement | undefined>(undefined);
  useEffect(() => {
    function clearComposition({ target }: Event) {
      if (composingTarget.current === target)
        composingTarget.current = undefined;
    }
    const stop = observeDomComposition(({ target }) => {
      composingTarget.current =
        target instanceof HTMLElement ? target : undefined;
    }, clearComposition);
    window.addEventListener("focusout", clearComposition, true);
    return () => {
      stop();
      window.removeEventListener("focusout", clearComposition, true);
    };
  }, []);
  const lastSaveWarning = useRef<
    { session: string; path: string; message: string } | undefined
  >(undefined);
  const [archive, showArchive] = usePref("archive", false);
  const [inbox, setInbox] = useState(false);
  // Wait for the initial checkpoint before inspecting. Otherwise the first After
  // record starts a second full snapshot immediately after switching sessions.
  const [detailOwner, setDetailOwner] = useState<string>();
  const [detail, setDetail] = useState<Detail>(emptyDetail),
    [historyCursor, setHistoryCursor] = useState<number>(),
    [meta, setMetadata] = useState<Meta>();
  const [tip, setTip] = useState<{
    hash: string;
    subject: string;
    name: string;
  }>();
  const [baseRevision, setBaseRevision] = useState(""),
    [target, setTargetRevision] = useState(""),
    [comparison, setComparison] = useState<Comparison>();
  const [editing, setEditing] = usePref("editing", false),
    [file, selectFile] = usePref("selected", ""),
    [dir, setDirectory] = useState(() =>
      editing ? parentDirectory(file) : "",
    );
  const lineBookmarks = useLineBookmarks(editing ? id : "");
  const [inspectionFailure, setInspectionFailure] = useState("");
  const [gitVersion, invalidateGit] = useState(0),
    [sessionVersion, invalidateSession] = useState(0);
  const requestedInspection = useRef<{ sessionId: string } | undefined>(
    undefined,
  );
  const restoredReview = useRef<
    { sessionId: string; version: number; lastTurn?: number } | undefined
  >(undefined);

  const [views] = useState(() => new Views());
  const [anchor, setAnchor] = useState<{
    side: "old" | "new";
    start: number;
    end: number;
    path: string;
    base: string;
    target: string;
  }>();
  const [updating, setRefreshing] = useState(false);
  const dirty = useRef(false);
  const requestedFileOpen = useRef<string | undefined>(undefined);
  // Undo can return to the old clean version while a write is still queued.
  // Only the mounted editor can reconcile that undo with the new disk version.
  const saving = useRef(false);
  function canLeaveFile() {
    if (saving.current) {
      reportError(saveInProgress);
      return false;
    }
    return (
      !dirty.current ||
      confirm(
        tr(
          "未保存の変更があります。このファイルを離れますか？",
          "Leave this file with unsaved changes?",
        ),
      )
    );
  }
  function activateSession(createdId: string) {
    // Registration already succeeded. Cancelling navigation must not leave
    // a completed form open for a second submission.
    showModal("");
    showArchive(false);
    navigate(createdId);
  }
  function navigate(next: string, seq?: number) {
    if (next !== id && !canLeaveFile()) return;
    if (next !== id) {
      recordCurrentLocation();
      dirty.current = false;
      requestedFileOpen.current = undefined;
      requestedInspection.current = undefined;
      if (meta && !baseRevision && !target)
        views.remember(id, {
          comparison: comparisonReady ? comparison : undefined,
          meta,
          file,
          editing,
          dir,
          lastTurn,
          preview:
            comparisonReady &&
            preview?.key === key &&
            !preview.sqlite &&
            !preview.encoding
              ? preview
              : undefined,
        });
      const saved = views.take(next);
      restoredReview.current =
        saved?.preview && !saved.editing
          ? { sessionId: next, version: gitVersion, lastTurn: saved.lastTurn }
          : undefined;
      setInspectionFailure("");
      setRefreshing(!!saved);
      setPreview(saved?.preview);
      selectSession(next);
      setTip(undefined);
      setMetadata(saved?.meta);
      setBaseRevision("");
      setTargetRevision("");
      setDirectory(saved?.dir ?? "");
      setEditing(saved?.editing ?? false);
      selectFile(saved?.file ?? "");
      setAnchor(undefined);
      setDetailOwner(undefined);
      setDetail(emptyDetail);
      setComparison(saved?.comparison);
    }
    const destination = sessions.find((session) => session.id === next);
    if (!destination || !matches(destination, "@inbox")) setInbox(false);
    showArchive(!!destination?.archived);
    setHistoryCursor(seq);
    showModal("");
  }
  const isSearching = useEffectEvent(
    () =>
      modal === "Search everywhere" ||
      modal === "Commands" ||
      modal === goToFile,
  );
  useEffect(() => {
    const rejection = (event: PromiseRejectionEvent) =>
      reportError(String(event.reason));
    window.addEventListener("unhandledrejection", rejection);
    let timer: ReturnType<typeof setTimeout> | undefined;
    const off = window.grove.on((_, terminalOutput) => {
      if (terminalOutput === undefined)
        timer ??= setTimeout(
          () => {
            timer = undefined;
            invalidateSession((version) => version + 1);
          },
          isSearching() ? PALETTE_REFRESH_DELAY_MS : SESSION_REFRESH_DELAY_MS,
        );
    });
    const preventLoss = (event: BeforeUnloadEvent) => {
      if (dirty.current || saving.current || hasUnsavedPromptDrafts())
        event.preventDefault();
    };
    window.addEventListener("beforeunload", preventLoss);
    return () => {
      window.removeEventListener("beforeunload", preventLoss);
      off();
      clearTimeout(timer);
      window.removeEventListener("unhandledrejection", rejection);
    };
  }, []);
  const promptForSession = useEffectEvent(() => {
    if (!independentDialogOpen && !comparisonOpen.current)
      showModal((open) => open || "New session");
  });
  useEffect(() => {
    if (loadedSessions?.length === 0 && !awaitingStartupCommand)
      promptForSession();
  }, [loadedSessions, awaitingStartupCommand]);
  // sessionVersion tracks coalesced IPC notifications.
  useEffect(() => {
    let live = true;
    void call("list").then((rows) => {
      if (live) {
        setSessions(rows);
        if (rows.length && !rows.some((session) => session.id === id))
          selectSession(rows[0].id);
      }
    });
    if (id)
      void call("detail", id, historyCursor)
        .then((sessionDetail) => {
          if (live) {
            setDetail(sessionDetail);
            setDetailOwner(id);
          }
        })
        .catch((error) => {
          if (live) {
            reportError(String(error));
            setDetailOwner(id);
          }
        });
    return () => {
      live = false;
    };
  }, [sessionVersion, id, historyCursor, selectSession]);
  const lastTurn = detail.points.find(
    (checkpoint) => checkpoint.label === "After",
  )?.time;
  const active =
    selectedSession?.state === "running" ||
    selectedSession?.state === "waiting";
  const known = !!selectedSession && detailOwner === id,
    paused = active && !!meta;
  useEffect(() => {
    if (!known) return;
    const request = requestedInspection.current;
    if (paused && request?.sessionId !== id) {
      restoredReview.current = undefined;
      setRefreshing(false);
      return;
    }
    let live = true;
    setRefreshing(true);
    const refresh = () => {
      setInspectionFailure("");
      restoredReview.current = undefined;
      void call("inspect", id)
        .then((latestMetadata) => {
          if (live) {
            setMetadata((previous) => ({
              ...latestMetadata,
              files: retainList(previous?.files, latestMetadata.files),
              branches: retainList(previous?.branches, latestMetadata.branches),
              trees: retainList(previous?.trees, latestMetadata.trees),
            }));
            invalidateSession((version) => version + 1);
          }
        })
        .catch((error) => {
          if (live) {
            setInspectionFailure(String(error));
            setMetadata(undefined);
            setComparison(undefined);
            reportError(String(error));
          }
        })
        .finally(() => {
          if (!live) return;
          if (requestedInspection.current === request)
            requestedInspection.current = undefined;
          setRefreshing(false);
        });
    };
    const restored = restoredReview.current;
    let refreshTimer: ReturnType<typeof setTimeout> | undefined;
    if (
      restored?.sessionId === id &&
      restored.version === gitVersion &&
      restored.lastTurn === lastTurn &&
      !active
    )
      refreshTimer = setTimeout(refresh, CACHED_REVIEW_SETTLE_MS);
    else refresh();
    return () => {
      live = false;
      clearTimeout(refreshTimer);
    };
  }, [known, id, paused, active, gitVersion, lastTurn]);
  const base = baseRevision || selectedSession?.base || "",
    rev = target || meta?.rev || "";
  // A rename's old path belongs to this exact comparison. Publish the list and
  // its identity together so earlier rows can never trigger a diff for a new pair.
  const comparisonKey = JSON.stringify([id, base, rev]);
  const matchingComparison =
    comparison?.key === comparisonKey ? comparison : undefined;
  const comparisonReady =
    !!matchingComparison && matchingComparison.error === undefined;
  const changes = matchingComparison?.changes ?? [];
  const unsupportedChanges = matchingComparison?.unsupportedPaths ?? [];
  const comparing = !!base && !!rev && !matchingComparison;
  // Refresh retries a failed comparison even for an unchanged revision.
  useEffect(() => {
    let live = true;
    if (base && rev && !comparisonReady)
      void call("changes", id, base, rev, true)
        .then((fileChanges) => {
          if (!live) return;
          const changes: Change[] = [];
          const unsupportedPaths: string[] = [];
          for (const change of fileChanges) {
            if (change.unsupportedLabel)
              unsupportedPaths.push(change.unsupportedLabel);
            else changes.push(change);
          }
          setComparison({ key: comparisonKey, changes, unsupportedPaths });
        })
        .catch((error) => {
          if (live) {
            setComparison({
              key: comparisonKey,
              changes: [],
              error: String(error),
            });
            reportError(String(error));
          }
        });
    return () => {
      live = false;
    };
  }, [base, rev, id, gitVersion, comparisonKey, comparisonReady]);
  const selectedChange =
    changes.find((change) => change.path === file) ?? changes[0];
  const current = editing ? file : selectedChange?.path,
    previous = editing ? "" : selectedChange?.oldPath;
  const {
    preview,
    setPreview,
    key,
    compiled,
    isImage,
    isJfr,
    isJavaArchive,
    readingSnapshot,
    warning,
    canChooseEncoding,
    encodingError,
    openWithEncoding,
    reopenAttempt,
    setWarning,
    retryPreview,
    reloadPreview,
    openTextPreview,
    cancelReload,
  } = usePreview({
    id,
    current,
    previous,
    editing,
    base,
    rev,
    canReload: () => !dirty.current && !saving.current,
    onFileOpened: recordOpenedFile,
    reportError,
  });
  const [openedBinaryKey, setOpenedBinaryKey] = useState<string>();
  if (openedBinaryKey && openedBinaryKey !== key) setOpenedBinaryKey(undefined);
  const previewReady =
    isJfr ||
    openedBinaryKey === key ||
    (preview?.key === key &&
      (!isImage || !!preview.imageDecoded) &&
      (!preview.sqlite || !!preview.sqliteOpened));
  function recordOpenedFile(path: string) {
    const explicit = requestedFileOpen.current === path;
    if (explicit) requestedFileOpen.current = undefined;
    rememberFile(path, explicit);
  }
  const [fileLocation, setFileLocation] = useState<
    EditorLocation & { key: string }
  >();
  if (fileLocation && fileLocation.key !== key) setFileLocation(undefined);
  const [bookmarkJump, setBookmarkJump] = useState<LineBookmarkJump>();
  if (bookmarkJump) {
    if (
      bookmarkJump.session !== id ||
      !editing ||
      bookmarkJump.bookmark.path !== current ||
      warning
    )
      setBookmarkJump(undefined);
    else if (preview?.key === key && preview.encoding) {
      setBookmarkJump(undefined);
      reportError(
        tr(
          "行ブックマークを開くには、ファイルを UTF-8 で開いてください。",
          "Open the file as UTF-8 to use a line bookmark.",
        ),
      );
    } else if (
      compiled ||
      isJavaArchive ||
      (preview?.key === key && (preview.sqlite || isImage))
    ) {
      setBookmarkJump(undefined);
      reportError(
        tr(
          "このファイルで行ブックマークを開けません。テキストファイルを確認してください。",
          "Couldn't open a line bookmark in this file. Check that the file contains text.",
        ),
      );
    }
  }
  const pendingLocation = useRef(0);
  const editedFileKey = editing ? key : undefined;
  useLayoutEffect(
    () => () => {
      pendingLocation.current++;
    },
    [
      id,
      archive,
      selectedSession?.archived,
      editing,
      file,
      editedFileKey,
      modal,
      independentDialogOpen,
      baseRevision,
      target,
      historyCursor,
      dir,
    ],
  );

  async function openRunningProgram(
    { sessionId, executionId }: RunningProgram,
    report: (message: string) => void,
  ) {
    const switching = sessionId !== id;
    function canSwitch() {
      if (!switching) return true;
      if (saving.current) {
        report(saveInProgress);
        return false;
      }
      if (!dirty.current) return true;
      report(
        tr(
          "未保存の変更を保存してから、別の作業先の実行を選んでください。",
          "Save your changes before opening a run in another worktree.",
        ),
      );
      return false;
    }
    if (!canSwitch()) return false;
    const request = ++pendingLocation.current;
    let stillRunning;
    try {
      stillRunning = await call("isRunningProgram", sessionId, executionId);
    } catch {
      if (request === pendingLocation.current) report(runUnavailable);
      return false;
    }
    if (request !== pendingLocation.current) return false;
    if (!stillRunning) {
      report(runChanged);
      return false;
    }
    if (!canSwitch()) return false;
    if (switching) navigate(sessionId);
    else showModal("");
    return true;
  }

  const pendingLocationRecords = useRef(new Map<string, Promise<void>>());
  const focusEditor = useRef<(() => void) | null>(null);
  const readEditorPosition = useRef<(() => EditorPoint | undefined) | null>(
    null,
  );
  function recordLocation(
    location: Omit<RecentLocation, "version">,
    version: string | (() => Promise<string | undefined>),
    session = id,
  ) {
    const records = pendingLocationRecords.current;
    const recording = (records.get(session) ?? Promise.resolve())
      .then(async () => {
        const verifiedVersion =
          typeof version === "string" ? version : await version();
        if (verifiedVersion !== undefined)
          rememberLocation({ ...location, version: verifiedVersion }, session);
      })
      .catch(() => {
        // History requires an exact version. A failed hash leaves it unrecorded.
      });
    records.set(session, recording);
    void recording.then(() => {
      if (records.get(session) === recording) records.delete(session);
    });
  }
  function recordCurrentLocation() {
    if (
      !editing ||
      !current ||
      dirty.current ||
      saving.current ||
      warning ||
      isImage ||
      compiled ||
      isJavaArchive ||
      preview?.key !== key ||
      preview.after === undefined ||
      preview.encoding
    )
      return;
    const position = readEditorPosition.current?.();
    if (!position) return;
    const text = preview.after;
    recordLocation({ path: current, ...position, kind: "viewed" }, () =>
      textVersion(text),
    );
  }

  function recordBookmarkJump(request: LineBookmarkJump, line: number) {
    if (
      bookmarkJump !== request ||
      request.session !== id ||
      current !== request.bookmark.path ||
      dirty.current ||
      saving.current ||
      preview?.key !== key ||
      preview.after === undefined
    )
      return;
    const text = preview.after;
    const location = { path: current, line, column: 1 };
    recordLocation({ ...location, kind: "viewed" }, async () => {
      const version = await textVersion(text);
      const opened = await call("readWorktreeLocation", {
        ...location,
        session: id,
        version,
      });
      return opened && "content" in opened ? version : undefined;
    });
  }

  async function openWorktreeLocation(
    target:
      | WorktreeLocation
      | VitePreviewExceptionRequest
      | MarkdownLinkLocation,
    excerpt?: EditorLocation["excerpt"],
    signal?: AbortSignal,
    report: (message: string) => void = reportError,
    errors = "previewRun" in target ? viteLocationErrors : searchLocationErrors,
    interruptDesktopOpen?: (message: string) => void,
  ) {
    const fromDesktop = interruptDesktopOpen !== undefined;
    const markdownLink = "findMarkdownLine" in target;
    const destination = fromDesktop
      ? sessions.find((session) => session.id === target.session)
      : selectedSession;
    if (signal?.aborted) return false;
    if (!destination || (!fromDesktop && target.session !== id)) {
      if (fromDesktop) report(errors.unreadable);
      return false;
    }
    const refuseJump = interruptDesktopOpen ?? report;
    if (
      "javaSnapshot" in target &&
      target.javaSnapshot?.purpose === "hierarchy" &&
      destination.archived
    ) {
      refuseJump(
        tr(
          "アーカイブ済みのセッションからは Java の宣言を開けません。",
          "Cannot open a Java declaration from an archived session.",
        ),
      );
      return false;
    }
    const canJump = () => {
      if (saving.current) {
        refuseJump(saveInProgress);
        return false;
      }
      if (!dirty.current) return true;
      refuseJump(errors.unsaved);
      return false;
    };
    if (!canJump()) return false;
    setBookmarkJump(undefined);
    const request = ++pendingLocation.current;
    if (markdownLink && worktreePreviewKind(target.path) !== "text") {
      report(markdownLinkErrors.unsupportedFile);
      return false;
    }
    function canContinue() {
      if (signal?.aborted) return false;
      if (request !== pendingLocation.current) {
        interruptDesktopOpen?.(desktopOpenErrors.cancelled);
        return false;
      }
      if (interruptDesktopOpen) {
        const reason = desktopOpenPauseReason(false, composingTarget.current);
        if (reason) {
          interruptDesktopOpen(reason);
          return false;
        }
      }
      return true;
    }
    let opened;
    let location: WorktreeLocation | undefined;
    try {
      if ("previewRun" in target) {
        opened = await call(
          "readVitePreviewException",
          target.session,
          target.previewRun,
          target.exception,
        );
        location = opened?.location;
      } else {
        location = markdownLink
          ? { session: target.session, path: target.path, line: 1, column: 1 }
          : target;
        opened = fromDesktop
          ? await call("readWorktreeLocation", location, true)
          : await call("readWorktreeLocation", location);
        if (markdownLink) {
          if (!canContinue() || !canJump()) return false;
          if (!opened || !("content" in opened)) {
            report(errors.unreadable);
            return false;
          }
          if (target.findMarkdownLine) {
            let line;
            try {
              line = target.findMarkdownLine(opened.content);
            } catch {
              report(
                tr(
                  "リンク先の見出しを解析できません。ファイル一覧から原稿を開いてください。",
                  "Could not parse the linked headings. Open the document from Files.",
                ),
              );
              return false;
            }
            if (line === undefined) {
              report(markdownLinkErrors.missingHeading);
              return false;
            }
            const version = await textVersion(opened.content);
            if (!canContinue() || !canJump()) return false;
            location = { ...location, line, version };
            opened = await call("readWorktreeLocation", location);
          }
        }
      }
    } catch {
      if (canContinue()) report(errors.unreadable);
      return false;
    }
    if (!canContinue()) return false;
    if (!opened || !location) {
      let message = errors.stale;
      if (location?.fxmlScope) {
        message = tr(
          "参照を確認できませんでした。再検索してください。FXML を外部で変更した場合は、先に「変更を再読み込み」を押してください。",
          "Could not verify this reference. Search again. If you changed the FXML outside Grove, use Refresh changes first.",
        );
      } else if (location?.javaSnapshot?.purpose === "facelets") {
        message = tr(
          "参照を確認できませんでした。再検索してください。XHTML を外部で変更した場合は、先に「変更を再読み込み」を押してください。",
          "Could not verify this reference. Search again. If you changed the XHTML outside Grove, use Refresh changes first.",
        );
      } else if (location?.javaSnapshot?.purpose === "hierarchy") {
        message = tr(
          "解析後に Java ファイルが変わりました。階層を更新してください。",
          "Java files changed after analysis. Refresh the hierarchy.",
        );
      } else if (location?.javaSnapshot?.purpose === "springBeans") {
        message = tr(
          "検索後に Java ファイルが変わりました。Spring Bean の候補を再検索してください。",
          "Java files changed after the search. Search for Spring bean candidates again.",
        );
      } else if (location?.javaSnapshot?.purpose === "springPointcuts") {
        message = tr(
          "検索後に Java ファイルが変わりました。ポイントカットの宣言を探し直してください。",
          "Java files changed after the search. Look up the pointcut declaration again.",
        );
      } else if (location?.javaSnapshot?.purpose === "cdi") {
        message = tr(
          "検索範囲の Java ファイルが変わりました。CDI の注入先を再検索してください。",
          "Java files in this scope changed. Search for CDI injection targets again.",
        );
      } else if (location?.javaSnapshot?.purpose === "kafkaTopics") {
        message = tr(
          "検索後に Java ファイルが変わりました。Kafka トピックを再検索してください。",
          "Java files changed after the search. Search for Kafka topics again.",
        );
      } else if (location?.javaSnapshot?.purpose === "hql") {
        message = tr(
          "検索後に Java ファイルが変わりました。名前付き HQL の宣言先を調べ直してください。開いているファイルを外部で変更した場合は、先に「変更を再読み込み」を押してください。",
          "Java files changed after the search. Find named HQL declarations again. If you changed the open file outside Grove, use Refresh changes first.",
        );
      } else if (location?.javaSnapshot?.purpose === "jakartaFind") {
        message = tr(
          "検索後に Java ファイルが変わりました。Jakarta Data の @Find 引数を調べ直してください。開いているリポジトリーを外部で変更した場合は、先に「変更を再読み込み」を押してください。",
          "Java files changed after the search. Inspect Jakarta Data @Find parameters again. If you changed the open repository outside Grove, use Refresh changes first.",
        );
      } else if (location?.javaSnapshot?.purpose === "jspBean") {
        message = tr(
          "参照を確認できませんでした。Bean 宣言を再検索してください。JSP を外部で変更した場合は、先に「変更を再読み込み」を押してください。",
          "Could not verify this reference. Search for the bean declaration again. If the JSP changed outside Grove, use Refresh changes first.",
        );
      } else if (location?.javaSnapshot?.purpose === "servlet") {
        message = tr(
          "参照を確認できませんでした。再検索してください。web.xml を外部で変更した場合は、先に「変更を再読み込み」を押してください。",
          "Could not verify this reference. Search again. If web.xml changed outside Grove, use Refresh changes first.",
        );
      } else if (location?.javaSnapshot) {
        message = tr(
          "対象範囲の Java ファイルが変わりました。派生クエリのプロパティを調べ直してください。",
          "Java files in the search scope changed. Find derived query properties again.",
        );
      }
      report(message);
      return false;
    }
    if ("webpackAliasChanged" in opened) {
      report(
        tr(
          "Webpack の設定や移動先が変わりました。再検索してください。",
          "The Webpack configuration or destination changed. Search again.",
        ),
      );
      return false;
    }
    if ("symbolConfigChanged" in opened) {
      report(
        tr(
          "TypeScript の設定が変わりました。再検索してください。",
          "The TypeScript configuration changed. Search again.",
        ),
      );
      return false;
    }
    if ("symbolScopeChanged" in opened) {
      report(
        tr(
          "TypeScript の検索対象が変わりました。再検索してください。",
          "The TypeScript search scope changed. Search again.",
        ),
      );
      return false;
    }
    if (!canJump()) return false;

    const showLocation = () => {
      if (location.session !== id) navigate(location.session);
      else recordCurrentLocation();
      dirty.current = false;
      setBookmarkJump(undefined);
      requestedFileOpen.current = undefined;
      setDirectory(parentDirectory(location.path));
      setEditing(true);
      selectFile(location.path);
      setFileLocation({
        key: openTextPreview(location.path, opened.content, location.session),
        line: location.line,
        column: location.column,
        excerpt,
      });
      rememberFile(location.path, true, location.session);
      recordLocation(
        {
          path: location.path,
          line: location.line,
          column: location.column ?? 1,
          kind: "viewed",
        },
        location.version ?? (() => textVersion(opened.content)),
        location.session,
      );
      if (location.session !== id || !meta?.files.includes(location.path)) {
        requestedInspection.current = { sessionId: location.session };
        invalidateGit((version) => version + 1);
      }
      report("");
      showModal("");
    };
    if (fromDesktop) flushSync(showLocation);
    else showLocation();
    return true;
  }
  async function takeDesktopOpen(signal: AbortSignal) {
    const request = pendingLocation.current;
    const target = await call("takeDesktopOpen");
    if (signal.aborted) return false;
    if (!target) {
      setAwaitingStartupCommand(false);
      return false;
    }
    setDesktopOpenNotice("");
    let interrupted: string | undefined;
    if (request !== pendingLocation.current) {
      interrupted = desktopOpenErrors.cancelled;
    } else if (target.kind === "location" || target.kind === "comparison") {
      interrupted = desktopOpenPauseReason(
        !!modal || independentDialogOpen || comparisonOpen.current,
        composingTarget.current,
      );
      if (target.kind === "comparison") {
        if (!interrupted) {
          comparisonOpen.current = true;
          setAwaitingStartupCommand(false);
          setDesktopComparison(target.files);
        }
      } else if (!interrupted) {
        await openWorktreeLocation(
          target.location,
          undefined,
          signal,
          setDesktopOpenNotice,
          desktopOpenErrors,
          (message) => {
            interrupted = message;
          },
        );
      }
    } else if (target.kind === "comparison-unavailable") {
      setDesktopOpenNotice(
        tr(
          "比較するファイルを読み込めません。リンクではない 8 MiB 以下の UTF-8 テキストを指定し、もう一度実行してください。",
          "Cannot read the comparison files. Use regular UTF-8 text files up to 8 MiB each without links and try again.",
        ),
      );
    } else {
      setDesktopOpenNotice(
        target.kind === "queue-full"
          ? tr(
              "端末からの要求が多すぎます。必要なコマンドを再実行してください。",
              "There were too many terminal requests. Run your command again.",
            )
          : tr(
              "端末で指定したファイルを開けません。Grove のセッションの作業ツリー内にあるファイルを指定してください。",
              "Could not open the file from the terminal. Specify a file in a Grove session worktree.",
            ),
      );
    }
    if (interrupted && !signal.aborted) {
      // Only the current queue is cleared. A request sent after seeing the
      // notice can therefore be processed even if this drain is still active.
      await call("discardDesktopOpen");
      if (!signal.aborted) setDesktopOpenNotice(interrupted);
    }
    return true;
  }
  useDesktopOpen(loadedSessions !== undefined, takeDesktopOpen, () => {
    setAwaitingStartupCommand(false);
    setDesktopOpenNotice(desktopOpenErrors.unreadable);
  });
  function openMarkdownLink(
    path: string,
    findLine: MarkdownLinkLocation["findMarkdownLine"],
    signal: AbortSignal,
    report: (message: string) => void,
  ) {
    return openWorktreeLocation(
      { session: id, path, findMarkdownLine: findLine },
      undefined,
      signal,
      report,
      markdownLinkErrors,
    );
  }
  function openRecentLocation(
    { path, line, column, version }: RecentLocation,
    report: (message: string) => void,
  ) {
    const errors =
      editing && current === path
        ? {
            ...recentLocationErrors,
            stale: tr(
              "記録した位置を確認できませんでした。一覧を閉じて「変更を再読み込み」で現在のファイルを更新してください。",
              "Could not verify the saved location. Close this list and use Refresh changes to update the current file.",
            ),
          }
        : recentLocationErrors;
    return openWorktreeLocation(
      { session: id, path, line, column, version },
      undefined,
      undefined,
      report,
      errors,
    );
  }
  const reviewFailure =
    !editing && (matchingComparison?.error || (!target && inspectionFailure));
  function retryCanvas() {
    if (reviewFailure) {
      setInspectionFailure("");
      setComparison(undefined);
      invalidateGit((version) => version + 1);
    } else {
      if (editing && (warning || preview?.encoding))
        requestedFileOpen.current = current;
      retryPreview();
    }
  }
  async function saveFile(
    text: string,
    position?: EditorPoint,
    prepareBookmarks?: BookmarkSavePreparation,
  ) {
    if (
      saving.current ||
      !editing ||
      !current ||
      preview?.key !== key ||
      preview.after === undefined ||
      preview.encoding
    )
      throw new Error(
        tr("現在のファイルを保存できません。", "Cannot save the current file."),
      );
    cancelReload();
    pendingLocation.current++;
    saving.current = true;
    try {
      const finishBookmarks = prepareBookmarks
        ? await prepareBookmarks()
        : undefined;
      const warning = await saveBuffer(id, current, preview.after, text);
      if (warning) {
        lastSaveWarning.current = {
          session: id,
          path: current,
          message: warning,
        };
        reportError(warning);
      } else {
        const lastWarning = lastSaveWarning.current;
        if (lastWarning?.session === id && lastWarning.path === current) {
          lastSaveWarning.current = undefined;
          reportError((message) =>
            message === lastWarning.message ? "" : message,
          );
        }
        if (position)
          recordLocation({ path: current, ...position, kind: "edited" }, () =>
            textVersion(text),
          );
      }
      setPreview((currentPreview) =>
        currentPreview?.key === key
          ? { ...preview, after: text }
          : currentPreview,
      );
      invalidateGit((version) => version + 1);
      if (!warning && finishBookmarks) await finishBookmarks();
    } finally {
      saving.current = false;
    }
  }
  function openView(isFile: boolean, path = "") {
    setBookmarkJump(undefined);
    const alreadyOpen =
      editing === isFile && (path === file || (warning && path === current));
    if (!alreadyOpen && !canLeaveFile()) return false;
    pendingLocation.current++;
    if (alreadyOpen) {
      if (isFile && path) {
        setDirectory(parentDirectory(path));
        if (!warning && previewReady) rememberFile(path);
        else requestedFileOpen.current = path;
      }
      reloadPreview();
      showModal("");
      return true;
    }
    recordCurrentLocation();
    dirty.current = false;
    requestedFileOpen.current = isFile && path ? path : undefined;
    // Never reuse a mutable buffer across A → B → A while B is loading.
    if (editing || isFile) setPreview(undefined);
    if (isFile && path) setDirectory(parentDirectory(path));
    setEditing(isFile);
    selectFile(path);
    showModal("");
    return true;
  }
  function openLineBookmark(bookmark: LineBookmark) {
    if (!lineBookmarks.isAvailable(bookmark.id)) return;
    if (
      (!editing || current !== bookmark.path || warning) &&
      !openView(true, bookmark.path)
    )
      return;
    pendingLocation.current++;
    setBookmarkJump({ session: id, bookmark });
  }
  const worktreePaths = meta?.files;
  const files = useMemo(
    () =>
      editing && worktreePaths ? directoryEntries(worktreePaths, dir) : [],
    [dir, editing, worktreePaths],
  );

  function cycleSession(back: boolean) {
    const { visibleSessions } = sessionRows(sessions, archive, inbox);
    const next = cycleTarget(visibleSessions, id, back);
    if (next !== undefined) navigate(next);
  }
  function compare(revision: string) {
    if (!canLeaveFile()) return;
    recordCurrentLocation();
    dirty.current = false;
    requestedFileOpen.current = undefined;
    setEditing(false);
    setBaseRevision(revision);
    setTargetRevision("");
    selectFile("");
    showModal("");
  }
  function openNote(note: Detail["notes"][number]) {
    if (!selectedSession) return;
    if (canLeaveFile()) {
      recordCurrentLocation();
      dirty.current = false;
      requestedFileOpen.current = undefined;
      setBaseRevision(note.base === selectedSession.base ? "" : note.base);
      // Keep the reviewed snapshot pinned even if a worktree refresh is in flight.
      setTargetRevision(note.target);
      setEditing(false);
      selectFile(note.path);
      setAnchor({ ...note });
      return true;
    }
  }
  function editedPath(paths: string[]) {
    if (
      editing &&
      current &&
      paths.includes(current) &&
      (dirty.current || saving.current)
    )
      return current;
  }
  function refreshGitStatus() {
    requestedInspection.current = { sessionId: id };
    invalidateGit((version) => version + 1);
  }
  function worktreeFilesChanged(paths: string[], onReloaded?: () => void) {
    const reloading =
      editing && current && paths.includes(current)
        ? reloadPreview(onReloaded)
        : undefined;
    refreshGitStatus();
    return reloading;
  }
  function refreshChanges() {
    reloadPreview();
    setTargetRevision("");
    if (!isSinceReview(baseRevision, readReviewPoint(id), !!target))
      setBaseRevision("");
    refreshGitStatus();
  }
  return {
    sessions,
    id,
    selectedSession,
    modal,
    showModal,
    error,
    reportError,
    desktopComparison,
    closeDesktopComparison: () => {
      pendingLocation.current++;
      comparisonOpen.current = false;
      setDesktopComparison(undefined);
    },
    desktopOpenNotice,
    clearDesktopOpenNotice: () => setDesktopOpenNotice(""),
    archive,
    inbox,
    setInbox,
    showArchive,
    activateSession,
    detail,
    historyCursor,
    setHistoryCursor,
    meta,
    fileListFailed: !!inspectionFailure,
    tip,
    setTip,
    baseRevision,
    setBaseRevision,
    target,
    setTargetRevision,
    changes,
    unsupportedChanges,
    comparisonReady,
    editing,
    dir,
    setDirectory,
    updating: updating || comparing,
    navigate,
    active,
    current,
    openView,
    lineBookmarks: { ...lineBookmarks, open: openLineBookmark },
    openWorktreeLocation,
    openRunningProgram,
    files,
    recentFiles,
    recentLocations,
    openRecentLocation,
    cycleSession,
    compare,
    openNote,
    refreshChanges,
    editedPath,
    worktreeFilesChanged,
    refreshGitStatus,
    canStageConflict: (path: string) =>
      !editing || current !== path || (!dirty.current && !saving.current),
    canvas: {
      id,
      current,
      projectFiles: editing ? meta?.files : undefined,
      projectRevision: editing ? meta?.rev : undefined,
      historyPoints: editing && known ? detail.points : undefined,
      renameWorkspace:
        editing &&
        !preview?.encoding &&
        selectedSession &&
        !selectedSession.archived
          ? {
              worktree: selectedSession.cwd,
              editedPath,
              filesChanged: (paths: string[]) =>
                worktreeFilesChanged(paths, () => {
                  if (document.activeElement === document.body)
                    focusEditor.current?.();
                }),
            }
          : undefined,
      preview,
      previewReady,
      key,
      isImage,
      isJfr,
      isJavaArchive,
      recordOpenedFile,
      binaryOpened: () => {
        if (!current) return;
        setOpenedBinaryKey(key);
        recordOpenedFile(current);
      },
      readingSnapshot,
      sqliteOpened: () => {
        if (
          !id ||
          !current ||
          preview?.key !== key ||
          !preview.sqlite ||
          preview.sqliteOpened
        )
          return;
        setPreview((displayed) =>
          displayed === preview
            ? { ...preview, sqliteOpened: true }
            : displayed,
        );
        recordOpenedFile(current);
      },
      reloadPreview,
      imageOpened: () => {
        if (
          !id ||
          !current ||
          preview?.key !== key ||
          preview.sqlite ||
          preview.imageDecoded
        )
          return;
        setPreview((displayed) =>
          displayed === preview
            ? { ...preview, imageDecoded: true }
            : displayed,
        );
        recordOpenedFile(current);
      },
      fileLocation: fileLocation?.key === key ? fileLocation : undefined,
      lineBookmarks:
        editing && !compiled && !isJavaArchive && !preview?.encoding
          ? {
              store: lineBookmarks,
              recordJump: recordBookmarkJump,
              jump:
                bookmarkJump?.session === id &&
                bookmarkJump.bookmark.path === current
                  ? bookmarkJump
                  : undefined,
              finishJump: (request: LineBookmarkJump) => {
                setBookmarkJump((pending) =>
                  pending === request ? undefined : pending,
                );
              },
            }
          : undefined,
      openWorktreeLocation,
      openMarkdownLink,
      readEditorPosition,
      focusEditor,
      hasUnsupportedChanges: unsupportedChanges.length > 0,
      comparing: comparing || (!!id && !meta && !target && !inspectionFailure),
      warning: reviewFailure || warning,
      retryCanvas,
      canChooseEncoding,
      encodingError,
      openWithEncoding,
      reopenAttempt,
      setWarning,
      anchor:
        anchor?.base === base &&
        anchor.target === rev &&
        anchor.path === current
          ? anchor
          : undefined,
      rev,
      worktreeHead: !target && meta?.rev === rev ? meta?.originHead : undefined,
      reviewCoverageTarget:
        known &&
        !editing &&
        !selectedSession?.archived &&
        !target &&
        meta?.rev === rev
          ? rev
          : undefined,
      compiled,
      dirty,
      editing,
      saveFile,
      base,
      previous,
      modeChange: editing ? undefined : selectedChange?.modeChange,
    },
  };
}
