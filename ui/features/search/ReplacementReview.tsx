import type { RefObject } from "react";
import type { LineReplacement } from "../../../src/modules/workspace/replacementPlan.ts";
import { tr } from "../../shared/ja.ts";

export function ReplacementReview({
  heading,
  renameConfig,
  externalization,
  worktree,
  files,
  restorePath,
  waiting,
  applyDisabled,
  back,
  apply,
}: {
  renameConfig?: string;
  externalization?: boolean;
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
            : externalization
              ? tr("Java と翻訳の差分", "Review Java and translation")
              : renameConfig
                ? tr("名前を変更する差分", "Review rename")
                : tr("置換する差分", "Review replacement")}
        </h3>
        <p className="break-all text-[#acbcb2]">{worktree}</p>
        {renameConfig && (
          <p className="break-all text-[#acbcb2]">
            {tr(
              `TypeScript プロジェクト · ${renameConfig}`,
              `TypeScript project · ${renameConfig}`,
            )}
          </p>
        )}
        {externalization && (
          <p className="text-[#acbcb2]">
            {tr(
              "既定ロケールにキーを追加してから、Java の文字列を置き換えます。",
              "The key is added to the default locale before Java is updated.",
            )}
          </p>
        )}
        {files && !externalization && (
          <p className="text-[#acbcb2]">
            {tr(
              renameConfig
                ? `${files.length} ファイルの ${count} 箇所で名前を変更`
                : `${files.length} ファイルの ${count} 箇所を置換`,
              renameConfig
                ? `${count} rename locations in ${files.length} files`
                : `${count} replacements in ${files.length} files`,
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
        <div
          className={`${renameConfig || externalization ? "max-h-[48vh]" : "max-h-[38vh]"} overflow-auto border-y border-grove-line bg-[#111613] px-3 py-1`}
          role={renameConfig || externalization ? "region" : undefined}
          aria-label={
            renameConfig || externalization
              ? tr("変更前後の内容", "Changes before and after")
              : undefined
          }
          tabIndex={renameConfig || externalization ? 0 : undefined}
        >
          {files.map(({ path, changes }) => (
            <section key={path} className="mb-2">
              <h4 className="py-1 font-medium break-all">{path}</h4>
              {changes.map(({ line, column, before, after, excerpt }) => (
                <div key={`${line}:${column ?? 0}`} className="mb-2">
                  <span className="text-[#acbcb2]">
                    {column
                      ? tr(
                          `${line} 行・${column} 列`,
                          `Line ${line}, column ${column}`,
                        )
                      : tr(`${line} 行`, `Line ${line}`)}
                    {excerpt &&
                      tr(" · 長い行の抜粋", " · Excerpt of a long line")}
                  </span>
                  {(!externalization || before) && (
                    <pre
                      aria-label={tr("変更前", "Before")}
                      className="m-0 flex gap-2 bg-[#30201e] px-2 py-1 wrap-anywhere whitespace-pre-wrap text-[#ffd4c9]"
                    >
                      <span aria-hidden="true">−</span>
                      <code>{before}</code>
                    </pre>
                  )}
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
            : externalization
              ? tr("翻訳へ移す", "Externalize")
              : renameConfig
                ? tr("名前を変更", "Apply rename")
                : tr("置換を適用", "Apply replacement")}
        </button>
      </div>
    </div>
  );
}
