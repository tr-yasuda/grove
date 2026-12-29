import { FileAction } from "./FileActionBar.tsx";
import type { editor } from "monaco-editor/editor/editor.api.js";
import { useCallback, useLayoutEffect, useRef, useState } from "react";
import type { LintFailure } from "../../../src/modules/editor/lintProcess.ts";
import type { JshintResult } from "../../../src/modules/editor/jshintProcess.ts";
import type { StylelintResult } from "../../../src/modules/editor/stylelintProcess.ts";
import { call } from "../../shared/bridge.ts";
import { Run, Square } from "../../shared/icons.ts";
import { tr } from "../../shared/ja.ts";
import { editorAction } from "./editorStyles.ts";
import { LintConfirmation } from "./LintConfirmation.tsx";
import { LintIssues } from "./LintIssues.tsx";

type Tool = "Stylelint" | "JSHint";

type Target = Extract<
  Awaited<ReturnType<typeof call<"prepareStylelint">>>,
  { token: string }
>;
type View =
  | { kind: "preparing" }
  | { kind: "running" }
  | { kind: "confirm"; target: Target }
  | StylelintResult
  | JshintResult;

type Check = { model: editor.ITextModel; version: number; token?: string };

function failureMessage(tool: Tool, kind: LintFailure["kind"]) {
  switch (kind) {
    case "unavailable":
      return tr(
        `この作業ツリーに導入された ${tool} を実行できません。依存関係を確認してください。`,
        `Cannot run ${tool} from this worktree. Check its dependencies.`,
      );
    case "unsupportedVersion":
      return tool === "JSHint"
        ? tr(
            "この検査には JSHint 2.13.6 が必要です。作業ツリーのバージョンを確認してください。",
            "This check requires JSHint 2.13.6. Check the version installed in the worktree.",
          )
        : tr(
            "この検査には Stylelint 18.1 以上の 18 系が必要です。作業ツリーの Stylelint のバージョンを確認してください。",
            "This check requires Stylelint 18.1 or later in the 18.x series. Check the version installed in the worktree.",
          );
    case "noConfig":
      return tool === "JSHint"
        ? tr(
            "JSHint の設定または除外ファイルを読み込めません。.jshintrc、jshintConfig を含む package.json、.jshintignore に作業ツリー内の通常ファイルを使用してください。",
            "Could not read the JSHint configuration or ignore file. Use regular files in this worktree for .jshintrc, package.json with jshintConfig, and .jshintignore.",
          )
        : tr(
            "作業ツリー内に読み込める Stylelint の設定がありません。JSON、YAML、JavaScript、TypeScript、または package.json の stylelint プロパティを使用してください。",
            "No readable Stylelint configuration was found in this worktree. Use JSON, YAML, JavaScript, TypeScript, or a stylelint property in package.json.",
          );
    case "changed":
      return tr(
        `ファイル、設定、実行ファイルを照合できませんでした。もう一度「${tool} で検査」から確認してください。`,
        `Could not verify the file, configuration, or executable. Open Check with ${tool} to review them again.`,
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
      return tr(`${tool} の実行が時間切れになりました。`, `${tool} timed out.`);
    case "outputLimit":
      return tr(
        `${tool} の出力が上限を超えました。`,
        `${tool} exceeded the output limit.`,
      );
    case "configuration":
      return tool === "JSHint"
        ? tr(
            "JSHint の設定に問題があります。確認画面で表示した .jshintrc または package.json の JSON と JSHint の設定項目を確認してください。",
            "There is a problem with the JSHint configuration. Check the JSON and JSHint options in the .jshintrc or package.json shown in the confirmation dialog.",
          )
        : tr(
            "Stylelint の設定に問題があり、検査できませんでした。実行ディレクトリの端末で設定エラーを確認してください。",
            "Stylelint could not check this file because of a configuration error. Inspect the configuration error in a terminal from the working directory.",
          );
    case "invalidOutput":
      return tr(
        `${tool} がこのファイルの JSON 診断結果を返しませんでした。`,
        `${tool} did not return JSON diagnostics for this file.`,
      );
    case "failed":
      return tr(`${tool} の実行に失敗しました。`, `Could not run ${tool}.`);
    case "cancelled":
      return tr(
        `${tool} の検査を中止しました。`,
        `The ${tool} check was stopped.`,
      );
  }
}

export function useManualLintCheck(
  tool: Tool,
  sessionId: string,
  path: string,
  pane: React.RefObject<editor.IStandaloneCodeEditor | null>,
  showProblems: () => void,
) {
  const isJshint = tool === "JSHint";
  const active = useRef<Check>(undefined);
  const [view, setView] = useState<View>();
  const cancel = useCallback(
    (token: string) => {
      void call(
        isJshint ? "cancelJshint" : "cancelStylelint",
        sessionId,
        token,
      ).catch(() => {});
    },
    [isJshint, sessionId],
  );
  const stop = useCallback(() => {
    const check = active.current;
    active.current = undefined;
    if (check?.token) cancel(check.token);
  }, [cancel]);
  const clear = useCallback(() => {
    stop();
    setView(undefined);
  }, [stop]);

  useLayoutEffect(() => stop, [path, stop]);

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
    const target = await call(
      isJshint ? "prepareJshint" : "prepareStylelint",
      sessionId,
      path,
    ).catch((): LintFailure => ({ kind: "failed" }));
    if (!current(check)) {
      if ("token" in target) cancel(target.token);
      return;
    }
    if ("token" in target) {
      check.token = target.token;
      setView({ kind: "confirm", target });
    } else {
      active.current = undefined;
      setView(target);
      showProblems();
    }
  }

  async function run() {
    const check = active.current;
    if (view?.kind !== "confirm" || !check?.token || !current(check)) return;
    const source = check.model.getValue(undefined, true);
    if (
      new TextEncoder().encode(source).byteLength > view.target.inputLimitBytes
    ) {
      stop();
      setView({ kind: "inputLimit" });
      showProblems();
      return;
    }
    setView({ kind: "running" });
    showProblems();
    const result = await call(
      isJshint ? "runJshint" : "runStylelint",
      sessionId,
      path,
      check.token,
      source,
    ).catch((): LintFailure => ({ kind: "failed" }));
    if (!current(check)) return;
    active.current = undefined;
    setView(result);
  }

  const running = view?.kind === "running";
  const startNames = [`${tool} で検査`, `Check with ${tool}`] as const;
  const stopNames = [`${tool} を中止`, `Stop ${tool}`] as const;
  const label = running ? tr(...stopNames) : tr(...startNames);
  const searchNames = running ? [...startNames, ...stopNames] : startNames;
  const Icon = running ? Square : Run;
  const supported = isJshint
    ? /\.[cm]?js$/i.test(path)
    : /\.(?:css|pcss|postcss)$/i.test(path);
  const toolbar = supported && (
    <FileAction terms={searchNames.join(" ")}>
      <button
        type="button"
        className={editorAction}
        title={label}
        aria-label={label}
        aria-disabled={view?.kind === "confirm" || view?.kind === "preparing"}
        onClick={() => {
          if (running) {
            stop();
            setView({ kind: "cancelled" });
          } else void prepare();
        }}
      >
        <Icon aria-hidden="true" />
        <span data-file-action-label className="@max-[340px]:sr-only">
          {tool}
        </span>
      </button>
    </FileAction>
  );
  const confirmation = view?.kind === "confirm" && (
    <LintConfirmation
      title={tr(`${tool} を実行`, `Run ${tool}`)}
      target={view.target}
      path={path}
      description={tr("現在の本文を検査します。", "Check the current buffer.")}
      permissionNotice={
        isJshint
          ? tr(
              "JSHint は作業ツリーの実行ファイルと依存関係を読み込みます。ローカルユーザーの権限で動き、作業ツリーの外にもアクセスできます。信頼できる作業ツリーで実行してください。",
              "JSHint loads the executable and dependencies from the worktree. It runs with your local user permissions and can access files outside the worktree. Run it in a worktree you trust.",
            )
          : tr(
              "Stylelint は作業ツリーの設定や依存関係、プラグインを読み込みます。ローカルユーザーの権限で動き、作業ツリーの外にもアクセスできます。信頼できる作業ツリーで実行してください。",
              "Stylelint loads configuration, dependencies, and plugins from the worktree. It runs with your local user permissions and can access files outside the worktree. Run it in a worktree you trust.",
            )
      }
      close={clear}
      run={run}
    />
  );
  const results = view &&
    view.kind !== "confirm" &&
    view.kind !== "preparing" && (
      <section aria-label={tool} className="grid min-w-0 gap-1">
        <h4 className="m-0 font-semibold text-[#ccd9d1]">{tool}</h4>
        {view.kind === "running" ? (
          <output>{tr("検査中…", "Checking…")}</output>
        ) : view.kind === "ignored" ? (
          <output>
            {tr(
              `このファイルは ${tool} の無視設定に該当します。`,
              `${tool} ignored this file.`,
            )}
          </output>
        ) : view.kind === "unsupportedConfiguration" ? (
          <p role="alert">
            {tr(
              `Grove の JSHint 検査は設定の ${view.option} に対応していません。作業ツリーの端末で JSHint を実行してください。`,
              `Grove's JSHint check does not support the ${view.option} option. Run JSHint in a terminal from the worktree to use this configuration.`,
            )}
          </p>
        ) : view.kind === "autofixed" ? (
          <p role="alert">
            {tr(
              "Stylelint が自動修正した本文の結果を返しました。設定の fix を無効にしてから再試行してください。",
              "Stylelint returned results for an automatically fixed buffer. Disable fix in the configuration, then run the check again.",
            )}
          </p>
        ) : view.kind === "checked" ? (
          <LintIssues
            empty={tr("指摘はありません。", `No ${tool} issues.`)}
            total={view.total}
            issues={view.issues}
            pane={pane}
            allowLineOnly={isJshint}
          />
        ) : view.kind === "cancelled" ? (
          <output>{failureMessage(tool, view.kind)}</output>
        ) : (
          <p role="alert">{failureMessage(tool, view.kind)}</p>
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
