import { useRef, useLayoutEffect, useState } from "react";
import { flushSync } from "react-dom";
import { CopyTextAction } from "../../shared/CopyTextAction.tsx";
import { tr } from "../../shared/ja.ts";

const MAX_DISPLAY_UNITS = 8000;
const DOWNLOAD_URL_LIFETIME_MS = 1_000;

export function ReplacementBackup({
  path,
  before,
  current,
  back,
}: {
  path: string;
  before: string;
  current?: string;
  back: () => void;
}) {
  const heading = useRef<HTMLHeadingElement>(null);
  const beforeField = useRef<HTMLTextAreaElement>(null);
  const [showFullBackup, setShowFullBackup] = useState(false);
  useLayoutEffect(() => heading.current?.focus(), []);
  let start = 0;
  if (current !== undefined && current !== before) {
    const length = Math.min(before.length, current.length);
    while (
      start < length &&
      before.charCodeAt(start) === current.charCodeAt(start)
    )
      start++;
  }
  start = Math.max(0, start - 160);
  if (start > 0 && (before.codePointAt(start - 1) ?? 0) > 0xffff) start--;
  function excerpt(text: string) {
    const end = start + MAX_DISPLAY_UNITS;
    return (
      (start ? "…\n" : "") +
      text.slice(start, end) +
      (end < text.length ? "\n…" : "")
    );
  }

  function saveBackup() {
    const link = document.createElement("a");
    // The textarea normalizes line endings. Download the original UTF-8 text.
    const url = URL.createObjectURL(
      new Blob([before], { type: "text/plain;charset=utf-8" }),
    );
    link.href = url;
    link.download = `before-${path.split("/").at(-1) ?? "replacement.txt"}`;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), DOWNLOAD_URL_LIFETIME_MS);
  }

  return (
    <div className="min-w-0 border-t border-grove-line px-4 py-2 text-xs">
      <h3 ref={heading} tabIndex={-1} className="text-sm font-medium">
        {tr("置換前の退避内容", "Backup before replacement")}
      </h3>
      <p className="my-1 break-all text-[#acbcb2]">{path}</p>
      <div className="grid min-w-0 gap-2 sm:grid-cols-2">
        <label className="grid min-w-0 gap-1">
          {showFullBackup
            ? tr("置換前の全文", "Full backup")
            : tr("置換前", "Before replacement")}
          <textarea
            ref={beforeField}
            readOnly
            rows={8}
            wrap="off"
            className="w-full min-w-0 resize-none bg-[#101412] p-2 font-mono"
            value={showFullBackup ? before : excerpt(before)}
          />
        </label>
        {current !== undefined ? (
          <label className="grid min-w-0 gap-1">
            {tr("現在のファイル", "Current file")}
            <textarea
              readOnly
              rows={8}
              wrap="off"
              className="w-full min-w-0 resize-none bg-[#101412] p-2 font-mono"
              value={excerpt(current)}
            />
          </label>
        ) : (
          <p className="text-[#acbcb2]">
            {tr(
              "現在のファイルを読み込めません。",
              "Couldn't read the current file.",
            )}
          </p>
        )}
      </div>
      <div className="mt-2 flex flex-wrap items-center gap-2">
        <button type="button" onClick={back}>
          {tr("戻る", "Back")}
        </button>
        <CopyTextAction
          text={before}
          field={beforeField}
          copyLabel={tr("置換前の全文をコピー", "Copy full backup")}
          selectLabel={tr("置換前の全文を選択", "Select full backup")}
          copiedMessage={tr(
            "置換前の全文をコピーしました。",
            "Copied the full backup.",
          )}
          selectedMessage={tr(
            "置換前の全文を選択しました。",
            "Full backup selected.",
          )}
          reveal={() => flushSync(() => setShowFullBackup(true))}
        />
        {showFullBackup && (
          <button
            type="button"
            onClick={() => {
              setShowFullBackup(false);
              heading.current?.focus();
            }}
          >
            {tr("比較の抜粋に戻る", "Back to comparison excerpt")}
          </button>
        )}
        <button type="button" onClick={saveBackup}>
          {tr("退避ファイルを保存", "Save backup file")}
        </button>
      </div>
    </div>
  );
}
