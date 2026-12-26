import type { editor } from "monaco-editor/editor/editor.api.js";
import { useCallback, useLayoutEffect, useRef, useState } from "react";
import type {
  EslintFailure,
  EslintResult,
} from "../../../src/modules/editor/eslintProcess.ts";
import { call } from "../../shared/bridge.ts";
import { Run } from "../../shared/icons.ts";
import { tr } from "../../shared/ja.ts";
import { Modal } from "../../shared/Modal.tsx";
import { editorAction } from "./editorStyles.ts";

type View =
  | { kind: "preparing" | "running" }
  | {
      kind: "confirm";
      cwd: string;
      executable: string;
      config: string;
      executionDirectory: string;
      inputLimitBytes: number;
    }
  | EslintResult;

type Check = { model: editor.ITextModel; version: number; token?: string };

function explainFailure(kind: EslintFailure["kind"]) {
  switch (kind) {
    case "unavailable":
      return tr(
        "作業ツリーの node_modules/.bin/eslint を実行できません。依存関係を確認してから再試行してください。",
        "Cannot run node_modules/.bin/eslint in this worktree. Check its dependencies, then retry.",
      );
    case "noConfig":
      return tr(
        "作業ツリー内に読み込める eslint.config.* が見つかりません。設定には通常ファイルを使用してください。",
        "No readable eslint.config.* was found in this worktree. Use a regular file for the configuration.",
      );
    case "changed":
      return tr(
        "検査対象を確認できませんでした。ファイルと ESLint を確認してから、もう一度実行を承認してください。",
        "The check target could not be verified. Check the file and ESLint, then approve a new run.",
      );
    case "busy":
      return tr(
        "この作業ツリーの実行が終わってから再試行してください。",
        "Retry after the current run in this worktree finishes.",
      );
    case "inputLimit":
      return tr(
        "本文が検査の上限（1 MiB）を超えています。",
        "The buffer exceeds the 1 MiB input limit.",
      );
    case "timeout":
      return tr("ESLint の実行が時間切れになりました。", "ESLint timed out.");
    case "outputLimit":
      return tr(
        "ESLint の出力が上限を超えました。",
        "ESLint exceeded the output limit.",
      );
    case "configuration":
      return tr(
        "ESLint の設定または内部エラーで検査できませんでした。確認画面で表示した実行ディレクトリから同じ ESLint を端末で実行し、エラーを確認してください。",
        "An ESLint configuration or internal error prevented the check. Run the same ESLint from the directory shown in the confirmation to inspect the error in a terminal.",
      );
    case "invalidOutput":
      return tr(
        "ESLint がこのファイルの JSON 診断結果を返しませんでした。",
        "ESLint did not return JSON diagnostics for this file.",
      );
    case "failed":
      return tr("ESLint の実行に失敗しました。", "Could not run ESLint.");
    case "cancelled":
      return tr(
        "ESLint の実行を中止しました。",
        "The ESLint check was stopped.",
      );
  }
}

