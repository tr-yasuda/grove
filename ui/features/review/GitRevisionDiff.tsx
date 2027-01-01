import { useEffect, useState } from "react";
import { call, type Change } from "../../shared/bridge.ts";
import { tr } from "../../shared/ja.ts";
import { editorAction, editorError } from "../editor/editorStyles.ts";
import { language } from "../editor/monaco.ts";
import { ReadOnlyDiff } from "../editor/ReadOnlyDiff.tsx";
import { BinaryComparisonResult } from "../editor/BinaryComparisonResult.tsx";
import { GitRevisionSide } from "./GitRevisionSide.tsx";

type RevisionContents = Awaited<ReturnType<typeof call<"gitRevisionContents">>>;

const noBytes = new Uint8Array();
const utf8 = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

function revisionText(side: RevisionContents["before"]) {
  switch (side.kind) {
    case "absent":
      return "";
    case "submodule":
      return `Subproject commit ${side.id}\n`;
    case "file":
    case "symlink":
      if (side.bytes.includes(0)) return undefined;
      try {
        return utf8.decode(side.bytes);
      } catch {
        return undefined;
      }
  }
}

function revisionBytes(side: RevisionContents["before"]) {
  if (side.kind === "absent" || side.kind === "submodule") return noBytes;
  if (side.kind === "file" || side.kind === "symlink") return side.bytes;
  return undefined;
}

export function GitRevisionDiff({
  session,
  before,
  after,
  file,
}: {
  session: string;
  before: string;
  after: string;
  file: Change;
}) {
  const [contents, setContents] = useState<RevisionContents | "error">();
  const [showBytes, setShowBytes] = useState(false);
  const { path, oldPath, status } = file;
  useEffect(() => {
    let current = true;
    const oldFile = status === "A" ? null : oldPath;
    const newFile = status === "D" ? null : path;
    const request = crypto.randomUUID();
    void call(
      "gitRevisionContents",
      session,
      before,
      after,
      oldFile,
      newFile,
      request,
    ).then(
      (result) => {
        if (current) setContents(result);
      },
      () => {
        if (current) setContents("error");
      },
    );
    return () => {
      current = false;
      void call("gitCommitHistoryCancel", session, request).catch(() => {});
    };
  }, [session, before, after, path, oldPath, status]);

  if (!contents) return <output>{tr("読み込み中…", "Loading…")}</output>;
  if (contents === "error")
    return (
      <div role="alert" className={editorError}>
        {tr(
          "本文を表示できませんでした。Git オブジェクトがローカルにあるかを確認してください。",
          "Couldn’t display the file. Check whether its Git objects are available locally.",
        )}
      </div>
    );
  const originalText = revisionText(contents.before);
  const modifiedText = revisionText(contents.after);
  const originalBytes = revisionBytes(contents.before);
  const modifiedBytes = revisionBytes(contents.after);
  const hasText = originalText !== undefined && modifiedText !== undefined;
  const hasBytes =
    originalBytes !== undefined &&
    modifiedBytes !== undefined &&
    ("bytes" in contents.before || "bytes" in contents.after);
  const hasSubmodule =
    contents.before.kind === "submodule" || contents.after.kind === "submodule";
  const bytesVisible = hasBytes && (!hasText || showBytes);
  const missingObject =
    contents.before.kind === "missing" || contents.after.kind === "missing";
  const onlyLineEndings =
    !bytesVisible &&
    hasText &&
    originalText !== modifiedText &&
    originalText.replace(/\r\n?/g, "\n") ===
      modifiedText.replace(/\r\n?/g, "\n");
  return (
    <>
      <div className="grid grid-cols-2 gap-2">
        <GitRevisionSide
          side={contents.before}
          label={tr("比較元（左）", "Base (left)")}
          path={oldPath}
        />
        <GitRevisionSide
          side={contents.after}
          label={tr("比較先（右）", "Target (right)")}
          path={path}
        />
      </div>
      <p className="m-0 text-xs text-grove-dim">
        {missingObject
          ? tr(
              "不足している Git オブジェクトを取得してから、ファイルを開き直してください。",
              "Fetch the missing Git objects, then reopen the file.",
            )
          : bytesVisible && hasSubmodule
            ? tr(
                "サブモジュールにはファイルのバイト列がありません。ファイル側のバイトだけを表示します。",
                "Submodules have no file bytes. Only the file side contains bytes.",
              )
            : hasText || hasBytes
              ? tr(
                  "Git に保存された内容を比較します。",
                  "Compares the contents stored in Git.",
                )
              : tr(
                  "このファイルの本文は比較できません。",
                  "The contents cannot be compared.",
                )}
      </p>
      {hasText && hasBytes && (
        <button
          type="button"
          className={`${editorAction} self-start focus-visible:outline-2 focus-visible:outline-grove-green`}
          onClick={() => setShowBytes(!showBytes)}
        >
          {showBytes
            ? tr("テキストで比較", "Compare as text")
            : tr("バイトで比較", "Compare bytes")}
        </button>
      )}
      {bytesVisible &&
        (originalBytes.length === 0 &&
        modifiedBytes.length === 0 &&
        (hasSubmodule ||
          contents.before.kind === "absent" ||
          contents.after.kind === "absent") ? (
          <output>
            {tr(
              "比較するバイトはありません。",
              "There are no bytes to compare.",
            )}
          </output>
        ) : (
          <BinaryComparisonResult
            errorMessage={tr(
              "バイトの比較に失敗しました。ファイルを開き直してください。",
              "Couldn’t compare the bytes. Reopen the file to try again.",
            )}
            left={originalBytes}
            right={modifiedBytes}
          />
        ))}
      {onlyLineEndings && (
        <output className="text-grove-dim">
          {tr(
            "本文の違いは改行コードだけです。差分欄では改行コードをそろえて表示します。",
            "Only line endings differ. The diff view normalizes line endings.",
          )}
        </output>
      )}
      {!bytesVisible && hasText && (
        <div className="flex min-h-48 min-w-0 flex-1 flex-col">
          <ReadOnlyDiff
            before={originalText}
            after={modifiedText}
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
        </div>
      )}
    </>
  );
}
