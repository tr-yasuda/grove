import { FileAction } from "./FileActionBar.tsx";
import { useEslintCheck } from "./EslintCheck.tsx";
import { useManualLintCheck } from "./ManualLintCheck.tsx";
import { useKotlinCheck } from "./KotlinCheck.tsx";
import { useShellCheck } from "./ShellCheck.tsx";
import { ActivePlugins, markdown } from "../plugins/bundled.ts";
import { PluginPreview } from "../plugins/PluginPreview.tsx";
import type { Installed } from "../plugins/installation.ts";
import { editor, MarkerSeverity } from "monaco-editor/editor/editor.api.js";
import {
  lazy,
  Suspense,
  useState,
  useContext,
  useRef,
  useLayoutEffect,
} from "react";
import { call } from "../../shared/bridge.ts";
import { showIssues } from "./editorTools.ts";
import { editorAction, editorPanel } from "./editorStyles.ts";
import { Format, Preview, Problem, Run } from "../../shared/icons.ts";
import { english, tr } from "../../shared/ja.ts";
import type { JavaInspectionMode } from "../../../src/modules/java/java.ts";

const DocumentPreview = lazy(() => import("../preview/Preview.tsx"));
const SqliteMigration = lazy(() => import("../sqlite/SqliteMigration.tsx"));
const problemColor = {
  [MarkerSeverity.Error]: "text-[#ef928b]",
  [MarkerSeverity.Warning]: "text-[#e7be81]",
  [MarkerSeverity.Info]: "text-[#91cafa]",
  [MarkerSeverity.Hint]: "text-[#9cb0a6]",
};
type PreviewProvider = "sql" | "migration" | Installed;
type PreviewState =
  | { provider: PreviewProvider; text: string }
  | {
      provider: Installed;
      live: { pane: editor.IStandaloneCodeEditor; model: editor.ITextModel };
    };

