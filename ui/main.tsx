import type { RunningProgram } from "../src/modules/runningPrograms/summary.ts";
import { RunningPrograms } from "./features/runningPrograms/RunningPrograms.tsx";
import type { RunPanelSelection } from "./features/runningPrograms/runPanelFocus.ts";
import { LocalWorkItems } from "./features/review/LocalWorkItems.tsx";
import { ActivePlugins } from "./features/plugins/bundled.ts";
import { Manager } from "./features/plugins/Manager.tsx";
import { usePlugins } from "./features/plugins/registry.ts";
import { Plan } from "./features/planning/Plan.tsx";
import {
  PluginResult,
  type Invocation,
} from "./features/plugins/PluginResult.tsx";
import {
  SessionRecovery,
  usePendingSessions,
} from "./features/sessions/SessionRecovery.tsx";
import { FileStaging } from "./features/fileStaging/FileStaging.tsx";
import { ReviewPractice } from "./features/review/ReviewPractice.tsx";
import { ReviewToolbar } from "./features/review/ReviewToolbar.tsx";
import { SessionForm } from "./features/sessions/SessionForm.tsx";
import { SessionList } from "./features/sessions/SessionList.tsx";
import { sessionContexts } from "./features/sessions/sessionContext.ts";
import { Settings } from "./features/settings/Settings.tsx";
import { NearbyFiles } from "./features/workspace/NearbyFiles.tsx";
import { RecentFilesList } from "./features/workspace/RecentFilesList.tsx";
import { RecentLocationsList } from "./features/workspace/RecentLocationsList.tsx";
import { EditorCanvas } from "./features/workspace/EditorCanvas.tsx";
import { QuarkusDevControl } from "./features/quarkusDev/QuarkusDevControl.tsx";
import { TomcatWarControl } from "./features/tomcatWar/TomcatWarControl.tsx";
import { VitePreviewControls } from "./features/vitePreview/VitePreviewControls.tsx";
import { KubernetesPodsPanel } from "./features/kubernetes/KubernetesPodsPanel.tsx";
import { JfrView } from "./features/jfr/JfrView.tsx";
import { SnippetLibrary } from "./features/editor/SnippetLibrary.tsx";
import { BinaryComparison } from "./features/editor/BinaryComparison.tsx";
import { TextComparison } from "./features/editor/TextComparison.tsx";
import { CommandLineComparison } from "./features/editor/CommandLineComparison.tsx";
import {
  activityPane,
  columns,
  sidebar,
  terminalPane,
} from "./features/workspace/layout.ts";
import { useWorkspace } from "./features/workspace/useWorkspace.ts";
import { useWorkspaceKeys } from "./features/workspace/useWorkspaceKeys.ts";
import { ComposeConfigPanel } from "./features/compose/ComposeConfigPanel.tsx";
import { ComposeServices } from "./features/compose/ComposeServices.tsx";
import { FlywaySqlPanel } from "./features/flyway/FlywaySqlPanel.tsx";
import { SpringInitializrPanel } from "./features/springInitializr/SpringInitializrPanel.tsx";
import { SpringCronPanel } from "./features/springCron/SpringCronPanel.tsx";
import { WordImportPanel } from "./features/wordImport/WordImportPanel.tsx";
import { RunTasks } from "./features/build/RunTasks.tsx";
import "./features.css";
import {
  lazy,
  Suspense,
  useCallback,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { createRoot } from "react-dom/client";
import { Activity } from "./features/activity/Activity.tsx";
import { BranchComparison } from "./features/review/BranchComparison.tsx";
import { GitRevisionComparison } from "./features/review/GitRevisionComparison.tsx";
import { Grip } from "./features/workspace/Grip.tsx";
import { short, usePref } from "./shared/common.tsx";
import {
  Command,
  Debug,
  FolderOpen,
  GitBranch,
  GitCommitHorizontal,
  History,
  PanelsTopLeft,
  PluginsIcon,
  RefreshCw,
  Run,
  Search,
  Settings2,
  ScratchIcon,
  SquareStack,
  TerminalSquare,
} from "./shared/icons.ts";
import { english, ja, tr } from "./shared/ja.ts";
import { Modal, ModalNoticeContext } from "./shared/Modal.tsx";
import { Palette } from "./features/search/Palette.tsx";
import { NextRoutes } from "./features/nextRoutes/NextRoutes.tsx";
import { WorktreeSearch } from "./features/search/WorktreeSearch.tsx";
import {
  type Action,
  compareGitCommits,
  compareBinaryCommand,
  compareTextsCommand,
  createFlywaySql,
  reviewPractice,
  createSpringProject,
  goToFile,
  importWordCommand,
  nearbyFiles,
  runningProgramsCommand,
  scratchNotes,
} from "./features/settings/keyboard.ts";
import { useKeyboardSettings } from "./features/settings/useKeyboardSettings.ts";
import type { Result } from "./features/search/search.ts";
import "./style.css";
import { Tree } from "./features/workspace/Tree.tsx";
import { pruneReviews } from "./shared/reviewStorage.ts";

pruneReviews();
document.documentElement.lang = english ? "en" : "ja";
const Shell = lazy(() => import("./features/terminal/Terminal.tsx"));
const ScratchNotes = lazy(async () => {
  try {
    if (!english) await import("monaco-editor/nls/lang/ja.js");
    return await import("./features/scratch/ScratchNotes.tsx");
  } catch {
    return { default: ScratchLoadStatus };
  }
});

function ScratchLoadStatus({
  close,
  loading,
}: {
  close: () => void;
  loading?: boolean;
}) {
  return (
    <Modal title={ja(scratchNotes)} close={close}>
      <section className="dialog grid w-[min(470px,calc(100vw-1rem))]! gap-3">
        {loading ? (
          <output>
            {tr("スクラッチを読み込み中…", "Loading scratch notes…")}
          </output>
        ) : (
          <p role="alert">
            {tr(
              "スクラッチを読み込めませんでした。作業を保存してから Grove を再起動してください。",
              "Could not load scratch notes. Save your work and restart Grove.",
            )}
          </p>
        )}
        <button type="button" onClick={close}>
          {tr("閉じる", "Close")}
        </button>
      </section>
    </Modal>
  );
}

const STATUS_HASH_LENGTH = 8;

function App() {
  const [gradleRevision, refreshGradleDebug] = useState(0);
  const [tool, setTool] = useState<
    | typeof scratchNotes
    | typeof compareBinaryCommand
    | typeof compareTextsCommand
  >();
  const {
    sessions,
    id,
    selectedSession,
    modal,
    showModal,
    error,
    reportError,
    desktopComparison,
    closeDesktopComparison,
    desktopOpenNotice,
    clearDesktopOpenNotice,
    archive,
    inbox,
    setInbox,
    showArchive,
    activateSession,
    detail,
    historyCursor,
    setHistoryCursor,
    meta,
    fileListFailed,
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
    updating,
    navigate,
    active,
    current,
    openView,
    lineBookmarks,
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
    canStageConflict,
    canvas,
  } = useWorkspace(!!tool);
  const [programToOpen, setProgramToOpen] = useState<RunningProgram>();
  if (programToOpen && (programToOpen.sessionId !== id || modal || tool))
    setProgramToOpen(undefined);
  const runSelection = useMemo<RunPanelSelection | undefined>(
    () =>
      programToOpen && {
        program: programToOpen,
        finish: (message) => {
          setProgramToOpen(undefined);
          if (message) reportError(message);
        },
      },
    [programToOpen, reportError],
  );
  const reviewedDiff =
    !editing &&
    comparisonReady &&
    canvas.previewReady &&
    canvas.preview?.key === canvas.key &&
    canvas.preview.before !== undefined
      ? canvas.preview
      : undefined;
  const reviewedFile =
    reviewedDiff && changes.find((change) => change.path === current);
  const recordedComparison =
    !!selectedSession &&
    (canvas.base === selectedSession.base ||
      detail.points.some((point) => point.rev === canvas.base));
  const workItemSelection =
    reviewedFile?.version &&
    reviewedDiff?.before !== undefined &&
    recordedComparison
      ? {
          base: canvas.base,
          target: canvas.rev,
          path: reviewedFile.path,
          oldPath: reviewedFile.oldPath,
          status: reviewedFile.status,
          version: reviewedFile.version,
          before: reviewedDiff.before,
          after: reviewedDiff.after,
        }
      : undefined;
  const [fileToFocus, setFileToFocus] = useState<{
    session: string;
    path: string;
  }>();
  const focusBeforeFileOpen = useRef<Element | null>(null);
  if (
    fileToFocus &&
    (!editing || id !== fileToFocus.session || current !== fileToFocus.path)
  )
    setFileToFocus(undefined);
  useLayoutEffect(() => {
    focusBeforeFileOpen.current = fileToFocus ? document.activeElement : null;
  }, [fileToFocus]);
  const claimFileOpenFocus = useCallback(() => {
    const origin = focusBeforeFileOpen.current;
    focusBeforeFileOpen.current = null;
    return origin !== null && document.activeElement === origin;
  }, []);

  function openAndFocusFile(path: string) {
    if (openView(true, path) && (!editing || current !== path))
      setFileToFocus({ session: id, path });
  }

  const plugins = usePlugins(selectedSession?.repo);
  const { actions: pluginCommands } = plugins;
  const pluginResults = useMemo(
    () =>
      pluginCommands.map(({ label, id }) => ({
        type: "Plugin",
        id,
        label,
      })),
    [pluginCommands],
  );
  const [pluginRequest, setPluginRequest] = useState<Invocation>();
  const comparisonKey = JSON.stringify([id, canvas.base, canvas.rev]);
  if (
    pluginRequest &&
    (modal !== "Plugin" || pluginRequest.comparisonKey !== comparisonKey)
  )
    setPluginRequest(undefined);
  const registration = usePendingSessions(reportError);
  const [showRepoPath, setShowRepoPath] = useState(false);
  const [runningViteSession, setRunningViteSession] = useState<string>();
  const viteRunning = runningViteSession === id;
  const viteTitle = viteRunning
    ? tr("Vite プレビュー（実行中）", "Vite preview (running)")
    : tr("Vite プレビュー", "Vite preview");
  const [viteSession, setViteSession] = useState<string>();
  const [name, setDialogName] = useState("");
  const [springRepository, setSpringRepository] = useState<string>();
  const { bindings, paletteBindings, presetAliases, saveKeyboardSettings } =
    useKeyboardSettings();
  const [left, setSidebarWidth] = usePref("left", sidebar.initial),
    [middle, setActivityWidth] = usePref("middle", activityPane.initial),
    [bottom, setTerminalHeight] = usePref("bottom", terminalPane.initial);
  const [terminal, toggleTerminal] = usePref("terminal", false),
    [split, setSplit] = usePref("split", true);
  const [openedTerminals, setOpenedTerminals] = useState<string[]>([]);
  if (
    terminal &&
    selectedSession &&
    !openedTerminals.includes(selectedSession.id)
  )
    setOpenedTerminals([...openedTerminals, selectedSession.id]);
  function action(command: Action) {
    showModal("");
    switch (command) {
      case scratchNotes:
      case compareBinaryCommand:
      case compareTextsCommand:
        setTool(command);
        break;
      case "Find in worktree":
      case "Run tasks":
        showModal(command);
        break;
      case "Refresh changes":
        refreshChanges();
        break;
      case "New session":
        registration.refresh();
        setDialogName("");
        setSpringRepository(undefined);
        showModal(command);
        break;
      case "Focus prompt":
        requestAnimationFrame(() => document.getElementById("prompt")?.focus());
        break;
      case "Toggle terminal":
        toggleTerminal((visible) => !visible);
        break;
      case "Files":
      case "Review":
        openView(command === "Files");
        break;
      default:
        showModal(command);
    }
  }

  const replacementInProgress = useRef(false);
  const flywayWritingSession = useRef<string | undefined>(undefined);
  const springCreating = useRef(false);
  const commandPaletteButton = useRef<HTMLButtonElement>(null);
  function closeModal() {
    if (modal === createSpringProject && springCreating.current) return;
    if (modal === createFlywaySql && flywayWritingSession.current === id)
      return;
    if (modal === "Find in worktree" && replacementInProgress.current) return;
    if (modal !== "Plugins" || !plugins.saving) showModal("");
    if (
      modal === "Kubernetes Pod" ||
      modal === importWordCommand ||
      tool === compareBinaryCommand ||
      tool === compareTextsCommand
    )
      requestAnimationFrame(() => {
        const active = document.activeElement;
        if (
          !active ||
          active === document.body ||
          active.closest("dialog.veil")
        )
          commandPaletteButton.current?.focus();
      });
  }

  useWorkspaceKeys({
    modal: desktopComparison ? compareTextsCommand : (tool ?? modal),
    bindings,
    presetAliases,
    action,
    cycleSession,
    dismiss: () => {
      if (tool || desktopComparison) return;
      closeModal();
      if (
        modal !== "Recent locations" &&
        modal !== reviewPractice &&
        modal !== importWordCommand
      )
        reportError("");
    },
  });
  function runPluginCommand(commandId: string | undefined) {
    const selected = pluginCommands.find((command) => command.id === commandId);
    if (!selected) return;
    const access = selected.entry.plugin.permissions;
    const needsChanges = access.includes("changes");
    if (needsChanges && unsupportedChanges.length) {
      reportError(
        tr(
          "UTF-8 で読めない変更パスをプラグインに渡せません。",
          "Can't pass changed paths that aren't valid UTF-8 to plugins.",
        ),
      );
      return;
    }
    if (
      (needsChanges && !comparisonReady) ||
      (access.includes("session") && !selectedSession)
    ) {
      reportError(
        tr(
          "セッションを選択し、比較が完了してから実行してください。",
          "Select a session and wait for the comparison.",
        ),
      );
      return;
    }
    setPluginRequest({
      entry: selected.entry,
      command: selected.command.id,
      comparisonKey,
      context: {
        session: selectedSession && {
          name: selectedSession.name,
          state: selectedSession.state,
        },
        changes: needsChanges
          ? changes.map(({ path, status }) => ({ path, status }))
          : undefined,
      },
    });
    showModal("Plugin");
  }

  function pick(result: Result) {
    showModal("");
    if (result.type === "Plugin") runPluginCommand(result.id);
    else if (result.type === "Command") action(result.label as Action);
    else if (result.id) navigate(result.id, result.seq);
    else if (result.type === "File") openView(true, result.label);
    else {
      const matchingSession =
        result.type === "Worktree" &&
        sessions.find((session) => session.cwd === result.label);
      if (matchingSession) navigate(matchingSession.id);
      else {
        setDialogName(result.label);
        showModal(result.type);
      }
    }
  }
  const desktopNotice = desktopOpenNotice ? (
    <div className="toast flex items-start gap-2">
      <span role="alert" className="min-w-0">
        {desktopOpenNotice}
      </span>
      <button
        type="button"
        className="shrink-0"
        aria-label={tr("端末の案内を閉じる", "Dismiss terminal notice")}
        onClick={clearDesktopOpenNotice}
      >
        ×
      </button>
    </div>
  ) : null;
  const operationNotice = error ? (
    <button type="button" className="toast" onClick={() => reportError("")}>
      {error} ×
    </button>
  ) : null;
  const settingsTitle = tr("設定", "Settings");
  const modalTitle = modal === "Key bindings" ? settingsTitle : ja(modal);
  const workspace = (
    <main className="grid h-screen grid-rows-[auto_minmax(0,1fr)_26px] overflow-hidden">
      <header className="bar relative min-h-[47px] flex-wrap gap-y-1 border-0 border-b border-solid border-grove-line bg-[#181c1a] px-[13px] max-[800px]:px-2 max-[800px]:py-1">
        <div className="bar max-w-[max(32%,350px)] max-[800px]:w-full max-[800px]:max-w-none">
          <div className="brand shrink-0">
            <PanelsTopLeft /> Grove
          </div>
          <button
            type="button"
            onClick={() => action("New session")}
            onFocus={(event) =>
              setShowRepoPath(event.currentTarget.matches(":focus-visible"))
            }
            onBlur={() => setShowRepoPath(false)}
            onKeyDown={(event) => {
              if (event.key === "Escape" && !event.nativeEvent.isComposing)
                setShowRepoPath(false);
            }}
            title={selectedSession?.repo}
            aria-label={
              selectedSession
                ? `${ja("New session")} · ${selectedSession.repo}`
                : undefined
            }
          >
            <FolderOpen />
            <span className="ellipsis">
              {selectedSession
                ? short(selectedSession.repo)
                : tr("リポジトリを開く", "Open repository")}
            </span>
            {selectedSession && showRepoPath && (
              <span
                aria-hidden="true"
                className="pointer-events-none absolute top-full left-2 z-20 max-w-[90vw] rounded border border-solid border-grove-line bg-[#181c1a] p-2 whitespace-normal [overflow-wrap:anywhere]"
              >
                {selectedSession.repo}
              </span>
            )}
          </button>
          {registration.pending.length > 0 && (
            <button
              type="button"
              className="shrink-0"
              onClick={() => action("New session")}
            >
              {tr("復旧", "Recovery")} ({registration.pending.length})
            </button>
          )}
        </div>
        <div className="bar min-[800px]:flex-1 flex-wrap justify-end max-[800px]:w-full max-[900px]:gap-1 max-[900px]:[&>button]:px-1 [&>button:not(.search)]:shrink-0">
          <button
            type="button"
            className="search"
            aria-label={ja("Search everywhere")}
            title={`${ja("Search everywhere")} (⇧ ⇧)`}
            onClick={() => showModal("Search everywhere")}
          >
            <Search />
            <span className="max-[900px]:hidden">
              {ja("Search everywhere")}
            </span>
            <span className="min-[900px]:hidden">{tr("検索", "Search")}</span>
            <kbd className="max-[900px]:hidden">⇧ ⇧</kbd>
          </button>
          <button
            type="button"
            disabled={!selectedSession || !!selectedSession.archived}
            onClick={() => showModal("Dependencies")}
          >
            {tr("依存関係", "Dependencies")}
          </button>
          <button
            type="button"
            title={ja("Run tasks")}
            data-testid="run-tasks"
            disabled={!selectedSession}
            onClick={() => showModal("Run tasks")}
          >
            <Run />
          </button>
          <button
            type="button"
            title={ja(runningProgramsCommand)}
            aria-label={ja(runningProgramsCommand)}
            aria-haspopup="dialog"
            onClick={() => action(runningProgramsCommand)}
          >
            <Debug aria-hidden="true" />
          </button>
          <button
            type="button"
            title={ja("Open JFR recording")}
            aria-label={ja("Open JFR recording")}
            disabled={!selectedSession}
            onClick={() => action("Open JFR recording")}
          >
            JFR
          </button>
          <button
            type="button"
            ref={commandPaletteButton}
            title={ja("Commands")}
            onClick={() => showModal("Commands")}
          >
            <Command />
          </button>
          <button
            type="button"
            title={ja("Toggle terminal")}
            className={terminal ? "selected" : ""}
            onClick={() => toggleTerminal(!terminal)}
          >
            <TerminalSquare />
          </button>
          <button
            type="button"
            aria-label={ja(scratchNotes)}
            title={ja(scratchNotes)}
            onClick={() => action(scratchNotes)}
          >
            <ScratchIcon />
            <span className="max-[1100px]:hidden">{ja(scratchNotes)}</span>
          </button>
          <button
            type="button"
            aria-label={ja("Plugins")}
            title={ja("Plugins")}
            onClick={() => showModal("Plugins")}
          >
            <PluginsIcon />
          </button>
          <button
            type="button"
            title={settingsTitle}
            data-testid="settings"
            onClick={() => showModal("Key bindings")}
          >
            <Settings2 />
          </button>
        </div>
      </header>
      <div
        className="layout grid min-h-0"
        style={{
          gridTemplateColumns: columns(left, middle),
        }}
      >
        <aside>
          <SessionList
            sessions={sessions}
            id={id}
            archive={archive}
            inbox={inbox}
            setInbox={setInbox}
            showArchive={showArchive}
            navigate={navigate}
            create={() => action("New session")}
            rename={(name) => {
              setDialogName(name);
              showModal("Rename");
            }}
          />
          <div className="tabs">
            <button
              type="button"
              className={!editing ? "active" : ""}
              onClick={() => openView(false)}
            >
              {tr("変更", "Changes")}{" "}
              {changes.length + unsupportedChanges.length}
            </button>
            <button
              type="button"
              className={editing ? "active" : ""}
              onClick={() => openView(true)}
            >
              {tr("ファイル", "Files")}
            </button>
            {selectedSession && (
              <FileStaging
                key={id}
                session={id}
                worktree={selectedSession.cwd}
                disabled={
                  !!selectedSession.archived ||
                  active ||
                  !!detail.pendingOutcome
                }
                refreshIndex={refreshGitStatus}
              />
            )}
            <div className="ml-auto flex flex-wrap gap-[3px]">
              <button
                type="button"
                title={ja("Recent files")}
                aria-label={ja("Recent files")}
                disabled={!selectedSession}
                onClick={() => showModal("Recent files")}
              >
                <History aria-hidden="true" />
              </button>
              <button
                type="button"
                aria-label={ja(compareGitCommits)}
                title={ja(compareGitCommits)}
                disabled={!selectedSession}
                onClick={() => action(compareGitCommits)}
              >
                <SquareStack aria-hidden="true" />
              </button>
              <button
                type="button"
                title={ja("Refresh changes")}
                onClick={() => action("Refresh changes")}
              >
                <RefreshCw />
              </button>
            </div>
          </div>
          <Tree
            review={{
              session: id,
              base: canvas.base,
              defaultBase: selectedSession?.base ?? "",
              target: comparisonReady ? canvas.rev : "",
              pinnedTarget: !!target,
              from: compare,
            }}
            key={JSON.stringify([id, editing])}
            editing={editing}
            changes={changes}
            unsupportedPaths={
              editing ? meta?.unsupportedPaths : unsupportedChanges
            }
            files={files}
            bookmarks={
              selectedSession && {
                session: id,
                lineBookmarks,
                availableFiles: meta?.files,
                checkingFiles: updating || canvas.comparing,
                reportBackgroundFailure: (path, adding) => {
                  const name = selectedSession.name;
                  const sameName = sessions.some(
                    (session) => session.id !== id && session.name === name,
                  );
                  const label = sameName
                    ? `${name} (${selectedSession.cwd})`
                    : name;
                  reportError(
                    tr(
                      `「${label}」のブックマーク「${path}」を${adding ? "追加" : "解除"}できませんでした。該当セッションを開いて再試行してください。`,
                      `Couldn't ${adding ? "add" : "remove"} bookmark “${path}” in “${label}”. Open that session to try again.`,
                    ),
                  );
                },
              }
            }
            current={current}
            dir={dir}
            folder={setDirectory}
            view={openView}
          />
        </aside>
        <Grip
          label={tr("サイドバーの幅", "Sidebar width")}
          value={left}
          set={setSidebarWidth}
          min={sidebar.min}
          max={sidebar.max}
        />
        {selectedSession ? (
          <Activity
            onCreated={activateSession}
            promptShortcut={bindings["Focus prompt"]}
            key={id}
            detail={detail}
            session={selectedSession}
            until={historyCursor}
            page={setHistoryCursor}
            rev={meta?.rev || ""}
            open={(note) => {
              if (openNote(note) && note.side === "old") setSplit(true);
            }}
          />
        ) : (
          <div />
        )}
        <Grip
          label={tr("履歴の幅", "Activity width")}
          value={middle}
          set={setActivityWidth}
          min={activityPane.min}
          max={activityPane.max}
        />
        <section className="panel work">
          <ReviewToolbar
            session={id}
            partial={
              selectedSession &&
              !selectedSession.archived &&
              !active &&
              !detail.pendingOutcome
                ? { session: id, refresh: refreshChanges }
                : undefined
            }
            conflictResolution={
              selectedSession &&
              !selectedSession.archived &&
              !active &&
              !detail.pendingOutcome
                ? {
                    session: id,
                    cwd: selectedSession.cwd,
                    canStage: canStageConflict,
                    refresh: refreshChanges,
                  }
                : undefined
            }
            editing={editing}
            current={current}
            sessionName={selectedSession?.name}
            base={selectedSession?.base}
            worktree={meta?.rev}
            stagedChangesDiffer={meta?.stagedChangesDiffer}
            refreshAfterCommit={() => worktreeFilesChanged([])}
            split={split}
            divide={setSplit}
            old={baseRevision}
            target={target}
            from={setBaseRevision}
            to={setTargetRevision}
            tip={tip}
            points={detail.points}
            open={(path) => openView(true, path)}
            browseNearby={selectedSession && (() => action(nearbyFiles))}
            openLiquibaseLocation={(location, signal, report) =>
              openWorktreeLocation(location, undefined, signal, report, {
                unsaved: tr(
                  "変更を保存してから宣言を開いてください。",
                  "Save your changes before opening the declaration.",
                ),
                unreadable: tr(
                  "宣言を読み込めません。作業ツリーを確認してください。",
                  "Could not read the declaration. Check the worktree.",
                ),
                stale: tr(
                  "比較後にファイルが変わりました。比較し直してください。",
                  "The file changed after comparison. Compare again.",
                ),
              })
            }
          >
            <LocalWorkItems
              session={id}
              showing={!editing}
              source={{
                selection: workItemSelection,
                comparisonUnsupported: !!reviewedFile && !recordedComparison,
              }}
            />
            {selectedSession && !selectedSession.archived && (
              <>
                <TomcatWarControl key={id} session={id} />
                <QuarkusDevControl key={`quarkus-${id}`} session={id} />
              </>
            )}
            {selectedSession && !selectedSession.archived && (
              <button
                type="button"
                aria-label={viteTitle}
                title={viteTitle}
                aria-expanded={viteSession === id}
                className={viteSession === id ? "selected" : ""}
                onClick={() =>
                  setViteSession(viteSession === id ? undefined : id)
                }
              >
                Vite {viteRunning && <span className="text-[#58c794]">●</span>}
              </button>
            )}
          </ReviewToolbar>
          {selectedSession && !selectedSession.archived && (
            <VitePreviewControls
              key={id}
              session={id}
              expanded={viteSession === id}
              onRunningSession={setRunningViteSession}
              openException={(request) => void openWorktreeLocation(request)}
            />
          )}
          <ActivePlugins value={plugins.extensions}>
            <SnippetLibrary>
              <EditorCanvas
                split={split}
                canvas={canvas}
                runSelection={runSelection}
                gradleRevision={gradleRevision}
                claimOpenFocus={fileToFocus ? claimFileOpenFocus : undefined}
              />
            </SnippetLibrary>
          </ActivePlugins>
          {selectedSession && terminal && (
            <Grip
              vertical
              label={tr("ターミナルの高さ", "Terminal height")}
              value={bottom}
              set={setTerminalHeight}
              min={terminalPane.min}
              max={terminalPane.max}
            />
          )}
          {openedTerminals.map((sid) => (
            <div
              key={sid}
              hidden={!terminal || sid !== id}
              style={{ height: bottom, maxHeight: terminalPane.cap }}
            >
              <Suspense>
                <Shell id={sid} />
              </Suspense>
            </div>
          ))}
        </section>
      </div>
      <footer className="bar">
        <GitBranch />
        {meta?.branch === "(detached)"
          ? tr("ブランチ未選択", "Detached HEAD")
          : meta?.branch}
        <GitCommitHorizontal />
        {meta?.head.slice(0, STATUS_HASH_LENGTH)}
        {updating && <output>{tr("更新中…", "Refreshing…")}</output>}
        <span className="push ellipsis">{selectedSession?.cwd}</span>
      </footer>
      {tool === scratchNotes && (
        <Suspense
          fallback={
            <ScratchLoadStatus loading close={() => setTool(undefined)} />
          }
        >
          <ScratchNotes close={() => setTool(undefined)} />
        </Suspense>
      )}
      {tool === compareBinaryCommand && (
        <BinaryComparison
          onClose={() => {
            setTool(undefined);
            closeModal();
          }}
        />
      )}
      {tool === compareTextsCommand && (
        <TextComparison
          onClose={() => {
            setTool(undefined);
            closeModal();
          }}
        />
      )}
      {desktopComparison &&
        (desktopComparison.length === 0 ? (
          <TextComparison onClose={closeDesktopComparison} />
        ) : (
          <CommandLineComparison
            files={desktopComparison}
            onClose={closeDesktopComparison}
          />
        ))}
      {!tool && !desktopComparison && modal && (
        <Modal
          key={modal}
          title={modalTitle}
          close={closeModal}
          showOperationNotice={
            modal !== "Find in worktree" &&
            modal !== "TODO & FIXME" &&
            modal !== reviewPractice &&
            modal !== importWordCommand
          }
        >
          {modal === runningProgramsCommand ? (
            <RunningPrograms
              open={async (program, report) => {
                if (await openRunningProgram(program, report)) {
                  reportError("");
                  setProgramToOpen(program);
                }
              }}
            />
          ) : modal === "Plugins" ? (
            <Manager {...plugins} repo={selectedSession?.repo} />
          ) : modal === "Plugin" ? (
            pluginRequest ? (
              <PluginResult request={pluginRequest} />
            ) : (
              <section className="dialog">
                {tr("対象が変わりました", "Context changed")}
              </section>
            )
          ) : modal === compareGitCommits ? (
            selectedSession ? (
              <GitRevisionComparison
                key={id}
                session={id}
                base={selectedSession.base}
                sessionName={selectedSession.name}
                repository={selectedSession.repo}
                close={closeModal}
                openSession={activateSession}
                openRecovery={() => action("New session")}
              />
            ) : (
              <section className="dialog">
                {tr("セッションを選んでください", "Choose a session")}
              </section>
            )
          ) : modal === reviewPractice ? (
            <ReviewPractice close={closeModal} />
          ) : modal === "Dependencies" ? (
            <Plan key={id} id={id} sessions={sessions} navigate={navigate} />
          ) : modal === "Kubernetes Pod" ? (
            selectedSession && !selectedSession.archived ? (
              <KubernetesPodsPanel
                key={id}
                session={id}
                sessionName={selectedSession.name}
                close={closeModal}
              />
            ) : (
              <section className="dialog">
                {tr(
                  "作業中のセッションを選んでください。",
                  "Choose an active session.",
                )}
              </section>
            )
          ) : modal === "Open JFR recording" ? (
            <section className="dialog w-[min(960px,94vw)] p-0">
              <div className="flex max-h-[70vh] flex-col overflow-hidden">
                {selectedSession ? (
                  <JfrView key={id} session={id} />
                ) : (
                  <p className="px-4">
                    {tr("セッションを選んでください", "Choose a session")}
                  </p>
                )}
              </div>
              <div className="flex justify-end border-t border-grove-line px-4 py-2">
                <button
                  type="button"
                  aria-label={tr("JFR を閉じる", "Close JFR")}
                  onClick={closeModal}
                >
                  {tr("閉じる", "Close")}
                </button>
              </div>
            </section>
          ) : modal === "Inspect Docker Compose configuration" ? (
            selectedSession && !selectedSession.archived ? (
              <ComposeConfigPanel
                key={id}
                session={id}
                worktree={selectedSession.cwd}
                files={meta?.files ?? []}
                close={closeModal}
              />
            ) : (
              <section className="dialog">
                {tr(
                  "作業中のセッションを選んでください。",
                  "Choose an active session.",
                )}
              </section>
            )
          ) : modal === "Docker Compose services" ? (
            selectedSession && !selectedSession.archived ? (
              <ComposeServices
                key={id}
                session={id}
                worktree={selectedSession.cwd}
                close={closeModal}
              />
            ) : (
              <section className="dialog">
                {tr(
                  "作業中のセッションを選んでください。",
                  "Choose an active session.",
                )}
              </section>
            )
          ) : modal === createFlywaySql ? (
            selectedSession && !selectedSession.archived ? (
              <FlywaySqlPanel
                key={id}
                session={id}
                initialFolder={dir.replace(/\/$/, "") || "."}
                close={closeModal}
                onWriting={(writing) => {
                  if (writing) flywayWritingSession.current = id;
                  else if (flywayWritingSession.current === id)
                    flywayWritingSession.current = undefined;
                }}
                created={(path, open) => {
                  worktreeFilesChanged([path]);
                  if (open) openView(true, path);
                }}
                open={(path) => openView(true, path)}
              />
            ) : (
              <p className="dialog max-w-[calc(100vw-1rem)]">
                {tr(
                  "作業中のセッションを選んでください。",
                  "Choose an active session.",
                )}
              </p>
            )
          ) : modal === createSpringProject ? (
            <SpringInitializrPanel
              close={closeModal}
              onCreating={(creating) => {
                springCreating.current = creating;
              }}
              selectRepository={(path) => {
                action("New session");
                setSpringRepository(path);
              }}
            />
          ) : modal === "Spring cron preview" ? (
            <SpringCronPanel close={closeModal} />
          ) : modal === importWordCommand ? (
            <WordImportPanel close={closeModal} />
          ) : modal === "Run tasks" ? (
            selectedSession ? (
              <RunTasks
                quint={
                  meta && {
                    files: meta.files,
                    current,
                    open: (path) => openView(true, path),
                    events: detail.events,
                    observed: meta.rev,
                  }
                }
                key={id}
                id={id}
                repo={selectedSession.repo}
                points={detail.points}
                busy={active || !!selectedSession.archived}
                gradleStarted={(close) => {
                  refreshGradleDebug((revision) => revision + 1);
                  if (close) showModal("");
                }}
                done={() => {
                  setHistoryCursor(undefined);
                  showModal("");
                }}
              />
            ) : (
              <section className="dialog">
                {tr("セッションを選んでください", "Choose a session")}
              </section>
            )
          ) : modal === nearbyFiles ? (
            <NearbyFiles
              key={id}
              session={selectedSession}
              current={selectedSession && editing ? current : undefined}
              files={selectedSession && meta?.files}
              checking={updating || canvas.comparing}
              open={(path) => {
                if (editing && current === path) closeModal();
                else openAndFocusFile(path);
              }}
              close={closeModal}
            />
          ) : modal === "Recent files" ? (
            <RecentFilesList
              paths={recentFiles}
              files={meta?.files}
              checking={updating || canvas.comparing}
              current={editing && !canvas.warning ? current : undefined}
              loadingCurrent={!canvas.previewReady}
              open={(path) => openView(true, path)}
              showLocations={() => action("Recent locations")}
              close={closeModal}
            />
          ) : modal === "Recent locations" ? (
            <RecentLocationsList
              key={id}
              locations={recentLocations}
              open={openRecentLocation}
              showFiles={() => showModal("Recent files")}
              close={closeModal}
            />
          ) : modal === "Open Next.js file routes" ? (
            selectedSession ? (
              <NextRoutes
                key={id}
                session={id}
                scope={selectedSession.name}
                close={closeModal}
                open={(location, signal, report) =>
                  openWorktreeLocation(location, undefined, signal, report, {
                    unsaved: tr(
                      "一覧を閉じて編集中のファイルを保存してから、候補を選び直してください。",
                      "Close this list, save the current file, and choose a candidate again.",
                    ),
                    unreadable: tr(
                      "ソースを読み込めませんでした。作業ツリーを確認して一覧を再読み込みしてください。",
                      "Could not read the source. Check the worktree and refresh the list.",
                    ),
                    stale: tr(
                      "候補の条件が変更されました。再読み込みして選び直してください。",
                      "The candidate changed. Refresh the list and choose it again.",
                    ),
                  })
                }
              />
            ) : (
              <section className="dialog">
                {tr("セッションを選んでください", "Choose a session")}
              </section>
            )
          ) : modal === "Find in worktree" || modal === "TODO & FIXME" ? (
            selectedSession ? (
              <WorktreeSearch
                comments={modal === "TODO & FIXME"}
                key={id}
                session={id}
                scope={`${selectedSession.name} · ${sessionContexts(sessions).get(id) ?? short(selectedSession.repo)}`}
                worktree={selectedSession.cwd}
                error={error}
                clearError={() => reportError("")}
                open={openWorktreeLocation}
                replacement={{
                  writable: !active && !selectedSession.archived,
                  editedPath,
                  filesChanged: worktreeFilesChanged,
                  onBusy: (busy) => {
                    replacementInProgress.current = busy;
                  },
                }}
              />
            ) : (
              <section className="dialog">
                <p>
                  {tr(
                    "作業ツリーを検索するにはセッションを開いてください。",
                    "Open a session to search its worktree.",
                  )}
                </p>
                <button type="button" onClick={() => action("New session")}>
                  {ja("New session")}
                </button>
              </section>
            )
          ) : modal === goToFile ? (
            selectedSession ? (
              <Palette
                key={id}
                mode={goToFile}
                sessions={sessions}
                meta={meta}
                fileListFailed={fileListFailed}
                select={(result) => openAndFocusFile(result.label)}
                bindings={bindings}
              />
            ) : (
              <section className="dialog">
                <p>
                  {tr(
                    "ファイルを探すにはセッションを開いてください。",
                    "Open a session to find files in its worktree.",
                  )}
                </p>
                <button type="button" onClick={() => action("New session")}>
                  {ja("New session")}
                </button>
              </section>
            )
          ) : modal === "Commands" || modal === "Search everywhere" ? (
            <Palette
              plugins={pluginResults}
              pluginTitle={(id) => {
                const action = pluginCommands.find(
                  (command) => command.id === id,
                );
                if (!action) return;
                return (
                  action.entry.plugin.name +
                  " · " +
                  action.command.title +
                  " (" +
                  action.entry.plugin.id +
                  "." +
                  action.command.id +
                  ")"
                );
              }}
              sessions={sessions}
              meta={meta}
              select={pick}
              mode={modal}
              openWorktreeSearch={() => action("Find in worktree")}
              openTodos={() => action("TODO & FIXME")}
              bindings={paletteBindings}
            />
          ) : (
            <section
              className={
                modal === "Key bindings"
                  ? "dialog w-[min(36rem,96vw)]"
                  : "dialog"
              }
            >
              <h3>{modalTitle}</h3>
              {modal === "Key bindings" ? (
                <Settings
                  hasOpenedTerminal={openedTerminals.length > 0}
                  dirty={canvas.dirty.current}
                  bindings={bindings}
                  presetAliases={presetAliases}
                  bind={saveKeyboardSettings}
                  fail={reportError}
                />
              ) : ["Rename", "New session"].includes(modal) ? (
                <>
                  <SessionForm
                    key={JSON.stringify([modal, id])}
                    source={
                      selectedSession && {
                        name: selectedSession.name,
                        repo: selectedSession.repo,
                        points: detail.points,
                      }
                    }
                    modal={modal}
                    id={id}
                    initialRepo={
                      springRepository ?? selectedSession?.repo ?? ""
                    }
                    initialName={name}
                    close={() => showModal("")}
                    created={activateSession}
                    refreshPending={registration.refresh}
                  />
                  {modal === "New session" && (
                    <>
                      <button
                        type="button"
                        className="mt-3"
                        onClick={() => action(createSpringProject)}
                      >
                        {ja(createSpringProject)}
                      </button>
                      <SessionRecovery
                        registration={registration}
                        created={activateSession}
                      />
                    </>
                  )}
                </>
              ) : modal === "Branch" ? (
                <BranchComparison
                  sessionId={id}
                  name={name}
                  compare={(branch) => {
                    setTip(branch);
                    compare(branch.hash);
                  }}
                />
              ) : (
                <pre>{name}</pre>
              )}
            </section>
          )}
        </Modal>
      )}
      {(desktopNotice || (!modal && operationNotice)) && (
        <div className="toast-stack">
          {!modal && operationNotice}
          {desktopNotice}
        </div>
      )}
    </main>
  );
  return (
    <ModalNoticeContext
      value={{ operation: operationNotice, desktop: desktopNotice }}
    >
      {workspace}
    </ModalNoticeContext>
  );
}
const host = document.getElementById("root");
if (host) createRoot(host).render(<App />);
