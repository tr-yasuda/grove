import { useEffect, useState } from "react";
import { call, type Change } from "../../shared/bridge.ts";
import { tr } from "../../shared/ja.ts";
import { editorError } from "../editor/editorStyles.ts";
import { language } from "../editor/monaco.ts";
import { ReadOnlyDiff } from "../editor/ReadOnlyDiff.tsx";

type FileText = Awaited<ReturnType<typeof call<"gitRevisionFile">>>;

export function GitRevisionDiff({
  session,
  before,
  after,
  file,
  history,
}: {
  session: string;
  before: string;
  after: string;
  file: Change;
  history?: boolean;
}) {
  const [text, setText] = useState<FileText | "error">();
  const { path, oldPath, status } = file;
  useEffect(() => {
    let current = true;
    const oldFile = status === "A" ? null : oldPath;
    const newFile = status === "D" ? null : path;
    const request = history ? crypto.randomUUID() : undefined;
    const read = request
      ? call(
          "gitCommitHistoryFile",
          session,
          before,
          after,
          oldFile,
          newFile,
          request,
        )
      : call("gitRevisionFile", session, before, after, oldFile, newFile);
    void read.then(
      (content) => {
        if (current) setText(content);
      },
      () => {
        if (current) setText("error");
      },
    );
    return () => {
      current = false;
      if (request)
        void call("gitCommitHistoryCancel", session, request).catch(() => {});
    };
  }, [session, before, after, path, oldPath, status, history]);

  if (!text) return <output>{tr("読み込み中…", "Loading…")}</output>;
  if (text === "error")
    return (
      <div role="alert" className={editorError}>
        {tr(
          "本文を表示できませんでした。テキスト形式と容量、および Git オブジェクトがローカルにあるかを確認してください。",
          "Couldn’t display the file. Check its text format and size and whether the Git objects are available locally.",
        )}
      </div>
    );
  const onlyLineEndings =
    text.before !== text.after &&
    text.before.replace(/\r\n?/g, "\n") === text.after.replace(/\r\n?/g, "\n");
  return (
    <>
      {onlyLineEndings && (
        <output className="text-grove-dim">
          {tr(
            "本文の違いは改行コードだけです。差分欄では改行コードをそろえて表示します。",
            "Only line endings differ. The diff view normalizes line endings.",
          )}
        </output>
      )}
      <ReadOnlyDiff
        before={text.before}
        after={text.after}
        language={language(path)}
        originalLanguage={language(oldPath)}
        path={path}
        oldPath={oldPath}
        originalLabel={
          status === "A"
            ? tr("比較元にファイルなし", "No base file")
            : tr("変更前の本文", "Base text")
        }
        modifiedLabel={
          status === "D"
            ? tr("比較先にファイルなし", "No target file")
            : tr("変更後の本文", "Target text")
        }
      />
    </>
  );
}
