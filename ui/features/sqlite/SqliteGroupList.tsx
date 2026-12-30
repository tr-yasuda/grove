import { useId, type Ref } from "react";
import { tr } from "../../shared/ja.ts";
import type { SnapshotGroup } from "./snapshotGroups.ts";

const GROUP_HEADER_CLASS =
  "border-b border-grove-line bg-[#1d2b23] px-2 py-1.5";
const GROUP_CELL_CLASS = "border-b border-grove-line px-2 py-1.5";

export function groupValue(group: SnapshotGroup) {
  const { value, type } = group;
  if (value === null) return "NULL";
  if (typeof value === "string")
    return type === "text" &&
      (value.trim() !== value || !value || /["\\\p{Cc}]/u.test(value))
      ? JSON.stringify(value)
      : value;
  if ("bytes" in value) return `BLOB (${value.bytes} B)`;
  return tr("不正な符号化の文字列", "Invalid text encoding");
}

export type GroupAction = "rows" | "valueBytes";

export function SqliteGroupList({
  groups,
  pending,
  scrollContainer,
  open,
}: {
  groups: SnapshotGroup[];
  pending: boolean;
  scrollContainer: Ref<HTMLDivElement>;
  open: (action: GroupAction, index: number) => void;
}) {
  const valueId = useId();
  return (
    <div
      ref={scrollContainer}
      className="min-h-24 overflow-auto rounded border border-grove-line"
    >
      <table
        aria-label={tr("値別の件数", "Counts by value")}
        className="w-full border-collapse text-left text-xs"
      >
        <thead className="sticky top-0">
          <tr>
            <th scope="col" className={GROUP_HEADER_CLASS}>
              {tr("値", "Value")}
            </th>
            <th scope="col" className={GROUP_HEADER_CLASS}>
              {tr("格納型", "Storage type")}
            </th>
            <th scope="col" className={GROUP_HEADER_CLASS}>
              {tr("件数", "Count")}
            </th>
            <th scope="col" className={GROUP_HEADER_CLASS}>
              {tr("操作", "Actions")}
            </th>
          </tr>
        </thead>
        <tbody>
          {groups.map((group) => (
            <tr key={group.index} className="even:bg-[#1b231e]">
              <td
                id={`${valueId}-${group.index}`}
                className={`${GROUP_CELL_CLASS} max-w-80 whitespace-pre-wrap wrap-anywhere select-text`}
              >
                {groupValue(group)}
                {group.byteLength !== null && group.byteLength > 0 && (
                  <span className="ml-2 whitespace-nowrap text-[#a4b4aa]">
                    #{group.index + 1}
                    {group.type === "blob" ? "" : ` · ${group.byteLength} B`}
                  </span>
                )}
              </td>
              <td className={GROUP_CELL_CLASS}>{group.type.toUpperCase()}</td>
              <td className={`${GROUP_CELL_CLASS} tabular-nums`}>
                {group.matchedRows}
              </td>
              <td className={GROUP_CELL_CLASS}>
                <div className="flex flex-wrap items-center gap-1">
                  <button
                    type="button"
                    data-group-index={group.index}
                    data-group-action="rows"
                    className="aria-disabled:opacity-60"
                    aria-disabled={pending}
                    aria-describedby={`${valueId}-${group.index}`}
                    onClick={() => {
                      if (!pending) open("rows", group.index);
                    }}
                  >
                    {tr("行を開く", "Show rows")}
                  </button>
                  {group.byteLength !== null && group.byteLength > 0 && (
                    <button
                      type="button"
                      data-group-index={group.index}
                      data-group-action="valueBytes"
                      className="aria-disabled:opacity-60"
                      aria-disabled={pending}
                      aria-describedby={`${valueId}-${group.index}`}
                      onClick={() => {
                        if (!pending) open("valueBytes", group.index);
                      }}
                    >
                      {tr("バイト列を表示", "Show bytes")}
                    </button>
                  )}
                </div>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
