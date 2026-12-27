import { editor } from "monaco-editor/editor/editor.api.js";
import { useCallback, useLayoutEffect, useRef, useState } from "react";
import type {
  EslintFailure,
  EslintIssue,
  EslintMode,
  EslintResult,
} from "../../../src/modules/editor/eslintProcess.ts";
import { call } from "../../shared/bridge.ts";
import { Run, Square, SquareStack } from "../../shared/icons.ts";
import { tr } from "../../shared/ja.ts";
import { Modal } from "../../shared/Modal.tsx";
import { EditPreview } from "./EditPreview.tsx";
import { EslintIssues } from "./EslintIssues.tsx";
import { editorAction } from "./editorStyles.ts";
import { applyPreviewEdits } from "./formattingEdits.ts";
import { originalEndings } from "./lineEndings.ts";

type Confirmation = Extract<
  Awaited<ReturnType<typeof call<"prepareEslint">>>,
  { token: string }
>;
type Fixed = Extract<EslintResult, { kind: "fixed" }>;
type Checked = Extract<EslintResult, { kind: "checked" }>;
type View =
  | { kind: "preparing" | "running"; mode: EslintMode }
  | { kind: "confirm"; target: Confirmation; mode: EslintMode }
  | {
      kind: "preview";
      result: Fixed;
      editableSource: string;
      editableReplacement: string;
      language: string;
      config: string;
    }
  | (Checked & { notice?: "unchanged" | "applied" })
  | Exclude<EslintResult, Fixed | Checked>
  | { kind: "lineEndings" | "unrepresentable" | "applyFailed" };

