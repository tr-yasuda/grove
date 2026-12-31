import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type RefObject,
} from "react";
import {
  editor,
  type IPosition,
  type CancellationToken,
} from "monaco-editor/editor/editor.api.js";
import type {
  ConnectionStatus,
  Diagnostic,
  Feature,
  JavaDefinition,
  JavaSourceResult,
  LanguageResult,
  LanguageServerConfig,
  Snapshot,
  Target,
} from "../../../src/modules/lsp/contracts.ts";
import { call } from "../../shared/bridge.ts";
import { PluginsIcon } from "../../shared/icons.ts";
import { tr } from "../../shared/ja.ts";
import type { OpenEditorLocation } from "./FileEditor.tsx";
import {
  CallHierarchy,
  hierarchyTitle,
  type HierarchyOrigin,
} from "./CallHierarchy.tsx";
import { editorAction, editorPanel } from "./editorStyles.ts";
import { JavaDependencySource } from "./JavaDependencySource.tsx";
import { JavaProjectBuild } from "./JavaProjectBuild.tsx";
import {
  ConfigureLanguageServer,
  configurationTitle,
} from "./LanguageServerConfig.tsx";
import {
  bindLanguageProviders,
  markLanguageProblems,
} from "./languageServerEditor.ts";

const BUFFER_LIMIT_BYTES = 1024 * 1024;
const STATUS_INTERVAL_MS = 500;
const DOCUMENT_DEBOUNCE_MS = 180;
const knownSessions = new Set<string>();
let nextView = 0;
type Preview = Awaited<ReturnType<typeof call<"languageServerPrepare">>>;
type Problems = Awaited<ReturnType<typeof call<"languageServerDiagnostics">>>;

function connectionLabel(status?: ConnectionStatus) {
  switch (status?.state) {
    case "starting":
      return tr("言語サーバーを起動中…", "Starting language server…");
    case "connected":
      return tr("接続済み", "Connected");
    case "stopping":
      return tr("言語サーバーを停止中…", "Stopping language server…");
    case "failed":
      switch (status.reason) {
        case "changed":
          if (status.config.tailwindStylesheet !== undefined)
            return tr(
              "作業ツリー、実行ファイル、または指定した CSS が変わりました。起動内容を確認し直してください。",
              "The worktree, executable, or selected CSS changed. Review the launch again.",
            );
          return tr(
            "作業ツリーまたは実行ファイルが変わりました。設定を確認して起動し直してください。",
            "The worktree or executable changed. Review the configuration and launch again.",
          );
        case "tailwindResponseTooLarge":
          return tr(
            "Tailwind CSS の応答が 7 MiB を超えたため停止しました。別の CSS エントリーを選ぶか、このクラス名を手動で入力してください。",
            "Tailwind CSS stopped because a response exceeded 7 MiB. Select another stylesheet entry point or type the class name manually.",
          );
        case "tailwindProjectUnavailable":
          return tr(
            "Tailwind CSS を初期化できませんでした。指定した CSS の import と作業ツリーの Tailwind CSS v4 を確認し、起動し直してください。",
            "Could not initialize Tailwind CSS. Check the imports in the selected CSS and the worktree's Tailwind CSS v4 installation, then launch again.",
          );
        case "vueTypeScriptRequired":
          return tr(
            "Vue Language Server 3 には TypeScript の連携設定が必要です。",
            "Vue Language Server 3 requires TypeScript integration.",
          );
        case "vueTypeScriptUnsupported":
          return tr(
            "Vue 連携に対応する TypeScript Language Server を指定してください。",
            "Select a TypeScript Language Server that supports Vue integration.",
          );
        case "unsupported":
          return tr(
            "このサーバーは UTF-16 または文書同期に対応していません。",
            "This server does not support UTF-16 and document synchronization.",
          );
        case "protocol":
          return tr(
            "言語サーバーとの通信に失敗しました。設定を確認して起動し直してください。",
            "Language server communication failed. Review the configuration and launch again.",
          );
        case "timeout":
          return tr(
            "言語サーバーの初期化が時間切れになりました。",
            "Language server initialization timed out.",
          );
        case "ended":
          return tr(
            "言語サーバーが終了しました。",
            "The language server exited.",
          );
      }
    default:
      return tr("未接続", "Disconnected");
  }
}