export function useInspection(
  sessionId: string,
  path: string,
  pane: React.RefObject<editor.IStandaloneCodeEditor | null>,
  eslintFix: { mixedOrCr: boolean; allowFix: boolean },
  projectFiles?: readonly string[],
) {
  const [issues, report] = useState<editor.IMarker[]>([]);
  const [visible, setIssuesVisible] = useState(false);
  const showProblems = () => setIssuesVisible(true);
  const eslint = useEslintCheck(sessionId, path, pane, showProblems, eslintFix);
  const stylelint = useManualLintCheck(
    "Stylelint",
    sessionId,
    path,
    pane,
    showProblems,
  );
  const jshint = useManualLintCheck(
    "JSHint",
    sessionId,
    path,
    pane,
    showProblems,
  );
  const kotlin = useKotlinCheck(sessionId, path, pane, () =>
    setIssuesVisible(true),
  );
  const shell = useShellCheck(sessionId, path, pane, () =>
    setIssuesVisible(true),
  );
  const plugins = useContext(ActivePlugins);
  const lowerPath = path.toLowerCase();
  const providers: PreviewProvider[] = plugins.filter(({ plugin }) =>
    plugin.preview.some((extension) => lowerPath.endsWith("." + extension)),
  );
  if (lowerPath.endsWith(".sql")) {
    if (projectFiles) providers.unshift("migration");
    providers.unshift("sql");
  }
  const [preview, setPreview] = useState<PreviewState>();
  const migrationOpener = useRef<HTMLButtonElement>(null);
  const [waiting, setWaiting] = useState<JavaInspectionMode>();
  const [inspection, setInspection] = useState<
    JavaInspectionMode | "failed" | "changed"
  >();
  const [excerpt, setExcerpt] = useState<{
    issue: editor.IMarker;
    before: string;
    after: string;
  }>();
  function reveal(issue: editor.IMarker) {
    const view = pane.current;
    const model = view?.getModel();
    if (
      !view ||
      !model ||
      !kotlin.canReveal(issue, model) ||
      !shell.canReveal(issue, model)
    )
      return;
    const position = {
      lineNumber: issue.startLineNumber,
      column: issue.startColumn,
    };
    const renderLimit = view.getOption(
      editor.EditorOption.stopRenderingLineAfter,
    );
    view.setPosition(position);
    if (renderLimit >= 0 && position.column > renderLimit) {
      const text = model.getLineContent(position.lineNumber);
      const offset = position.column - 1;
      const contextCharacters = 80;
      setExcerpt({
        issue,
        before: text.slice(Math.max(0, offset - contextCharacters), offset),
        after: text.slice(offset, offset + contextCharacters),
      });
      view.revealLineInCenter(position.lineNumber);
    } else {
      setExcerpt(undefined);
      view.revealPositionInCenter(position);
    }
    view.focus();
  }

  const scope = tr(
    "このファイルと JDK のみ。外部の型は解決できません。",
    "This file and the JDK only. External types cannot be resolved.",
  );

  const javaChecks: {
    mode: JavaInspectionMode;
    names: readonly [string, string];
    compactLabel?: string;
    title?: string;
  }[] = [
    { mode: "syntax", names: ["構文検査", "Check syntax"] },
    { mode: "types", names: ["型検査", "Check types"], title: scope },
    {
      mode: "bean-validation",
      names: ["Bean Validation 検査", "Check Bean Validation"],
      compactLabel: "Bean Validation",
    },
  ];

  async function inspect(mode: JavaInspectionMode) {
    const model = pane.current?.getModel();
    if (!model || waiting) return;
    const version = model.getVersionId();
    const isCurrentModel = () =>
      pane.current?.getModel() === model && !model.isDisposed();
    setExcerpt(undefined);
    setWaiting(mode);
    setInspection(undefined);
    showIssues(model, []);
    setIssuesVisible(true);
    try {
      const result = await call("diagnose", model.getValue(), {
        fileName: path.slice(path.lastIndexOf("/") + 1),
        locale: english ? "en" : "ja",
        mode,
      });
      if (!isCurrentModel() || model.getVersionId() !== version) return;
      showIssues(model, result);
      setInspection(mode);
    } catch {
      if (isCurrentModel()) setInspection("failed");
    } finally {
      if (isCurrentModel() && model.getVersionId() !== version)
        setInspection("changed");
      setWaiting(undefined);
    }
  }
  const visiblePreview =
    preview && providers.includes(preview.provider) ? preview : undefined;
  if (preview && !visiblePreview) setPreview(undefined);

  useLayoutEffect(() => {
    if (!visiblePreview || !("live" in visiblePreview)) return;
    const { pane: current, model } = visiblePreview.live;
    const close = () =>
      setPreview((previous) =>
        previous === visiblePreview ? undefined : previous,
      );
    if (current.getModel() !== model || model.isDisposed()) {
      close();
      return;
    }
    const replaced = current.onDidChangeModel(close);
    const disposed = model.onWillDispose(close);
    return () => {
      replaced.dispose();
      disposed.dispose();
    };
  }, [visiblePreview]);

  function togglePreview(provider: PreviewProvider) {
    const current = pane.current;
    const model = current?.getModel();
    if (!current || !model || visiblePreview?.provider === provider)
      return setPreview(undefined);
    if (typeof provider !== "string" && provider.plugin === markdown) {
      setPreview({ provider, live: { pane: current, model } });
    } else setPreview({ provider, text: current.getValue() });
  }

  const toolbar = (
    <>
      {eslint.toolbar}
      {stylelint.toolbar}
      {jshint.toolbar}
      {kotlin.toolbar}
      {shell.toolbar}
      {providers.map((provider) => {
        const plugin =
          typeof provider === "string" ? undefined : provider.plugin;
        const startNames: readonly [string, string] =
          provider === "sql"
            ? ["一時DBで実行", "Run in memory"]
            : provider === "migration"
              ? ["移行を試す", "Try migration"]
              : provider.plugin.id === markdown.id
                ? ["プレビュー", "Preview"]
                : [provider.plugin.name, provider.plugin.name];
        const showing = visiblePreview?.provider === provider;
        const closeNames = ["閉じる", "Close"] as const;
        const label = showing ? tr(...closeNames) : tr(...startNames);
        const searchNames = showing
          ? [...startNames, ...closeNames]
          : startNames;
        const terms = `${searchNames.join(" ")} ${plugin?.name ?? (provider === "sql" ? "SQL" : "migration")}`;
        return (
          <FileAction
            key={typeof provider === "string" ? provider : provider.plugin.id}
            terms={terms}
          >
            <button
              ref={provider === "migration" ? migrationOpener : undefined}
              aria-expanded={provider === "migration" ? showing : undefined}
              type="button"
              className={editorAction}
              title={plugin?.name}
              onClick={() => togglePreview(provider)}
            >
              <Preview />
              {label}
            </button>
          </FileAction>
        );
      })}
      {/\.java$/i.test(path) &&
        javaChecks.map(({ mode, names, compactLabel, title }) => {
          const label = tr(...names);
          const checking = waiting === mode;
          const visibleLabel = checking ? tr("検査中…", "Checking…") : label;
          return (
            <FileAction key={mode} terms={names.join(" ")}>
              <button
                type="button"
                className={editorAction}
                disabled={!!waiting}
                aria-label={compactLabel ? visibleLabel : undefined}
                title={title ?? (compactLabel ? label : undefined)}
                onClick={() => void inspect(mode)}
              >
                <Run aria-hidden="true" className="@max-[490px]:hidden" />
                {checking || !compactLabel ? (
                  visibleLabel
                ) : (
                  <>
                    <span
                      data-file-action-abbreviation
                      className="@min-[700px]:hidden"
                    >
                      {compactLabel}
                    </span>
                    <span
                      data-file-action-label
                      className="hidden @min-[700px]:inline"
                    >
                      {label}
                    </span>
                  </>
                )}
              </button>
            </FileAction>
          );
        })}
      {/\.(ts|js|mjs|cjs|mts|cts|html?|css|less|scss|json)$/i.test(path) && (
        <FileAction terms="ドキュメントの整形 Format document">
          <button
            className={editorAction}
            type="button"
            title={tr("ドキュメントの整形", "Format document")}
            onClick={() =>
              void pane.current
                ?.getAction("editor.action.formatDocument")
                ?.run()
            }
          >
            <Format aria-hidden="true" />
            <span data-file-action-label className="@max-[480px]:sr-only">
              {tr("整形", "Format")}
            </span>
          </button>
        </FileAction>
      )}
      <FileAction terms="問題 Problems">
        <button
          className={editorAction}
          type="button"
          data-testid="issues"
          title={tr("問題", "Problems")}
          onClick={() => setIssuesVisible(!visible)}
        >
          <Problem />
          <span data-file-action-label className="@max-[430px]:sr-only">
            {tr("問題", "Problems")}
          </span>{" "}
          {issues.length + eslint.count + stylelint.count + jshint.count}
        </button>
      </FileAction>
    </>
  );
  const problemLabels = {
    [MarkerSeverity.Error]: tr("エラー", "Error"),
    [MarkerSeverity.Warning]: tr("警告", "Warning"),
    [MarkerSeverity.Info]: tr("情報", "Information"),
    [MarkerSeverity.Hint]: tr("スタイル", "Style"),
  };
  const panel = (
    <>
      {eslint.confirmation}
      {stylelint.confirmation}
      {jshint.confirmation}
      {visible && (
        <section
          aria-label={tr("問題", "Problems")}
          className={`issues ${editorPanel}`}
        >
          {eslint.results}
          {stylelint.results}
          {jshint.results}
          {kotlin.result}
          {shell.result}
          {inspection === "changed" && (
            <output>
              {tr(
                "検査中に内容が変わりました。もう一度検査してください。",
                "The file changed during inspection. Run the check again.",
              )}
            </output>
          )}
          {inspection === "failed" && (
            <div role="alert" className="text-[#ffaaa2]">
              {tr(
                "検査できませんでした。JDK 17 以降とファイルサイズ（8 MiB まで）を確認して再試行してください。",
                "Check failed. Verify JDK 17 or later and file size (up to 8 MiB), then retry.",
              )}
            </div>
          )}
          {inspection === "types" && (
            <output className="block mb-1">
              {tr("型検査", "Type check")} · {scope}
            </output>
          )}
          {inspection === "syntax" && (
            <output className="block mb-1">
              {tr("構文検査のみ", "Syntax only")}
            </output>
          )}
          {inspection === "bean-validation" && (
            <output className="block mb-1">
              {tr(
                "Bean Validation · 親型を明示していない型で、明示インポートした組み込み制約のリテラル引数を検査します。",
                "Bean Validation · Checks literal arguments of explicitly imported constraints in types without explicit supertypes.",
              )}
            </output>
          )}
          {waiting && <output>{tr("検査中…", "Checking…")}</output>}
          {!waiting &&
            inspection !== "failed" &&
            inspection !== "changed" &&
            issues.length === 0 &&
            !eslint.results &&
            !stylelint.results &&
            !jshint.results &&
            !kotlin.result &&
            !shell.result &&
            tr("現在の診断結果はありません", "No diagnostics")}
          {issues.map((issue) => (
            <button
              className="whitespace-pre-wrap"
              type="button"
              key={JSON.stringify([
                issue.startLineNumber,
                issue.startColumn,
                issue.message,
                issue.owner,
                issue.code,
              ])}
              onClick={() => reveal(issue)}
            >
              <small
                className={`shrink-0 whitespace-nowrap ${problemColor[issue.severity]}`}
              >
                {issue.startLineNumber}:{issue.startColumn}
              </small>
              <span>
                {(issue.severity !== MarkerSeverity.Error ||
                  issue.source === "ShellCheck") && (
                  <span className="sr-only">
                    {problemLabels[issue.severity]}{" "}
                  </span>
                )}
                {issue.message}
                {excerpt?.issue === issue && (
                  <code className="block wrap-anywhere whitespace-pre-wrap">
                    {excerpt.before}
                    <mark aria-label={tr("診断位置", "Diagnostic location")}>
                      ▏
                    </mark>
                    {excerpt.after}
                  </code>
                )}
              </span>
            </button>
          ))}
        </section>
      )}
      {visiblePreview &&
        "text" in visiblePreview &&
        (visiblePreview.provider === "sql" ? (
          <Suspense>
            <DocumentPreview text={visiblePreview.text} sql />
          </Suspense>
        ) : visiblePreview.provider === "migration" ? (
          <Suspense>
            <SqliteMigration
              session={sessionId}
              opener={migrationOpener}
              source={visiblePreview.text}
              files={projectFiles ?? []}
            />
          </Suspense>
        ) : (
          <PluginPreview
            key={visiblePreview.provider.plugin.id}
            entry={visiblePreview.provider}
            text={visiblePreview.text}
          />
        ))}
    </>
  );
  return {
    toolbar,
    panel,
    report,
    liveMarkdown:
      visiblePreview && "live" in visiblePreview
        ? visiblePreview.live
        : undefined,
    clearEslint: eslint.clear,
    closeSnapshot: () =>
      setPreview((current) =>
        current && "live" in current ? current : undefined,
      ),
    setShellCheckModel: shell.setModel,
    clearInspection: (firstLineChanged: boolean) => {
      kotlin.clear();
      shell.clear(firstLineChanged);
      stylelint.clear();
      jshint.clear();
      setInspection(undefined);
      setExcerpt(undefined);
    },
  };
}