type EslintRun = {
  model: editor.ITextModel;
  version: number;
  mode: EslintMode;
  token?: string;
};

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
        "対象を確認できませんでした。ファイルと ESLint を確認してから、もう一度実行を承認してください。",
        "The target could not be verified. Check the file and ESLint, then approve a new run.",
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
    case "fatal":
      return tr(
        "ESLint が致命的なエラーを返しました。「ESLint で検査」で原因を確認してください。",
        "ESLint reported a fatal error. Use Check with ESLint to inspect it.",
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

function editorPositions(issues: EslintIssue[], editableLeadingBom: boolean) {
  // ESLint excludes the first BOM from its columns. A U+FEFF inserted at the
  // start of an existing Monaco model still takes up an editable column.
  if (!editableLeadingBom) return issues;
  return issues.map((issue) =>
    issue.line === 1 && issue.column
      ? { ...issue, column: issue.column + 1 }
      : issue,
  );
}

export function useEslintCheck(
  sessionId: string,
  path: string,
  pane: React.RefObject<editor.IStandaloneCodeEditor | null>,
  showProblems: () => void,
  { mixedOrCr, allowFix }: { mixedOrCr: boolean; allowFix: boolean },
) {
  const active = useRef<EslintRun>(undefined);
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
  useLayoutEffect(() => cancel, [cancel, path]);

  function current(check: EslintRun) {
    const currentPane = pane.current;
    return (
      currentPane !== null &&
      active.current === check &&
      currentPane.getModel() === check.model &&
      check.model.getVersionId() === check.version &&
      (check.mode === "check" ||
        !currentPane.getOption(editor.EditorOption.readOnly))
    );
  }

  async function prepare(mode: EslintMode) {
    const currentPane = pane.current;
    if (!currentPane || active.current) return;
    const model = currentPane.getModel();
    if (!model) return;
    if (mode === "fix") {
      if (!allowFix || currentPane.getOption(editor.EditorOption.readOnly))
        return;
      if (mixedOrCr) {
        setView({ kind: "lineEndings" });
        showProblems();
        return;
      }
    }
    const check: EslintRun = { model, version: model.getVersionId(), mode };
    active.current = check;
    setView({ kind: "preparing", mode });
    const result = await call("prepareEslint", sessionId, path, mode).catch(
      (): EslintFailure => ({ kind: "failed" }),
    );
    if (!current(check)) {
      if ("token" in result) cancelToken(result.token);
      return;
    }
    if ("token" in result) {
      check.token = result.token;
      setView({ kind: "confirm", target: result, mode });
    } else {
      active.current = undefined;
      setView(result);
      showProblems();
    }
  }

  async function run() {
    const check = active.current;
    if (
      view?.kind !== "confirm" ||
      !check?.token ||
      check.mode !== view.mode ||
      !current(check)
    )
      return;
    const source = check.model.getValue(undefined, true);
    // Count UTF-8 before IPC so an oversized buffer never has to cross it.
    if (
      new TextEncoder().encode(source).byteLength > view.target.inputLimitBytes
    ) {
      cancel();
      setView({ kind: "inputLimit" });
      showProblems();
      return;
    }
    setView({ kind: "running", mode: check.mode });
    showProblems();
    const result = await call(
      "runEslint",
      sessionId,
      path,
      check.token,
      source,
      check.mode,
    ).catch((): EslintFailure => ({ kind: "failed" }));
    if (!current(check)) return;
    delete check.token;
    const editableSource = check.model.getValue();
    const bomLength = source.length - editableSource.length;
    const editableLeadingBom =
      !bomLength && editableSource.startsWith("\uFEFF");
    if (result.kind === "fixed") {
      const endings = originalEndings(result.text);
      const expectedEndings = check.model.getEOL() === "\r\n" ? "CRLF" : "LF";
      if (
        result.text.startsWith("\uFEFF") === source.startsWith("\uFEFF") &&
        (endings === "none" || endings === expectedEndings)
      ) {
        const editableReplacement = result.text.slice(bomLength);
        setView({
          kind: "preview",
          result: {
            ...result,
            issues: editorPositions(result.issues, editableLeadingBom),
          },
          editableSource,
          editableReplacement,
          language: check.model.getLanguageId(),
          config: view.target.config,
        });
        return;
      }
      setView({ kind: "unrepresentable" });
    } else if (result.kind === "checked") {
      setView({
        ...result,
        issues: editorPositions(result.issues, editableLeadingBom),
        notice: check.mode === "fix" ? "unchanged" : undefined,
      });
    } else setView(result);
    active.current = undefined;
  }

  function apply(edits: editor.IIdentifiedSingleEditOperation[]) {
    const check = active.current;
    if (view?.kind !== "preview" || !check || !current(check)) return;
    const applied = applyPreviewEdits(
      pane,
      "grove.eslint.fix",
      edits,
      view.editableReplacement,
    );
    clear();
    if (applied)
      setView({
        kind: "checked",
        total: view.result.total,
        issues: view.result.issues,
        notice: "applied",
      });
    else setView({ kind: "applyFailed" });
  }

  function action(mode: EslintMode) {
    const running = view?.kind === "running" && view.mode === mode;
    const pending =
      view?.kind === "preparing" ||
      view?.kind === "confirm" ||
      view?.kind === "running" ||
      view?.kind === "preview";
    const Icon = running ? Square : mode === "fix" ? SquareStack : Run;
    const label = running
      ? tr("ESLint を中止", "Stop ESLint")
      : mode === "fix"
        ? tr("ESLint の修正を確認", "Preview ESLint fixes")
        : tr("ESLint で検査", "Check with ESLint");
    return (
      <button
        className={editorAction}
        type="button"
        title={label}
        aria-label={label}
        aria-disabled={pending && !running}
        disabled={mode === "fix" && !allowFix && !running}
        onClick={() => {
          if (running) {
            cancel();
            setView({ kind: "cancelled" });
          } else void prepare(mode);
        }}
      >
        <Icon aria-hidden="true" />
        <span className="@max-[340px]:sr-only">
          {mode === "fix" ? tr("ESLint 修正", "ESLint fixes") : "ESLint"}
        </span>
      </button>
    );
  }

  const toolbar = /\.(?:[cm]?[jt]s|[jt]sx)$/i.test(path) && (
    <>
      {action("check")}
      {action("fix")}
    </>
  );
  const fixConfirmation = view?.kind === "confirm" && view.mode === "fix";
  const confirmLabel = fixConfirmation
    ? tr("ESLint の自動修正を実行", "Run ESLint autofix")
    : tr("ESLint を実行", "Run ESLint");
  const confirmation =
    view?.kind === "confirm" ? (
      <Modal title={confirmLabel} close={clear}>
        <section className="dialog relative max-w-[calc(100vw-1.5rem)]">
          <h3>{confirmLabel}</h3>
          <p>
            {fixConfirmation
              ? tr(
                  "現在の本文で自動修正を計算します。差分を確認してからエディターに適用できます。",
                  "Compute automatic fixes for the current buffer. Review the changes before applying them in the editor.",
                )
              : tr(
                  "現在の本文を検査します。",
                  "Check the current buffer.",
                )}{" "}
            {tr(
              "ESLint と、設定が読み込むプラグインや依存関係はローカルユーザーの権限で動き、作業ツリーの外にもアクセスできます。信頼できるものだけ実行してください。",
              "ESLint and the plugins and dependencies loaded by its configuration run with your local user permissions and can access files outside the worktree. Only proceed if you trust them.",
            )}
          </p>
          <dl className="my-3 grid gap-2 wrap-anywhere">
            {[
              [tr("作業ツリー", "Worktree"), view.target.cwd],
              ...(view.target.executionDirectory !== view.target.cwd
                ? [
                    [
                      tr("実行ディレクトリ", "Working directory"),
                      view.target.executionDirectory,
                    ],
                  ]
                : []),
              [tr("ファイル", "File"), path],
              [tr("設定ファイル", "Configuration"), view.target.config],
              [tr("実行ファイル", "Executable"), view.target.executable],
            ].map(([label, value]) => (
              <div key={label}>
                <dt className="text-xs text-[#a8b6ae]">{label}</dt>
                <dd className="m-0">
                  <code>{value}</code>
                </dd>
              </div>
            ))}
          </dl>
          <div className="bar flex flex-wrap justify-end gap-2">
            <button type="button" onClick={clear}>
              {tr("キャンセル", "Cancel")}
            </button>
            <button
              type="button"
              className="primary"
              onClick={() => void run()}
            >
              {confirmLabel}
            </button>
          </div>
        </section>
      </Modal>
    ) : view?.kind === "preview" ? (
      <EditPreview
        title={tr("ESLint の修正差分", "ESLint fixes")}
        beforeLabel={tr("修正前", "Before fixes")}
        afterLabel={tr("修正後", "After fixes")}
        path={path}
        language={view.language}
        editableSource={view.editableSource}
        editableReplacement={view.editableReplacement}
        config={view.config}
        close={clear}
        apply={apply}
      >
        <h4 className="mb-1 mt-2">
          {tr("修正後に残る指摘", "Issues remaining after fixes")}
        </h4>
        <div className="max-h-[16vh] overflow-y-auto wrap-anywhere">
          <EslintIssues total={view.result.total} issues={view.result.issues} />
        </div>
      </EditPreview>
    ) : undefined;

  const results = view &&
    view.kind !== "confirm" &&
    view.kind !== "preparing" &&
    view.kind !== "preview" && (
      <section aria-label="ESLint" className="grid min-w-0 gap-1">
        <h4 className="m-0 font-semibold text-[#ccd9d1]">ESLint</h4>
        {view.kind === "running" ? (
          <output>
            {view.mode === "fix"
              ? tr("自動修正を計算中…", "Computing fixes…")
              : tr("検査中…", "Checking…")}
          </output>
        ) : view.kind === "ignored" ? (
          <output>
            {tr(
              "このファイルは無視設定または対象ファイルの指定により検査されませんでした。",
              "This file was excluded by ESLint’s ignore or file selection settings.",
            )}
          </output>
        ) : view.kind === "checked" ? (
          <>
            {view.notice === "unchanged" && (
              <output>
                {tr(
                  "ESLint による自動修正はありません。",
                  "ESLint made no automatic fixes.",
                )}
              </output>
            )}
            {view.notice === "applied" && (
              <output>
                {tr(
                  "修正を適用しました。エディターで元に戻せます。",
                  "Fixes applied. You can undo them in the editor.",
                )}
              </output>
            )}
            <EslintIssues total={view.total} issues={view.issues} pane={pane} />
          </>
        ) : view.kind === "lineEndings" ? (
          <p role="alert">
            {tr(
              "改行コードが混在しているか、CR が使われています。元の改行を保つには端末で確認してください。",
              "This file contains mixed or CR line endings. Check it in the terminal to preserve them.",
            )}
          </p>
        ) : view.kind === "unrepresentable" ? (
          <p role="alert">
            {tr(
              "修正に改行コードまたは BOM の変更が含まれます。差分全体を端末で確認してください。",
              "The fixes change line endings or the BOM. Review the full diff in the terminal.",
            )}
          </p>
        ) : view.kind === "applyFailed" ? (
          <p role="alert">
            {tr(
              "修正差分を現在の本文に適用できませんでした。もう一度差分を確認してください。",
              "Could not apply the fixes to the current buffer. Preview the fixes again.",
            )}
          </p>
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
