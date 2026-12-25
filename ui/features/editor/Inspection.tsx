import type { editor } from "monaco-editor/editor/editor.api.js";
import { lazy, Suspense, useState } from "react";
import { call } from "../../shared/bridge.ts";
import { showIssues } from "./editorTools.ts";
import { editorAction, editorPanel } from "./editorStyles.ts";
import { Format, Preview, Problem, Run } from "../../shared/icons.ts";
import { tr } from "../../shared/ja.ts";

const DocumentPreview = lazy(() => import("../preview/Preview.tsx"));
export function useInspection(
  path: string,
  pane: React.RefObject<editor.IStandaloneCodeEditor | null>,
) {
  const [issues, report] = useState<editor.IMarker[]>([]);
  const [visible, setIssuesVisible] = useState(false);
  const [preview, setPreview] = useState<string>();
  const [waiting, setWaiting] = useState(false);
  const sql = /\.sql$/i.test(path);
  const toolbar = (
    <>
      {(/\.(md|markdown)$/i.test(path) || sql) && (
        <button
          className={editorAction}
          type="button"
          onClick={() =>
            setPreview(
              preview === undefined ? pane.current?.getValue() : undefined,
            )
          }
        >
          <Preview />
          {preview !== undefined
            ? tr("閉じる", "Close")
            : sql
              ? tr("一時DBで実行", "Run in memory")
              : tr("プレビュー", "Preview")}
        </button>
      )}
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
          <Format />
          {tr("整形", "Format")}
        </button>
      )}
      <button
        className={editorAction}
        type="button"
        data-testid="issues"
        onClick={() => setIssuesVisible(!visible)}
      >
        <Problem />
        {tr("問題", "Problems")} {issues.length}
      </button>
    </>
  );
  const panel = (
    <>
      {visible && (
        <div className={`issues ${editorPanel}`}>
          {issues.length === 0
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
        </div>
      )}
      {preview !== undefined && (
        <Suspense>
          <DocumentPreview text={preview} sql={sql} />
        </Suspense>
      )}
    </>
  );
  return { toolbar, panel, report, closePreview: () => setPreview(undefined) };
}