function launchVerificationError(config: LanguageServerConfig) {
  if (config.vueTypeScript)
    return tr(
      "起動内容を確認できません。両サーバーの実行ファイルと引数、tsserver.js の絶対パス、Vue TypeScript プラグインの検索先を確認してください。",
      "Could not verify the launch. Check both server executables and arguments, the tsserver.js absolute path, and the Vue TypeScript plugin location.",
    );
  if (config.tailwindStylesheet !== undefined)
    return tr(
      "起動内容を確認できません。実行可能なファイルの絶対パス、引数、作業ツリー内の Tailwind CSS の相対パスを確認してください。",
      "Could not verify the launch. Check the executable absolute path, arguments, and the Tailwind CSS path relative to the worktree.",
    );
  if (config.angularProject !== undefined)
    return tr(
      "起動内容を確認できません。実行可能なファイルの絶対パス、引数、Angular プロジェクトの相対パスを確認してください。",
      "Could not verify the launch. Check the executable absolute path, arguments, and Angular project relative path.",
    );
  return tr(
    "起動内容を確認できません。実行可能なファイルの絶対パス、引数、言語 ID、拡張子と開いている作業ツリーを確認してください。",
    "Could not verify the launch. Check the executable absolute path, arguments, language ID, suffix, and the current worktree.",
  );
}

function featureLabel(feature: Feature) {
  switch (feature) {
    case "definition":
      return tr("定義を検索", "Find definition");
    case "references":
      return tr("参照を検索", "Find references");
    case "implementation":
      return tr("実装関係を検索", "Find implementations");
    case "completion":
      return tr("補完を表示", "Show completion");
    case "hover":
      return tr("クイックドキュメント", "Quick documentation");
  }
}
const features: Feature[] = [
  "definition",
  "references",
  "implementation",
  "completion",
  "hover",
];
const tailwindFeatures: Feature[] = ["completion", "hover"];

function exceedsBufferLimit(source: string) {
  return (
    source.length > BUFFER_LIMIT_BYTES ||
    new TextEncoder().encode(source).byteLength > BUFFER_LIMIT_BYTES ||
    /\p{Surrogate}/u.test(source) ||
    source.includes("\0")
  );
}

function documentSnapshot(
  model: editor.ITextModel,
  path: string,
  view: number,
): Snapshot | undefined {
  if (model.getValueLength() > BUFFER_LIMIT_BYTES) return;
  const text = model.getValue();
  if (exceedsBufferLimit(text)) return;
  return { path, view, version: model.getVersionId(), text };
}

async function queryLanguageServer(
  session: string,
  connection: ConnectionStatus,
  snapshot: Snapshot,
  feature: Feature,
  position: IPosition,
  signal?: CancellationToken,
): Promise<LanguageResult> {
  if (signal?.isCancellationRequested) return { kind: "stale" };
  const request = crypto.randomUUID();
  const cancellation = signal?.onCancellationRequested(() => {
    void call(
      "languageServerCancelQuery",
      session,
      connection.id,
      request,
    ).catch(() => {});
  });
  try {
    return await call(
      "languageServerQuery",
      session,
      connection.id,
      snapshot,
      feature,
      { line: position.lineNumber - 1, character: position.column - 1 },
      request,
    );
  } catch {
    return { kind: "failed" };
  } finally {
    cancellation?.dispose();
  }
}

