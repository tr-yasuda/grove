import type { RefObject } from "react";
import type { LineReplacement } from "../../../src/modules/workspace/replacementPlan.ts";
import { tr } from "../../shared/ja.ts";

export function ReplacementReview({
  heading,
  worktree,
  files,
  restorePath,
  waiting,
  applyDisabled,
  back,
  apply,
}: {
  heading: RefObject<HTMLHeadingElement | null>;
  worktree: string;
  files?: { path: string; changes: LineReplacement[] }[];
  restorePath?: string;
  waiting: boolean;
  applyDisabled: boolean;
  back: () => void;
  apply: () => void;
}) {
  const count = files?.reduce(
    (sum, file) =>
      sum + file.changes.reduce((matches, line) => matches + line.count, 0),
    0,
  );
  return (
    <div className="text-xs">
      <div className="px-4 py-2">
        <h3 ref={heading} tabIndex={-1} className="text-sm font-medium">
          {restorePath
            ? tr("復元内容を確認", "Review restore")
            : tr("置換する差分", "Review replacement")}
        </h3>
        <p className="break-all text-[#acbcb2]">{worktree}</p>
        {files && (
          <p className="text-[#acbcb2]">
            {tr(
              `${files.length} ファイルの ${count} 箇所を置換`,
              `${count} replacements in ${files.length} files`,
            )}
          </p>
        )}
        {restorePath && (
          <p className="break-all text-[#acbcb2]">
            {tr(
              `置換前の保存内容に戻します。 ${restorePath}`,
              `Restore the saved contents before replacement. ${restorePath}`,
            )}
          </p>
        )}
      </div>
      {files && (
        <div className="max-h-[38vh] overflow-auto border-y border-grove-line bg-[#111613] px-3 py-1">
          {files.map(({ path, changes }) => (
            <section key={path} className="mb-2">
              <h4 className="py-1 font-medium break-all">{path}</h4>
              {changes.map(({ line, before, after, excerpt }) => (
                <div key={line} className="mb-2">
                  <span className="text-[#acbcb2]">
                    {tr(`${line} 行`, `Line ${line}`)}
                    {excerpt &&
                      tr(" · 長い行の抜粋", " · Excerpt of a long line")}
                  </span>
                  <pre
                    aria-label={tr("変更前", "Before")}
                    className="m-0 flex gap-2 bg-[#30201e] px-2 py-1 wrap-anywhere whitespace-pre-wrap text-[#ffd4c9]"
                  >
                    <span aria-hidden="true">−</span>
                    <code>{before}</code>
                  </pre>
                  <pre
                    aria-label={tr("変更後", "After")}
                    className="m-0 flex gap-2 bg-[#183024] px-2 py-1 wrap-anywhere whitespace-pre-wrap text-[#b7e2c5]"
                  >
                    <span aria-hidden="true">+</span>
                    <code>{after}</code>
                  </pre>
                </div>
              ))}
            </section>
          ))}
        </div>
      )}
      <div className="flex flex-wrap justify-end gap-2 px-3 py-2">
        <button type="button" disabled={waiting} onClick={back}>
          {tr("戻る", "Back")}
        </button>
        <button
          type="button"
          className="border border-[#3b7259] bg-[#234936]"
          disabled={applyDisabled}
          onClick={apply}
        >
          {restorePath
            ? tr("復元を適用", "Apply restore")
            : tr("置換を適用", "Apply replacement")}
        </button>
      </div>
    </div>
  );
}
