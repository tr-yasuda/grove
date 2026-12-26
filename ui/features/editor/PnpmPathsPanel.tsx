import type { editor } from "monaco-editor/editor/editor.api.js";
import { type RefObject, useLayoutEffect, useRef, useState } from "react";
import { tr } from "../../shared/ja.ts";
import { isCompositionKey } from "../settings/keyboard.ts";
import { editorAction, editorPanel } from "./editorStyles.ts";
import {
  MAX_PNPM_LOCKFILE_CODE_UNITS,
  MAX_PNPM_PATH_RESULT_CODE_UNITS,
  type PnpmDependencyKind,
  type PnpmLockfileError,
  type PnpmPathsReply,
  type PnpmPathsRequest,
  type PnpmPathsResult,
} from "./pnpmPathsProtocol.ts";
import PnpmPathsWorker from "./pnpmPaths.worker.ts?worker";

const ANALYSIS_TIMEOUT_MS = 5_000;
const fieldClass =
  "min-w-0 max-w-full! rounded border border-grove-line bg-[#121514] px-2 py-1 font-mono text-[#d7dfdb]";

type PanelError = PnpmLockfileError | "changed" | "timeout" | "unavailable";
type View =
  | { type: "loading" }
  | { type: "error"; error: PanelError }
  | {
      type: "ready";
      projects: string[];
      searching: boolean;
      result?: PnpmPathsResult;
    };

export function pnpmPathsLabel() {
  return tr("依存経路", "Dependency paths");
}