export function useLanguageServer(
  session: string,
  path: string,
  language: string,
  editable: boolean,
  pane: RefObject<editor.IStandaloneCodeEditor | null>,
  openLocation: OpenEditorLocation,
  saved = true,
) {
  const view = useRef(0);
  const [shown, show] = useState(false);
  const [hierarchy, setHierarchy] = useState<{
    owner: string;
    origin: HierarchyOrigin;
  }>();
  const [stopping, setStopping] = useState(false);
  const stopInProgress = useRef(false);
  const [statusEntry, setStatusEntry] = useState<{
    session: string;
    status?: ConnectionStatus;
  }>();
  const status =
    statusEntry?.session === session ? statusEntry.status : undefined;
  const [statusUnavailable, setStatusUnavailable] = useState(false);
  const [problems, setProblems] = useState<Problems>();
  const [result, showResult] = useState<LanguageResult>();
  const [javaPreview, setJavaPreview] = useState<{
    target: JavaDefinition;
    button: HTMLButtonElement;
    result?: JavaSourceResult;
  }>();
  const [waiting, setWaiting] = useState<Feature>();
  const [buffer, setBuffer] = useState<
    "limit" | "failed" | "checking" | "unsupported"
  >();
  const [configuring, configure] = useState(false);
  const [preview, setPreview] = useState<Preview>();
  const [preparing, setPreparing] = useState(false);
  const [configError, setConfigError] = useState("");
  const [actionError, setActionError] = useState("");
  const [navigationError, setNavigationError] = useState("");
  const [previous, setPrevious] = useState<LanguageServerConfig>();
  const mounted = useRef(false);
  const requestState = useRef<{
    setup: number;
    approval?: string;
    action: number;
  }>({ setup: 0, action: 0 });
  const navigation = useRef<AbortController>(undefined);
  const javaNavigation = useRef<AbortController>(undefined);
  const resetJavaSource = useCallback(() => {
    javaNavigation.current?.abort();
    setJavaPreview(undefined);
  }, []);
  const statusPoll = useRef(0);
  const disableAngularDocument = useCallback((model: editor.ITextModel) => {
    requestState.current.action++;
    navigation.current?.abort();
    setBuffer("unsupported");
    setWaiting(undefined);
    showResult(undefined);
    setProblems(undefined);
    markLanguageProblems(model, []);
  }, []);

  useLayoutEffect(() => {
    mounted.current = true;
    const requests = requestState.current;
    return () => {
      mounted.current = false;
      requests.setup++;
      requests.action++;
      navigation.current?.abort();
      if (requests.approval)
        void call(
          "languageServerCancelPrepare",
          session,
          requests.approval,
        ).catch(() => {});
    };
  }, [session]);

  useEffect(() => {
    if (!editable || (!shown && !knownSessions.has(session))) return;
    let live = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    async function update() {
      const pollingGeneration = statusPoll.current;
      try {
        const next = await call("languageServerStatus", session);
        if (
          live &&
          !stopInProgress.current &&
          statusPoll.current === pollingGeneration
        ) {
          setStatusUnavailable(false);
          setStatusEntry((entry) => {
            const current = entry?.status;
            return entry?.session === session &&
              current?.id === next?.id &&
              current?.state === next?.state &&
              (current?.state !== "connected" ||
                (next?.state === "connected" &&
                  current.jdtBuild === next.jdtBuild &&
                  current.features.includes("callHierarchy") ===
                    next.features.includes("callHierarchy")))
              ? entry
              : { session, status: next };
          });
        }
      } catch {
        if (
          live &&
          !stopInProgress.current &&
          statusPoll.current === pollingGeneration
        )
          setStatusUnavailable(true);
      }
      if (live) timer = setTimeout(() => void update(), STATUS_INTERVAL_MS);
    }
    void update();
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [session, shown, editable]);

  const tailwind = status?.config.tailwindStylesheet !== undefined;
  const angularProject = status?.config.angularProject;
  const matchingDocument =
    angularProject === undefined
      ? status &&
        (path.endsWith(status.config.suffix) ||
          (tailwind && path.endsWith(".html")))
      : (angularProject === "." || path.startsWith(angularProject + "/")) &&
        (path.endsWith(".ts") || path.endsWith(".html"));
  const connected =
    editable && status?.state === "connected" && matchingDocument
      ? status
      : undefined;
  const supportsDocument =
    connected && buffer !== "checking" && buffer !== "unsupported";

  // An already-open structure tree can request symbols from its first effect. Assign its view before then.
  useLayoutEffect(() => {
    const activePane = pane.current;
    const activeModel = activePane?.getModel();
    if (!connected || !activePane || !activeModel) return;
    const model = activeModel;
    let live = true;
    let syncing = false;
    let changed = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let polling: ReturnType<typeof setTimeout> | undefined;
    let seen = 0;
    let documentView = ++nextView;
    view.current = documentView;
    const current = (version: number) =>
      live &&
      pane.current?.getModel() === model &&
      !model.isDisposed() &&
      model.getVersionId() === version;
    const connection = connected.id;
    const angular = connected.config.angularProject !== undefined;
    let serverOwnsDocument = !angular;
    let checkingAngularDocument = angular;

    async function sync() {
      if (!live) return;
      if (syncing) {
        changed = true;
        return;
      }
      syncing = true;
      if (checkingAngularDocument) {
        checkingAngularDocument = false;
        setBuffer("checking");
      }
      const snapshot = documentSnapshot(model, path, documentView);
      try {
        if (!snapshot) {
          const previous = documentView;
          view.current = documentView = ++nextView;
          setBuffer("limit");
          await call("languageServerClose", session, connection, previous);
        } else {
          const outcome = await call(
            "languageServerSync",
            session,
            connection,
            snapshot,
          );
          if (current(snapshot.version)) {
            serverOwnsDocument = !angular || outcome === "synced";
            if (angular && outcome === "unsupported")
              disableAngularDocument(model);
            else if (!angular || outcome !== "stale")
              setBuffer(
                outcome === "failed" || outcome === "limit"
                  ? outcome
                  : undefined,
              );
          }
        }
      } catch {
        if (live) setBuffer("failed");
      } finally {
        syncing = false;
        if (live && changed) {
          changed = false;
          void sync();
        }
      }
    }

    async function readProblems() {
      if (!live || model.isDisposed()) return;
      const version = model.getVersionId();
      const requestedView = documentView;
      try {
        const next = await call(
          "languageServerDiagnostics",
          session,
          connection,
          requestedView,
          version,
          seen,
        );
        if (next && documentView === requestedView && current(version)) {
          if (next.state.kind === "unsupported") {
            serverOwnsDocument = false;
            disableAngularDocument(model);
            return;
          }
          seen = next.revision;
          setProblems(next);
          markLanguageProblems(
            model,
            next.state.kind === "results" ? next.state.issues : [],
          );
        }
      } catch {
        if (current(version)) {
          setProblems(undefined);
          markLanguageProblems(model, []);
        }
      }
      if (live)
        polling = setTimeout(() => void readProblems(), STATUS_INTERVAL_MS);
    }

    const listener = model.onDidChangeContent(() => {
      requestState.current.action++;
      navigation.current?.abort();
      resetJavaSource();
      setNavigationError("");
      setProblems(undefined);
      showResult(undefined);
      setWaiting(undefined);
      markLanguageProblems(model, []);
      clearTimeout(timer);
      timer = setTimeout(() => void sync(), DOCUMENT_DEBOUNCE_MS);
    });
    const unbind = bindLanguageProviders(
      model,
      connected.features,
      async (feature, position, signal: CancellationToken) => {
        if (activePane.inComposition || signal.isCancellationRequested)
          return { kind: "stale" };
        if (!serverOwnsDocument) return { kind: "unsupported" };
        const snapshot = documentSnapshot(model, path, documentView);
        if (!snapshot) return { kind: "limit" };
        const result = await queryLanguageServer(
          session,
          connected,
          snapshot,
          feature,
          position,
          signal,
        );
        if (!current(snapshot.version) || signal.isCancellationRequested)
          return { kind: "stale" };
        if (angular && result.kind === "unsupported") {
          serverOwnsDocument = false;
          disableAngularDocument(model);
        }
        return result;
      },
    );
    timer = setTimeout(() => void sync(), 0);
    if (connected.config.tailwindStylesheet === undefined) void readProblems();
    return () => {
      live = false;
      resetJavaSource();
      clearTimeout(timer);
      clearTimeout(polling);
      listener.dispose();
      unbind();
      markLanguageProblems(model, []);
      void call("languageServerClose", session, connection, documentView).catch(
        () => {},
      );
    };
  }, [
    session,
    path,
    view,
    connected,
    pane,
    disableAngularDocument,
    resetJavaSource,
  ]);

  const readDocumentSymbols = useCallback(
    async (model: editor.ITextModel, signal: AbortSignal) => {
      if (!connected || signal.aborted)
        throw Error("Language server unavailable");
      const snapshot = documentSnapshot(model, path, view.current);
      if (!snapshot) throw Error("Language server buffer limit");
      const request = crypto.randomUUID();
      const cancel = () => {
        void call(
          "languageServerCancelQuery",
          session,
          connected.id,
          request,
        ).catch(() => {});
      };
      signal.addEventListener("abort", cancel, { once: true });
      try {
        const result = await call(
          "languageServerDocumentSymbols",
          session,
          connected.id,
          snapshot,
          request,
        );
        if (result.kind !== "documentSymbol")
          throw Error("Document symbols unavailable");
        return result.symbols;
      } finally {
        signal.removeEventListener("abort", cancel);
      }
    },
    [connected, path, session],
  );

  async function run(feature: Feature) {
    const active = pane.current;
    const model = active?.getModel();
    const position = active?.getPosition();
    if (!connected || !active || !model || !position || active.inComposition)
      return;
    if (feature === "completion") {
      active.focus();
      await active.getAction("editor.action.triggerSuggest")?.run();
      return;
    }
    const snapshot = documentSnapshot(model, path, view.current);
    if (!snapshot) return setBuffer("limit");
    const request = ++requestState.current.action;
    navigation.current?.abort();
    resetJavaSource();
    setWaiting(feature);
    setNavigationError("");
    showResult(undefined);
    setActionError("");
    const answer = await queryLanguageServer(
      session,
      connected,
      snapshot,
      feature,
      position,
    );
    if (
      !mounted.current ||
      requestState.current.action !== request ||
      pane.current?.getModel() !== model ||
      model.getVersionId() !== snapshot.version
    )
      return;
    setWaiting(undefined);
    if (angularProject !== undefined && answer.kind === "unsupported")
      disableAngularDocument(model);
    else showResult(answer);
  }

  async function navigate(target: Target) {
    navigation.current?.abort();
    resetJavaSource();
    setNavigationError("");
    const controller = new AbortController();
    navigation.current = controller;
    const { line, character } = target.range.start;
    if (target.path === path) {
      const editor = pane.current;
      editor?.setPosition({ lineNumber: line + 1, column: character + 1 });
      editor?.revealPositionInCenterIfOutsideViewport({
        lineNumber: line + 1,
        column: character + 1,
      });
      editor?.focus();
      return;
    }
    await openLocation(
      {
        session,
        path: target.path,
        line: line + 1,
        column: character + 1,
        version: target.version,
      },
      undefined,
      controller.signal,
      (message) => {
        if (!controller.signal.aborted && mounted.current)
          setNavigationError(message);
      },
    ).catch(() => {
      if (!controller.signal.aborted && mounted.current)
        setNavigationError(
          tr(
            "ファイルを読み込めませんでした。作業ツリーを確認して再検索してください。",
            "Could not read the file. Check the worktree and search again.",
          ),
        );
    });
  }

  async function openJavaSource(
    target: JavaDefinition,
    button: HTMLButtonElement,
  ) {
    const model = pane.current?.getModel();
    if (!connected || !model) return;
    const version = model.getVersionId();
    navigation.current?.abort();
    setNavigationError("");
    javaNavigation.current?.abort();
    const controller = new AbortController();
    javaNavigation.current = controller;
    const request = crypto.randomUUID();
    const abort = () => {
      void call(
        "languageServerCancelQuery",
        session,
        connected.id,
        request,
      ).catch(() => {});
    };
    controller.signal.addEventListener("abort", abort, { once: true });
    setJavaPreview({ target, button });
    try {
      const result = await call(
        "languageServerJavaSource",
        session,
        connected.id,
        target.id,
        request,
      ).catch(() => ({ kind: "failed" as const }));
      if (controller.signal.aborted) return;
      if (
        pane.current?.getModel() !== model ||
        model.isDisposed() ||
        model.getVersionId() !== version
      ) {
        resetJavaSource();
        return;
      }
      setJavaPreview({ target, button, result });
    } finally {
      controller.signal.removeEventListener("abort", abort);
    }
  }

  function closeJavaSource() {
    resetJavaSource();
    javaPreview?.button.focus();
  }

  function jump(problem: Diagnostic) {
    void navigate({ path, range: problem.range });
  }

  function closeSetup() {
    requestState.current.setup++;
    const token = requestState.current.approval;
    requestState.current.approval = undefined;
    if (token)
      void call("languageServerCancelPrepare", session, token).catch(() => {});
    configure(false);
    setPreview(undefined);
    setPreparing(false);
    setConfigError("");
  }

  async function prepare(config: LanguageServerConfig) {
    const request = ++requestState.current.setup;
    setPreparing(true);
    setConfigError("");
    try {
      const next = await call("languageServerPrepare", session, config);
      if (mounted.current && requestState.current.setup === request) {
        requestState.current.approval = next.token;
        setPreview(next);
      } else
        await call("languageServerCancelPrepare", session, next.token).catch(
          () => {},
        );
    } catch {
      if (mounted.current && requestState.current.setup === request)
        setConfigError(launchVerificationError(config));
    } finally {
      if (mounted.current && requestState.current.setup === request)
        setPreparing(false);
    }
  }

  async function connect(approved: Preview) {
    ++requestState.current.setup;
    requestState.current.approval = undefined;
    const generation = ++statusPoll.current;
    configure(false);
    setPreview(undefined);
    setPrevious(approved.config);
    setActionError("");
    setProblems(undefined);
    setBuffer(undefined);
    setWaiting(undefined);
    showResult(undefined);
    knownSessions.add(session);
    try {
      const next = await call("languageServerStart", session, approved.token);
      if (mounted.current && statusPoll.current === generation) {
        setStatusUnavailable(false);
        setStatusEntry({ session, status: next });
      }
    } catch {
      if (mounted.current && statusPoll.current === generation)
        setActionError(
          tr(
            "起動できませんでした。設定を確認し、もう一度確認してください。",
            "Could not launch the server. Review the configuration again.",
          ),
        );
    }
  }

  async function stop() {
    if (!status || stopInProgress.current) return;
    stopInProgress.current = true;
    setStopping(true);
    setHierarchy(undefined);
    ++requestState.current.action;
    const generation = ++statusPoll.current;
    navigation.current?.abort();
    resetJavaSource();
    showResult(undefined);
    setWaiting(undefined);
    setProblems(undefined);
    setBuffer(undefined);
    setActionError("");
    const model = pane.current?.getModel();
    if (model) markLanguageProblems(model, []);
    try {
      if (await call("languageServerStop", session, status.id)) {
        knownSessions.delete(session);
        if (mounted.current && statusPoll.current === generation) {
          setStatusUnavailable(false);
          setStatusEntry(undefined);
        }
      }
    } catch {
      if (mounted.current)
        setActionError(
          tr(
            "言語サーバーの停止を確認できませんでした。",
            "Could not confirm the server stopped.",
          ),
        );
    } finally {
      stopInProgress.current = false;
      if (mounted.current) setStopping(false);
    }
  }

  const title = tr("言語サーバー", "Language server");
  const error =
    actionError ||
    (statusUnavailable
      ? tr("接続状態を確認できません。", "Could not read connection status.")
      : "");
  const actions = tailwind ? tailwindFeatures : features;
  const hierarchyOwner = JSON.stringify([session, path, connected?.id]);
  const hierarchyOpener = useRef<HTMLButtonElement>(null);
  const hierarchySupported = connected?.features.includes("callHierarchy");
  const jdtProjectLoading = connected?.jdtBuild === "loading";
  const hierarchyVisible =
    shown &&
    hierarchySupported &&
    !jdtProjectLoading &&
    !stopping &&
    !statusUnavailable &&
    buffer !== "unsupported" &&
    hierarchy?.owner === hierarchyOwner;
  if (hierarchy && !hierarchyVisible) setHierarchy(undefined);
  function readHierarchyOrigin(): HierarchyOrigin | undefined {
    const active = pane.current;
    const model = active?.getModel();
    const position = active?.getPosition();
    if (!active || !model || !position || active.inComposition) return;
    const snapshot = documentSnapshot(model, path, view.current);
    if (!snapshot) return;
    return {
      model,
      snapshot,
      position: {
        line: position.lineNumber - 1,
        character: position.column - 1,
      },
    };
  }
  function closeHierarchy() {
    setHierarchy(undefined);
    const opener = hierarchyOpener.current;
    if (opener && !opener.disabled) opener.focus();
    else pane.current?.focus();
  }
  function toggleHierarchy() {
    if (jdtProjectLoading || pane.current?.inComposition) return;
    if (hierarchyVisible) {
      closeHierarchy();
      return;
    }
    const origin = readHierarchyOrigin();
    if (origin) setHierarchy({ owner: hierarchyOwner, origin });
    else setBuffer("limit");
  }
  const unsupported = actions.filter(
    (feature) => !connected?.features.includes(feature),
  );
  return {
    providesCompletion: connected?.features.includes("completion") ?? false,
    documentSymbols:
      supportsDocument &&
      connected.features.includes("documentSymbol") &&
      !stopping
        ? readDocumentSymbols
        : undefined,
    saved(model: editor.ITextModel, version: number) {
      if (
        !connected ||
        buffer === "unsupported" ||
        model.getVersionId() !== version
      )
        return;
      setNavigationError("");
      const snapshot = documentSnapshot(model, path, view.current);
      if (snapshot)
        void call("languageServerSaved", session, connected.id, snapshot).catch(
          () => {},
        );
    },
    toolbar: editable && (
      <button
        type="button"
        className={editorAction}
        title={title}
        aria-label={title}
        aria-expanded={shown}
        onClick={() => {
          if (shown) {
            closeJavaSource();
            setHierarchy(undefined);
            show(false);
            pane.current?.focus();
          } else show(true);
        }}
      >
        <PluginsIcon size={14} aria-hidden="true" />
        <span data-file-action-label className="@max-[640px]:sr-only">
          {title}
        </span>
      </button>
    ),
    panel: editable && (shown || connected?.jdtBuild) && (
      <section aria-label={title} className={editorPanel} hidden={!shown}>
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
          <output className="font-semibold">{connectionLabel(status)}</output>
          {status?.state === "connected" ||
          status?.state === "starting" ||
          status?.state === "stopping" ? (
            <button
              className={editorAction}
              type="button"
              disabled={stopping || status.state === "stopping"}
              onClick={() => void stop()}
            >
              {tr("言語サーバーを停止", "Stop language server")}
            </button>
          ) : (
            <button
              className={editorAction}
              type="button"
              onClick={() => configure(true)}
            >
              {configurationTitle()}
            </button>
          )}
        </div>
        {status?.state === "connected" &&
          angularProject !== undefined &&
          (!connected || buffer === "unsupported") && (
            <p>
              {tr(
                "このファイルを Angular の対象として確認できません。使用元を変更した場合は開き直してください。",
                "Angular could not verify this file. Reopen it if its component has changed.",
              )}
            </p>
          )}
        {status?.state === "connected" &&
          angularProject === undefined &&
          !connected && (
            <p>
              {tailwind
                ? tr(
                    "対象は TSX と HTML ファイルです。",
                    "This server handles TSX and HTML files.",
                  )
                : tr(
                    `対象は ${status.config.suffix} ファイルです。`,
                    `This server handles ${status.config.suffix} files.`,
                  )}
            </p>
          )}
        {jdtProjectLoading && (
          <p>
            {hierarchySupported
              ? tr(
                  "JDT LS がプロジェクトを読み込んだ後に呼び出し階層と増分ビルドを利用できます。",
                  "Call hierarchy and incremental builds are available once JDT LS loads the projects.",
                )
              : tr(
                  "JDT LS がプロジェクトを読み込んだ後に増分ビルドできます。",
                  "Incremental builds are available once JDT LS loads the projects.",
                )}
          </p>
        )}
        {connected?.jdtBuild === "ready" && !stopping && (
          <JavaProjectBuild
            key={`${session}:${connected.id}:${path}`}
            session={session}
            connection={connected.id}
            pane={pane}
            saved={saved && !buffer && !statusUnavailable}
            readSnapshot={(model) =>
              documentSnapshot(model, path, view.current)
            }
          />
        )}
        {connected?.config.jdtBuild && !connected.jdtBuild && (
          <p>
            {tr(
              "この接続では JDT LS の増分ビルドを利用できません。",
              "JDT LS incremental builds are unavailable on this connection.",
            )}
          </p>
        )}
        {connected && buffer === "checking" && (
          <output className="block">
            {tr(
              "Angular の対象ファイルか確認しています…",
              "Checking whether Angular handles this file…",
            )}
          </output>
        )}
        {supportsDocument && (
          <div>
            <div className="flex flex-wrap gap-x-1">
              {actions.map((feature) => (
                <button
                  key={feature}
                  className={editorAction}
                  type="button"
                  disabled={
                    !connected.features.includes(feature) ||
                    stopping ||
                    !!waiting ||
                    !!buffer
                  }
                  title={
                    connected.features.includes(feature)
                      ? undefined
                      : tr("サーバーが未対応です", "Unsupported by server")
                  }
                  onClick={() => void run(feature)}
                >
                  {featureLabel(feature)}
                </button>
              ))}
              {!tailwind && (
                <button
                  type="button"
                  className={editorAction}
                  ref={hierarchyOpener}
                  disabled={
                    !hierarchySupported ||
                    jdtProjectLoading ||
                    stopping ||
                    statusUnavailable ||
                    !!waiting ||
                    (!!buffer && !hierarchyVisible)
                  }
                  aria-expanded={!!hierarchyVisible}
                  title={
                    hierarchySupported
                      ? undefined
                      : tr("サーバーが未対応です", "Unsupported by server")
                  }
                  onClick={toggleHierarchy}
                >
                  {hierarchyTitle()}
                </button>
              )}
            </div>
            {unsupported.length > 0 && (
              <p>
                {tr("サーバーが未対応", "Unsupported by server")}
                {" · "}
                {unsupported.map(featureLabel).join(" / ")}
              </p>
            )}
          </div>
        )}
        {connected && buffer === "limit" && (
          <p role="alert">
            {tr(
              "1 MiB 以下の UTF-8 テキストを扱えます。本文を確認してください。",
              "The server accepts UTF-8 text buffers up to 1 MiB. Check the document.",
            )}
          </p>
        )}
        {connected && buffer === "failed" && (
          <p role="alert">
            {tr(
              "このファイルを同期できません。作業ツリーの通常ファイルを開き直してください。",
              "Could not sync this file. Reopen a regular file from the worktree.",
            )}
          </p>
        )}
        {connected && waiting && (
          <output className="block">
            {tr("応答を待っています…", "Waiting for the server…")}
          </output>
        )}
        {error && <p role="alert">{error}</p>}
        {connected && result && (
          <LanguageResultView
            result={result}
            navigationError={navigationError}
            navigate={(target) => void navigate(target)}
            openJavaSource={(target, button) =>
              void openJavaSource(target, button)
            }
          />
        )}
        {connected && javaPreview && (
          <JavaDependencySource
            target={javaPreview.target}
            result={javaPreview.result}
            close={closeJavaSource}
          />
        )}
        {hierarchyVisible && connected && hierarchy && (
          <CallHierarchy
            key={hierarchyOwner}
            session={session}
            connection={connected.id}
            origin={hierarchy.origin}
            readOrigin={readHierarchyOrigin}
            pane={pane}
            saved={saved}
            openLocation={openLocation}
            close={closeHierarchy}
          />
        )}
        {supportsDocument && !tailwind && (
          <section
            aria-label={tr("言語サーバーの診断", "Language server diagnostics")}
          >
            {problems?.state.kind === "results" ? (
              <>
                <p>
                  {tr(
                    `診断 ${problems.state.total} 件`,
                    problems.state.total === 1
                      ? "1 diagnostic"
                      : `${problems.state.total} diagnostics`,
                  )}
                </p>
                <ul className="m-0 list-none p-0">
                  {problems.state.issues.map((issue, index) => (
                    <li key={index}>
                      <button
                        type="button"
                        className="py-1 text-left hover:underline"
                        onClick={() => jump(issue)}
                      >
                        {issue.range.start.line + 1}:
                        {issue.range.start.character + 1} {issue.message}
                      </button>
                    </li>
                  ))}
                </ul>
              </>
            ) : problems?.state.kind === "unversioned" ? (
              <p>
                {tr(
                  "サーバーが診断に本文の版を付けていません。",
                  "The server supplied diagnostics without a document version.",
                )}
              </p>
            ) : (
              <p>
                {tr(
                  "現在の本文の診断を待っています。",
                  "Waiting for diagnostics for this document version.",
                )}
              </p>
            )}
          </section>
        )}
      </section>
    ),
    dialog: editable && configuring && (
      <ConfigureLanguageServer
        defaults={
          previous ??
          status?.config ?? {
            executable: "",
            args: [],
            language: path.endsWith(".vue") ? "vue" : language,
            suffix: path.match(/\.[^./]+$/)?.[0] ?? "",
          }
        }
        busy={preparing}
        error={configError}
        preview={preview}
        close={closeSetup}
        prepare={(config) => void prepare(config)}
        connect={(approved) => void connect(approved)}
      />
    ),
  };
}

function LanguageResultView({
  result,
  navigationError,
  navigate,
  openJavaSource,
}: {
  result: LanguageResult;
  navigationError: string;
  navigate: (target: Target) => void;
  openJavaSource: (target: JavaDefinition, button: HTMLButtonElement) => void;
}) {
  if ("targets" in result)
    return (
      <section aria-label={featureLabel(result.kind)}>
        {navigationError && (
          <p className="my-1 text-[#ffaaa2]" role="alert">
            {navigationError}
          </p>
        )}
        {!result.targets.length && !result.javaTargets?.length && (
          <p>
            {tr(
              "作業ツリー内に移動先が見つかりませんでした。",
              "No locations were found in this worktree.",
            )}
          </p>
        )}
        {result.changed && (
          <p>
            {tr(
              "検索中に移動先のファイルが変わりました。再検索してください。",
              "A target file changed during the request. Search again.",
            )}
          </p>
        )}
        {result.excluded && (
          <p>
            {tr(
              "一部の移動先を表示できません。",
              "Some locations could not be displayed.",
            )}
          </p>
        )}
        <ul className="m-0 list-none p-0">
          {result.targets.map((target, index) => (
            <li key={index}>
              <button
                type="button"
                className="py-1 text-left hover:underline"
                onClick={() => navigate(target)}
              >
                {target.path}:{target.range.start.line + 1}:
                {target.range.start.character + 1}
              </button>
            </li>
          ))}
          {result.javaTargets?.map((target) => (
            <li key={target.id}>
              <button
                type="button"
                className="py-1 text-left wrap-anywhere hover:underline"
                onClick={(event) => openJavaSource(target, event.currentTarget)}
              >
                {target.label}
                {target.range &&
                  `:${target.range.start.line + 1}:${target.range.start.character + 1}`}
              </button>
            </li>
          ))}
        </ul>
      </section>
    );
  if (result.kind === "hover")
    return (
      <pre aria-label={featureLabel("hover")} className="whitespace-pre-wrap">
        {result.text ??
          tr(
            "この位置にドキュメントがありません。",
            "No documentation was returned for this position.",
          )}
      </pre>
    );
  if (result.kind === "failed")
    return (
      <p role="alert">
        {tr(
          "言語サーバーから応答を取得できませんでした。",
          "Could not get a response from the language server.",
        )}
      </p>
    );
  if (result.kind === "unsupported")
    return (
      <p role="alert">
        {tr(
          "サーバーはこの操作に対応していません。",
          "This operation is unsupported by the server.",
        )}
      </p>
    );
  return null;
}