export function useEslintCheck(
  sessionId: string,
  path: string,
  pane: React.RefObject<editor.IStandaloneCodeEditor | null>,
  showProblems: () => void,
) {
  const active = useRef<Check>(undefined);
  const [view, setView] = useState<View>();
  const cancelToken = useCallback(
    (token: string) => {
      void call("cancelEslint", sessionId, token).catch(() => {});
    },
    [sessionId],
  );
  const cancel = useCallback(() => {
    const check = active.current;
    active.current = undefined;
    if (check?.token) cancelToken(check.token);
  }, [cancelToken]);
  const clear = useCallback(() => {
    cancel();
    setView(undefined);
  }, [cancel]);
  useLayoutEffect(() => cancel, [cancel]);

  function current(check: Check) {
    return (
      active.current === check &&
      pane.current?.getModel() === check.model &&
      check.model.getVersionId() === check.version
    );
  }

  async function prepare() {
    const model = pane.current?.getModel();
    if (!model || active.current) return;
    const check: Check = { model, version: model.getVersionId() };
    active.current = check;
    setView({ kind: "preparing" });
    const result = await call("prepareEslint", sessionId, path).catch(
      (): EslintFailure => ({ kind: "failed" }),
    );
    if (!current(check)) {
      if ("token" in result) cancelToken(result.token);
      return;
    }
    if ("token" in result) {
      check.token = result.token;
      setView({
        kind: "confirm",
        cwd: result.cwd,
        executable: result.executable,
        config: result.config,
        executionDirectory: result.executionDirectory,
        inputLimitBytes: result.inputLimitBytes,
      });
    } else {
      active.current = undefined;
      setView(result);
      showProblems();
    }
  }

  async function run() {
    const check = active.current;
    if (view?.kind !== "confirm" || !check?.token || !current(check)) return;
    const source = check.model.getValue(undefined, true);
    // Count UTF-8 before IPC so an oversized buffer never has to cross it.
    if (new TextEncoder().encode(source).byteLength > view.inputLimitBytes) {
      cancel();
      setView({ kind: "inputLimit" });
      showProblems();
      return;
    }
    setView({ kind: "running" });
    showProblems();
    const result = await call(
      "runEslint",
      sessionId,
      path,
      check.token,
      source,
    ).catch((): EslintFailure => ({ kind: "failed" }));
    if (current(check)) {
      active.current = undefined;
      setView(result);
    }
  }

  const supported = /\.(?:[cm]?[jt]s|[jt]sx)$/i.test(path);
  const actionLabel =
    view?.kind === "running"
      ? tr("ESLint を中止", "Stop ESLint")
      : tr("ESLint で検査", "Check with ESLint");
  const confirmLabel = tr("ESLint を実行", "Run ESLint");
  const toolbar = supported && (
    <button
      className={editorAction}
      type="button"
      title={actionLabel}
      aria-label={actionLabel}
      aria-disabled={view?.kind === "preparing" || view?.kind === "confirm"}
      onClick={() => {
        if (view?.kind === "running") {
          cancel();
          setView({ kind: "cancelled" });
        } else void prepare();
      }}
    >
      <Run aria-hidden="true" />
      <span className="@max-[340px]:sr-only">ESLint</span>
    </button>
  );

  const confirmation = view?.kind === "confirm" && (
    <Modal title={confirmLabel} close={clear}>
      <section className="dialog relative max-w-[calc(100vw-1.5rem)]">
        <h3>{confirmLabel}</h3>
        <p>
          {tr(
            "現在の本文を検査します。ESLint と、設定が読み込むプラグインや依存関係はローカルユーザーの権限で動き、作業ツリーの外にもアクセスできます。信頼できるものだけ実行してください。",
            "Checks the current buffer. ESLint and the plugins and dependencies loaded by its configuration run with your local user permissions and can access files outside the worktree. Only proceed if you trust them.",
          )}
        </p>
        <dl className="my-3 grid gap-2 wrap-anywhere">
          <div>
            <dt className="text-xs text-[#a8b6ae]">
              {tr("作業ツリー", "Worktree")}
            </dt>
            <dd className="m-0">
              <code>{view.cwd}</code>
            </dd>
          </div>
          {view.executionDirectory !== view.cwd && (
            <div>
              <dt className="text-xs text-[#a8b6ae]">
                {tr("実行ディレクトリ", "Working directory")}
              </dt>
              <dd className="m-0">
                <code>{view.executionDirectory}</code>
              </dd>
            </div>
          )}
          <div>
            <dt className="text-xs text-[#a8b6ae]">{tr("ファイル", "File")}</dt>
            <dd className="m-0">
              <code>{path}</code>
            </dd>
          </div>
          <div>
            <dt className="text-xs text-[#a8b6ae]">
              {tr("設定ファイル", "Configuration")}
            </dt>
            <dd className="m-0">
              <code>{view.config}</code>
            </dd>
          </div>
          <div>
            <dt className="text-xs text-[#a8b6ae]">
              {tr("実行ファイル", "Executable")}
            </dt>
            <dd className="m-0">
              <code>{view.executable}</code>
            </dd>
          </div>
        </dl>
        <div className="bar flex justify-end gap-2">
          <button type="button" onClick={clear}>
            {tr("キャンセル", "Cancel")}
          </button>
          <button type="button" className="primary" onClick={() => void run()}>
            {confirmLabel}
          </button>
        </div>
      </section>
    </Modal>
  );

  const results = view &&
    view.kind !== "confirm" &&
    view.kind !== "preparing" && (
      <section aria-label="ESLint" className="grid min-w-0 gap-1">
        <h4 className="m-0 font-semibold text-[#ccd9d1]">ESLint</h4>
        {view.kind === "running" ? (
          <output>{tr("検査中…", "Checking…")}</output>
        ) : view.kind === "ignored" ? (
          <output>
            {tr(
              "このファイルは無視設定または対象ファイルの指定により検査されませんでした。",
              "This file was excluded by ESLint’s ignore or file selection settings.",
            )}
          </output>
        ) : view.kind === "checked" ? (
          <>
            <output
              className={
                view.total && view.issues.length === view.total ? "sr-only" : ""
              }
            >
              {view.total === 0
                ? tr("指摘はありません。", "No ESLint issues.")
                : tr(
                    `${view.total} 件中 ${view.issues.length} 件を表示しています。`,
                    `Showing ${view.issues.length} of ${view.total} issues.`,
                  )}
            </output>
            <ul className="m-0 grid list-none gap-1 p-0">
              {view.issues.map((issue, index) => {
                const model = pane.current?.getModel();
                const version = model?.getVersionId();
                const position =
                  issue.line && issue.column
                    ? { lineNumber: issue.line, column: issue.column }
                    : undefined;
                const valid =
                  position &&
                  model?.validatePosition(position).equals(position);
                const content = (
                  <>
                    <small
                      className={
                        issue.severity === 2
                          ? "text-[#ffaaa2]"
                          : "text-[#e5c583]"
                      }
                    >
                      {issue.severity === 2
                        ? tr("エラー", "Error")
                        : tr("警告", "Warning")}
                    </small>
                    {position && (
                      <small>
                        {position.lineNumber}:{position.column}
                      </small>
                    )}
                    {issue.ruleId && <code>{issue.ruleId}</code>}
                    <span>{issue.message}</span>
                  </>
                );
                return (
                  <li key={index} className="min-w-0">
                    {valid ? (
                      <button
                        type="button"
                        className="flex w-full flex-wrap items-baseline gap-x-2 rounded-sm px-1 text-left hover:bg-[#29342e]"
                        onClick={() => {
                          const editor = pane.current;
                          if (
                            !editor ||
                            editor.getModel() !== model ||
                            model?.getVersionId() !== version
                          )
                            return;
                          editor.setPosition(position);
                          editor.revealPositionInCenterIfOutsideViewport(
                            position,
                          );
                          editor.focus();
                        }}
                      >
                        {content}
                      </button>
                    ) : (
                      <div className="flex flex-wrap items-baseline gap-x-2 px-1">
                        {content}
                      </div>
                    )}
                  </li>
                );
              })}
            </ul>
          </>
        ) : view.kind === "cancelled" ? (
          <output>{explainFailure(view.kind)}</output>
        ) : (
          <p role="alert">{explainFailure(view.kind)}</p>
        )}
      </section>
    );

  return {
    toolbar,
    confirmation,
    results,
    clear,
    count: view?.kind === "checked" ? view.total : 0,
  };
}