export function PnpmPathsPanel({
  editorRef,
  close,
}: {
  editorRef: RefObject<editor.IStandaloneCodeEditor | null>;
  close: () => void;
}) {
  const [view, setView] = useState<View>({ type: "loading" });
  const [project, setProject] = useState("");
  const [packageName, setPackageName] = useState("");
  const [reload, setReload] = useState(0);
  const sendRequest = useRef<((request: PnpmPathsRequest) => void) | undefined>(
    undefined,
  );
  const input = useRef<HTMLInputElement>(null);

  useLayoutEffect(() => {
    input.current?.focus();
    function initializationFailed(error: PanelError) {
      const frame = requestAnimationFrame(() =>
        setView({ type: "error", error }),
      );
      return () => cancelAnimationFrame(frame);
    }
    const pane = editorRef.current;
    const model = pane?.getModel();
    if (!pane || !model) return initializationFailed("unavailable");
    if (model.getValueLength() > MAX_PNPM_LOCKFILE_CODE_UNITS)
      return initializationFailed("size");

    let worker: Worker;
    try {
      worker = new PnpmPathsWorker();
    } catch {
      return initializationFailed("unavailable");
    }
    const version = model.getVersionId();
    let active = true;
    let deadline = 0;
    let timeout: ReturnType<typeof setTimeout> | undefined;

    function stopWorker() {
      if (!active) return;
      active = false;
      clearTimeout(timeout);
      sendRequest.current = undefined;
      worker.terminate();
    }

    function fail(error: PanelError) {
      if (!active) return;
      stopWorker();
      setView({ type: "error", error });
    }

    function send(request: PnpmPathsRequest) {
      if (!active || timeout !== undefined) return;
      deadline = performance.now() + ANALYSIS_TIMEOUT_MS;
      timeout = setTimeout(() => fail("timeout"), ANALYSIS_TIMEOUT_MS);
      try {
        worker.postMessage(request);
      } catch {
        fail("unavailable");
      }
    }

    worker.onmessage = ({ data }: MessageEvent<PnpmPathsReply>) => {
      if (!active || timeout === undefined) return;
      if (
        pane.getModel() !== model ||
        model.isDisposed() ||
        model.getVersionId() !== version
      ) {
        fail("changed");
        return;
      }
      if (performance.now() >= deadline) {
        fail("timeout");
        return;
      }

      clearTimeout(timeout);
      timeout = undefined;
      switch (data.type) {
        case "projects":
          setProject((selected) =>
            data.projects.includes(selected)
              ? selected
              : data.projects.includes(".")
                ? "."
                : (data.projects[0] ?? ""),
          );
          setView({ type: "ready", projects: data.projects, searching: false });
          break;
        case "paths":
          setView((current) =>
            current.type === "ready"
              ? { ...current, searching: false, result: data.result }
              : current,
          );
          break;
        case "error":
          fail(data.error);
          break;
      }
    };
    const workerFailed = () => fail("unavailable");
    worker.onerror = workerFailed;
    worker.onmessageerror = workerFailed;
    const changed = model.onDidChangeContent(() => fail("changed"));
    const modelChanged = pane.onDidChangeModel(() => fail("changed"));

    sendRequest.current = send;
    send({ type: "load", text: model.getValue() });
    return () => {
      changed.dispose();
      modelChanged.dispose();
      stopWorker();
    };
  }, [editorRef, reload]);

  function search() {
    if (
      view.type !== "ready" ||
      view.searching ||
      !packageName.trim() ||
      !project ||
      !sendRequest.current
    )
      return;
    setView({ ...view, searching: true, result: undefined });
    sendRequest.current({ type: "search", packageName, project });
  }

  function clearResult() {
    setView((current) =>
      current.type === "ready" ? { ...current, result: undefined } : current,
    );
  }

  const searching = view.type === "ready" && view.searching;
  return (
    <section aria-label={pnpmPathsLabel()} className={editorPanel}>
      <div
        role="presentation"
        onKeyDown={(event) => {
          if (event.key !== "Escape" || isCompositionKey(event.nativeEvent))
            return;
          event.preventDefault();
          event.stopPropagation();
          close();
        }}
      >
        <form
          className="flex flex-wrap items-end gap-2"
          onSubmit={(event) => {
            event.preventDefault();
            search();
          }}
        >
          <label className="grid min-w-24 flex-1 gap-1">
            {tr("ワークスペース", "Workspace project")}
            <select
              className={fieldClass}
              disabled={view.type !== "ready" || searching}
              value={view.type === "ready" ? project : ""}
              onChange={(event) => {
                setProject(event.currentTarget.value);
                clearResult();
              }}
            >
              {view.type === "ready" &&
                view.projects.map((name) => (
                  <option key={name} value={name}>
                    {name}
                  </option>
                ))}
            </select>
          </label>
          <label className="grid min-w-28 flex-1 gap-1">
            {tr("パッケージ名", "Package name")}
            <input
              ref={input}
              className={fieldClass}
              value={packageName}
              readOnly={searching}
              maxLength={MAX_PNPM_PATH_RESULT_CODE_UNITS}
              spellCheck={false}
              onChange={(event) => {
                setPackageName(event.currentTarget.value);
                clearResult();
              }}
            />
          </label>
          <button
            className={editorAction}
            type="submit"
            disabled={view.type !== "ready" || searching || !packageName.trim()}
          >
            {tr("検索", "Find")}
          </button>
          <button className={editorAction} type="button" onClick={close}>
            {tr("閉じる", "Close")}
          </button>
        </form>
        {view.type === "loading" && (
          <output className="mt-2 block">
            {tr("ロックファイルを読み込んでいます…", "Reading the lockfile…")}
          </output>
        )}
        {searching && (
          <output className="mt-2 block">
            {tr("依存経路を検索しています…", "Finding dependency paths…")}
          </output>
        )}
        {view.type === "error" && (
          <div className="mt-2 flex flex-wrap items-baseline gap-2">
            <p role="alert" className="m-0 text-[#ffaaa2]">
              {errorMessage(view.error)}
            </p>
            <button
              className={editorAction}
              type="button"
              onClick={() => {
                setView({ type: "loading" });
                setReload((generation) => generation + 1);
              }}
            >
              {tr("読み直す", "Reload analysis")}
            </button>
          </div>
        )}
        {view.type === "ready" && view.result && (
          <PnpmPathResults project={project} result={view.result} />
        )}
      </div>
    </section>
  );
}

