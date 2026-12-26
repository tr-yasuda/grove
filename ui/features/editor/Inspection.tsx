import { useEslintCheck } from "./EslintCheck.tsx";
import { ActivePlugins, markdown } from "../plugins/bundled.ts";
import { PluginPreview } from "../plugins/PluginPreview.tsx";
import type { Installed } from "../plugins/installation.ts";
import type { editor } from "monaco-editor/editor/editor.api.js";
import { lazy, Suspense, useState, useContext } from "react";
import { call } from "../../shared/bridge.ts";
import { showIssues } from "./editorTools.ts";
import { editorAction, editorPanel } from "./editorStyles.ts";
import { Format, Preview, Problem, Run } from "../../shared/icons.ts";
import { tr } from "../../shared/ja.ts";

const DocumentPreview = lazy(() => import("../preview/Preview.tsx"));
type PreviewProvider = "sql" | Installed;
type PreviewState = { provider: PreviewProvider; text: string };

export function useInspection(
  sessionId: string,
  path: string,
  pane: React.RefObject<editor.IStandaloneCodeEditor | null>,
) {
  const [issues, report] = useState<editor.IMarker[]>([]);
  const [visible, setIssuesVisible] = useState(false);
  const eslint = useEslintCheck(sessionId, path, pane, () =>
    setIssuesVisible(true),
  );
  const plugins = useContext(ActivePlugins);
  const lowerPath = path.toLowerCase();
  const providers: PreviewProvider[] = plugins.filter(({ plugin }) =>
    plugin.preview.some((extension) => lowerPath.endsWith("." + extension)),
  );
  if (lowerPath.endsWith(".sql")) providers.unshift("sql");
  const [preview, setPreview] = useState<PreviewState>();
  const [waiting, setWaiting] = useState(false);
  const visiblePreview =
    preview && providers.includes(preview.provider) ? preview : undefined;
  if (preview && !visiblePreview) setPreview(undefined);

  function togglePreview(provider: PreviewProvider) {
    const text = pane.current?.getValue();
    setPreview(
      visiblePreview?.provider === provider || text === undefined
        ? undefined
        : { provider, text },
    );
  }

  const toolbar = (
    <>
      {eslint.toolbar}
      {providers.map((provider) => {
        const plugin = provider === "sql" ? undefined : provider.plugin;
        let label = tr("プレビュー", "Preview");
        if (visiblePreview?.provider === provider)
          label = tr("閉じる", "Close");
        else if (!plugin) label = tr("一時DBで実行", "Run in memory");
        else if (plugin.id !== markdown.id) label = plugin.name;
        return (
          <button
            key={plugin?.id ?? "sql"}
            type="button"
            className={editorAction}
            title={plugin?.name}
            onClick={() => togglePreview(provider)}
          >
            <Preview />
            {label}
          </button>
        );
      })}
      {/\.java$/i.test(path) && (
        <button
          className={editorAction}
          type="button"
          disabled={waiting}
          onClick={async () => {
            const model = pane.current?.getModel();
            if (!model) return;
            const inspectedVersion = model.getVersionId();
            setWaiting(true);
            try {
              const result = await call("diagnose", model.getValue());
              if (
                !model.isDisposed() &&
                model.getVersionId() === inspectedVersion
              ) {
                showIssues(model, result);
                setIssuesVisible(true);
              }
            } finally {
              setWaiting(false);
            }
          }}
        >
          <Run />
          {waiting
            ? tr("検査中…", "Checking…")
            : tr("構文検査", "Check syntax")}
        </button>
      )}
      {/\.(ts|js|mjs|cjs|mts|cts|html?|css|less|scss|json)$/i.test(path) && (
        <button
          className={editorAction}
          type="button"
          title={tr("ドキュメントの整形", "Format document")}
          onClick={() =>
            void pane.current?.getAction("editor.action.formatDocument")?.run()
          }
        >
          <Format aria-hidden="true" />
          <span className="@max-[480px]:sr-only">{tr("整形", "Format")}</span>
        </button>
      )}
      <button
        className={editorAction}
        type="button"
        data-testid="issues"
        title={tr("問題", "Problems")}
        onClick={() => setIssuesVisible(!visible)}
      >
        <Problem />
        <span className="@max-[430px]:sr-only">
          {tr("問題", "Problems")}
        </span>{" "}
        {issues.length + eslint.count}
      </button>
    </>
  );
  const panel = (
    <>
      {eslint.confirmation}
      {visible && (
        <section
          aria-label={tr("問題", "Problems")}
          className={`issues ${editorPanel}`}
        >
          {eslint.results}
          {issues.length === 0 && !eslint.results
            ? tr("現在の診断結果はありません", "No diagnostics")
            : issues.map((issue) => (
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
                  onClick={() => {
                    pane.current?.revealLineInCenter(issue.startLineNumber);
                    pane.current?.setPosition({
                      lineNumber: issue.startLineNumber,
                      column: issue.startColumn,
                    });
                    pane.current?.focus();
                  }}
                >
                  <small className="text-[#ef928b]">
                    {issue.startLineNumber}:{issue.startColumn}
                  </small>
                  {issue.message}
                </button>
              ))}
        </section>
      )}
      {visiblePreview &&
        (visiblePreview.provider === "sql" ? (
          <Suspense>
            <DocumentPreview text={visiblePreview.text} sql />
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
    clearEslint: eslint.clear,
    closePreview: () => setPreview(undefined),
  };
}
