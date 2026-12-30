import { tr } from "../../shared/ja.ts";
import { displayDiffPath } from "../review/diffPathLabel.ts";
import type { Listing, Selection } from "./types.ts";

const statusLabels: Record<Listing["staged"][number]["status"], string> = {
  added: tr("追加", "Added"),
  modified: tr("変更", "Modified"),
  deleted: tr("削除", "Deleted"),
  "type-changed": tr("種類変更", "Type changed"),
  unmerged: tr("競合", "Conflict"),
};

export function StageFiles({
  title,
  empty,
  files,
  action,
  selection,
  disabled,
  selectFile,
}: {
  title: string;
  empty: string;
  files: Listing["staged"];
  action: Selection["action"];
  selection: Selection | undefined;
  disabled: boolean;
  selectFile: (selection: Selection) => void;
}) {
  return (
    <section
      aria-label={title}
      className="min-w-0 rounded border border-[#39483f] bg-[#161d19]"
    >
      <h3 className="m-0! flex flex-wrap items-baseline justify-between gap-1 border-b border-[#39483f] px-3 py-2">
        {title}{" "}
        <span className="font-mono text-xs text-[#b8c6be]" aria-hidden="true">
          {files.length}
        </span>
      </h3>
      {files.length ? (
        <ul className="m-0 grid max-h-[24vh] gap-1 overflow-auto p-1">
          {files.map(({ path, status, unsupportedLabel }) => (
            <li
              key={unsupportedLabel ? "\0" + unsupportedLabel : path}
              className="min-w-0"
            >
              <button
                type="button"
                className="w-full flex-wrap justify-start! gap-x-2 text-left aria-pressed:bg-[#234131]!"
                aria-pressed={
                  selection?.action === action && selection.path === path
                }
                disabled={
                  disabled || status === "unmerged" || !!unsupportedLabel
                }
                onClick={() => selectFile({ path, action })}
              >
                <span className="whitespace-normal wrap-anywhere font-mono">
                  {unsupportedLabel ?? displayDiffPath(path)}
                </span>
                <span className="whitespace-normal text-xs text-[#b8c6be]">
                  {unsupportedLabel
                    ? tr("端末で確認", "Check in terminal")
                    : statusLabels[status]}
                </span>
              </button>
            </li>
          ))}
        </ul>
      ) : (
        <p className="m-0 px-3 py-2 text-xs text-[#b8c6be]">{empty}</p>
      )}
    </section>
  );
}