function PnpmPathResults({
  result,
  project,
}: {
  result: PnpmPathsResult;
  project: string;
}) {
  const count = result.paths.length;
  const status = count
    ? tr(`${count} 件`, count === 1 ? "1 path" : `${count} paths`)
    : result.unresolved || result.limited || result.legacyPlatformVariants
      ? tr("確認できた経路はありません。", "No paths could be confirmed.")
      : tr(
          "ロックファイル内に一致する経路はありません。",
          "No matching paths in the lockfile.",
        );
  return (
    <div className="mt-2">
      <output className="block">{status}</output>
      {result.unresolved > 0 && (
        <p role="alert" className="my-1 text-[#ffaaa2]">
          {tr(
            `参照先やその先の依存関係を確認できない箇所が ${result.unresolved} 件あります。`,
            result.unresolved === 1
              ? "1 dependency or its downstream dependencies could not be resolved."
              : `${result.unresolved} dependencies or their downstream dependencies could not be resolved.`,
          )}
        </p>
      )}
      {result.limited && (
        <p className="my-1">
          {tr(
            "探索または表示の上限に達しました。結果は一部です。",
            "Search or display limits were reached. Results are partial.",
          )}
        </p>
      )}
      {result.excludedLinks && (
        <p className="my-1">
          {tr(
            "ローカルリンクを記録しない設定です。リンクを経由する経路は表示されない場合があります。",
            "Lockfile settings exclude local links. Paths through those links may be missing.",
          )}
        </p>
      )}
      {result.legacyPlatformVariants && (
        <p className="my-1">
          {tr(
            "旧形式のプラットフォーム別依存が含まれているため、結果は一部です。",
            "This lockfile contains legacy platform variants. Results are partial.",
          )}
        </p>
      )}
      {count > 0 && (
        <ol className="m-0 list-none p-0">
          {result.paths.map((path) => (
            <li
              key={JSON.stringify(path)}
              className="border-b border-grove-line py-1.5 last:border-0"
            >
              <code className="text-[#b8dbc7]">{project}</code>
              {path.map((step, index) => (
                <span key={index}>
                  {" → "}
                  <code className="text-[#d7dfdb]">{step.resolved}</code>
                  {step.linkPath && (
                    <>
                      {" "}
                      (<code>{step.linkPath}</code>)
                    </>
                  )}
                  {step.alias && (
                    <>
                      {" "}
                      ({tr("宣言名", "as")} <code>{step.alias}</code>)
                    </>
                  )}
                  {(index === 0 || step.kind === "optional") && (
                    <span className="ml-1 text-[#b8dbc7]">
                      [{kindLabel(step.kind)}]
                    </span>
                  )}
                </span>
              ))}
            </li>
          ))}
        </ol>
      )}
    </div>
  );
}

function kindLabel(kind: PnpmDependencyKind) {
  switch (kind) {
    case "runtime":
      return tr("通常依存", "Dependency");
    case "development":
      return tr("開発依存", "Dev dependency");
    case "optional":
      return tr("任意依存", "Optional");
  }
}

function errorMessage(error: PanelError) {
  switch (error) {
    case "changed":
      return tr(
        "ロックファイルが変更されました。読み直してから検索してください。",
        "The lockfile changed. Reload the analysis to search again.",
      );
    case "timeout":
      return tr(
        "依存関係の解析が時間切れになりました。",
        "Dependency analysis timed out.",
      );
    case "unavailable":
      return tr(
        "依存関係の解析を開始または完了できませんでした。",
        "Dependency analysis could not start or finish.",
      );
    case "size":
      return tr("ロックファイルが大きすぎます。", "The lockfile is too large.");
    case "yaml":
      return tr(
        "ロックファイルの YAML を読み込めません。構文を確認してください。",
        "Could not read the lockfile YAML. Check its syntax.",
      );
    case "format":
      return tr(
        "v9 のプロジェクト用ロックファイルとして読み込めません。",
        "Could not read a v9 project lockfile.",
      );
    case "project-limit":
      return tr(
        "ロックファイル内のワークスペースが多すぎます。",
        "The lockfile contains too many workspace projects.",
      );
  }
}
