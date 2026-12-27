import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { call } from "../../shared/bridge.ts";
import { tr } from "../../shared/ja.ts";
import { SourceExcerpt, sourceExcerpt } from "./SourceExcerpt.tsx";

export function JavaTraceSource({
  session,
  commit,
  executionCommitKnown,
  moduleUnverified,
  path,
  line,
}: {
  session: string;
  commit: string;
  executionCommitKnown: boolean;
  moduleUnverified: boolean;
  path: string;
  line: number;
}) {
  const [source, setSource] = useState<
    ReturnType<typeof sourceExcerpt> | "missing" | "failed" | "canceled"
  >();
  const sourceRegion = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    sourceRegion.current?.focus();
  }, []);
  useEffect(() => {
    let active = true;
    let pending = true;
    const request = crypto.randomUUID();
    void call("javaTraceSource", session, request, commit, path)
      .then((content) => {
        if (active)
          setSource(
            typeof content === "string"
              ? (sourceExcerpt(content, line) ?? "missing")
              : "canceled",
          );
      })
      .catch(() => {
        if (active) setSource("failed");
      })
      .finally(() => {
        pending = false;
      });
    return () => {
      active = false;
      if (pending)
        void call("cancelJavaTraceRead", session, request).catch(() => {});
    };
  }, [session, commit, path, line]);

  return (
    <section
      ref={sourceRegion}
      tabIndex={-1}
      className="mt-2 border-t border-grove-line pt-2"
      aria-label={tr("ソース行", "Source line")}
    >
      {!executionCommitKnown && (
        <p>
          {tr(
            "候補のコード（実行時の版は不明）",
            "Candidate source (execution version unknown)",
          )}
        </p>
      )}
      {moduleUnverified && (
        <p>
          {tr(
            "この候補のモジュールは未確認です。",
            "The module of this candidate is unverified.",
          )}
        </p>
      )}
      <code className="block wrap-anywhere">
        {path}:{line}
      </code>
      <code className="block wrap-anywhere">{commit}</code>
      {!source && <output>{tr("読み込み中…", "Loading…")}</output>}
      {source === "canceled" && (
        <output className="block text-grove-dim">
          {tr(
            "別の読み込みが始まったため中断しました。フレームを選び直すと再試行できます。",
            "Another read started. Select the frame again to retry.",
          )}
        </output>
      )}
      {source === "failed" && (
        <p role="alert">
          {tr(
            "このコミットのソースを開けませんでした。部分クローンの場合は対象ファイルを Git で取得し、フレームを選び直してください。",
            "Couldn't open the source at this commit. If this is a partial clone, fetch the file with Git and select the frame again.",
          )}
        </p>
      )}
      {source === "missing" && (
        <p role="alert">
          {tr(
            "このコミットに該当行がありません。",
            "The reported line does not exist at this commit.",
          )}
        </p>
      )}
      {Array.isArray(source) && (
        <SourceExcerpt
          rows={source}
          line={line}
          className="m-0 mt-1 rounded border border-grove-line p-2 whitespace-pre-wrap wrap-anywhere"
        />
      )}
    </section>
  );
}
