import { useRef, useLayoutEffect, useState } from "react";
import { tr } from "../../shared/ja.ts";

const MAX_DISPLAY_UNITS = 8000;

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
  const [status, setStatus] = useState("");
  const [copyFailed, setCopyFailed] = useState(false);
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
  return (
    <div className="min-w-0 border-t border-grove-line px-4 py-2 text-xs">
      <h3 ref={heading} tabIndex={-1} className="text-sm font-medium">
        {tr("置換前の退避内容", "Backup before replacement")}
      </h3>
      <p className="my-1 break-all text-[#acbcb2]">{path}</p>
      <div className="grid min-w-0 gap-2 sm:grid-cols-2">
        <label className="grid min-w-0 gap-1">
          {tr("置換前", "Before replacement")}
          <textarea
            readOnly
            rows={8}
            wrap="off"
            className="w-full min-w-0 resize-none bg-[#101412] p-2 font-mono"
            value={excerpt(before)}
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
        <output className="mr-auto">{status}</output>
        <button type="button" onClick={back}>
          {tr("戻る", "Back")}
        </button>
        <button
          type="button"
          onClick={async () => {
            try {
              await navigator.clipboard.writeText(before);
              setStatus(
                tr("置換前の全文をコピーしました。", "Copied the full backup."),
              );
            } catch {
              setCopyFailed(true);
              setStatus(
                tr("コピーできませんでした。", "Couldn't copy the backup."),
              );
            }
          }}
        >
          {tr("置換前の全文をコピー", "Copy full backup")}
        </button>
        {copyFailed && (
          <button
            type="button"
            onClick={() => {
              const link = document.createElement("a");
              const url = URL.createObjectURL(
                new Blob([before], { type: "text/plain;charset=utf-8" }),
              );
              link.href = url;
              link.download = `before-${path.split("/").at(-1) ?? "replacement.txt"}`;
              link.click();
              setTimeout(() => URL.revokeObjectURL(url), 1_000);
            }}
          >
            {tr("退避ファイルを保存", "Save backup file")}
          </button>
        )}
      </div>
    </div>
  );
}
