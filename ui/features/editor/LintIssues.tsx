import type { editor } from "monaco-editor/editor/editor.api.js";
import type { LintIssue } from "../../../src/modules/editor/lintProcess.ts";
import { tr } from "../../shared/ja.ts";

export function LintIssues({
  total,
  issues,
  pane,
  empty,
  allowLineOnly = false,
}: {
  empty: string;
  total: number;
  issues: readonly LintIssue[];
  pane?: React.RefObject<editor.IStandaloneCodeEditor | null>;
  allowLineOnly?: boolean;
}) {
  const model = pane?.current?.getModel();
  const version = model?.getVersionId();
  return (
    <>
      <output className={total && issues.length === total ? "sr-only" : ""}>
        {total === 0
          ? empty
          : tr(
              `${total} 件中 ${issues.length} 件を表示しています。`,
              `Showing ${issues.length} of ${total} issues.`,
            )}
      </output>
      {issues.length > 0 && (
        <ul className="m-0 grid list-none gap-1 p-0">
          {issues.map((issue, index) => {
            const position =
              issue.line && (issue.column || allowLineOnly)
                ? { lineNumber: issue.line, column: issue.column ?? 1 }
                : undefined;
            const valid =
              position && model?.validatePosition(position).equals(position);
            const content = (
              <>
                <small
                  className={
                    issue.severity === 2 ? "text-[#ffaaa2]" : "text-[#e5c583]"
                  }
                >
                  {issue.severity === 2
                    ? tr("エラー", "Error")
                    : tr("警告", "Warning")}
                </small>
                {position && (
                  <small>
                    {position.lineNumber}
                    {issue.column && `:${issue.column}`}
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
                      const editing = pane?.current;
                      if (
                        !editing ||
                        editing.getModel() !== model ||
                        model?.getVersionId() !== version
                      )
                        return;
                      editing.setPosition(position);
                      editing.revealPositionInCenterIfOutsideViewport(position);
                      editing.focus();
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
      )}
    </>
  );
}
