import { useState } from "react";
import { tr } from "../../shared/ja.ts";
import {
  compareSnapshotRows,
  type RowComparison,
} from "./compareSnapshotPair.ts";
import { SqliteComparisonDialog } from "./SqliteComparisonDialog.tsx";
import {
  changeColor,
  changeLabel,
  describeComparisonSide,
  snapshotFileIssue,
} from "./snapshotComparisonText.ts";
import { displayNames } from "./snapshotData.ts";
import type { ComparedCell, RowDifferences } from "./snapshotRowComparison.ts";

function failureMessage(result: Exclude<RowComparison, RowDifferences>) {
  switch (result.kind) {
    case "failed":
      return tr("行を比較できませんでした。", "Could not compare rows.");
    case "timedOut":
      return tr(
        "比較が時間内に終わりませんでした。",
        "Row comparison timed out.",
      );
    case "keyMismatch":
      return tr(
        "主キーの定義が一致しないため、行を比較できません。",
        "The primary key definitions differ. Rows could not be compared.",
      );
    case "columnLimit":
      return tr(
        "両方のコピーで合わせて24列を超えるため、行を比較できません。",
        "The snapshots contain more than 24 distinct columns. Rows could not be compared.",
      );
    case "incompatibleEncoding":
      return tr(
        "符号化が異なるコピーに不正な文字列があるため、行を比較できません。",
        "The snapshots use different encodings, and a text value has invalid encoding. Rows could not be compared.",
      );
  }
  if (
    result.kind === "unsafe" ||
    result.kind === "changed" ||
    result.kind === "fileLimit" ||
    result.kind === "unreadable"
  )
    return snapshotFileIssue(result.kind, result.side);
  const message = {
    unavailableTable: tr(
      "比較できる同名のテーブルが見つかりません。",
      "No comparable table with the same name was found.",
    ),
    missingKey: tr(
      "テーブルに主キーがありません。",
      "The table has no primary key.",
    ),
    nullKey: tr(
      "主キーに NULL を含む行があるため、テーブルを比較できません。",
      "A row has a NULL primary key value. Rows could not be compared.",
    ),
    duplicateKey: tr(
      "同じ主キーの行が複数あるため、テーブルを比較できません。",
      "Multiple rows have the same primary key. Rows could not be compared.",
    ),
    unsupportedColumns: tr(
      "仮想の生成列を含むテーブルは行比較に対応していません。",
      "Row comparison does not support tables with virtual generated columns.",
    ),
    unsupportedCollation: tr(
      "主キーの照合順序が Grove の SQLite に登録されていません。",
      "The primary key uses a collation unavailable in Grove’s SQLite.",
    ),
    rowLimit: tr(
      "2,000行の比較上限を超えています。行は未比較です。",
      "The table exceeds the 2,000-row limit. Rows were not compared.",
    ),
    valueLimit: tr(
      "文字列と BLOB が合計 8 MiB の比較上限を超えています。行は未比較です。",
      "Text and BLOB values exceed the 8 MiB limit. Rows were not compared.",
    ),
    invalid: tr(
      "SQLite ファイルを読み取れませんでした。別の静止コピーを選んでください。",
      "Could not read the SQLite file. Choose another standalone snapshot.",
    ),
  }[result.kind];
  return describeComparisonSide(result.side, message);
}

function cellText(cell: ComparedCell) {
  const { value } = cell;
  if (typeof value === "string") return value.replaceAll("\0", "\\0");
  if (value === null) return "NULL";
  if ("bytes" in value) return `BLOB (${value.bytes} B)`;
  return tr("不正な符号化の文字列", "Invalid text encoding");
}

function keyLabel(
  change: RowDifferences["changes"][number],
  keyColumns: number[],
) {
  const row = change.before ?? change.after;
  return keyColumns
    .map((index) => {
      const cell = row?.[index];
      if (!cell) return "";
      return cell.keyPreview ?? cellText(cell);
    })
    .join(" · ");
}

function CellValue({ cell }: { cell: ComparedCell | null | undefined }) {
  if (!cell)
    return <span className="text-[#a4b4aa]">{tr("列なし", "No column")}</span>;
  return (
    <>
      {cell.type !== "null" && cell.type !== "blob" && (
        <span className="block text-[0.65rem] text-[#a4b4aa]">
          {cell.type.toUpperCase()}
        </span>
      )}
      <span className="whitespace-pre-wrap">{cellText(cell)}</span>
      {cell.type === "blob" && cell.keyPreview && (
        <code className="block">{cell.keyPreview}</code>
      )}
    </>
  );
}

function RowChanges({ differences }: { differences: RowDifferences }) {
  const [selected, select] = useState(0);
  const { changes, columns, counts, keyColumns } = differences;
  const row = changes[selected];
  if (!row)
    return (
      <output>{tr("行に差分がありません。", "No row differences.")}</output>
    );

  const keyLabels = displayNames(
    changes.map((change) => keyLabel(change, keyColumns)),
  );
  const omitted =
    counts.added + counts.changed + counts.removed - changes.length;
  return (
    <div className="grid min-w-0 gap-2">
      <p className="m-0! text-xs text-[#b7c6bd]">
        {tr(
          `追加 ${counts.added} 行・変更 ${counts.changed} 行・削除 ${counts.removed} 行`,
          `Added ${counts.added} · Changed ${counts.changed} · Removed ${counts.removed}`,
        )}
      </p>
      {omitted > 0 && (
        <p>
          {tr(
            `差分 ${omitted} 行の表示を省略しています。`,
            `${omitted} row differences are omitted from the list.`,
          )}
        </p>
      )}
      <div className="grid min-w-0 gap-2 md:grid-cols-[minmax(0,1fr)_minmax(0,2fr)]">
        <ul
          aria-label={tr("行の差分", "Row differences")}
          className="m-0 max-h-[22vh] list-none space-y-1 overflow-auto rounded border border-grove-line p-1 md:max-h-[38vh]"
        >
          {changes.map((change, index) => (
            <li key={index}>
              <button
                type="button"
                aria-pressed={selected === index}
                onClick={() => select(index)}
                className="w-full flex-wrap justify-start gap-x-2 text-left aria-pressed:border-[#538969] aria-pressed:bg-[#273c30]"
              >
                <span className={changeColor[change.kind]}>
                  {changeLabel[change.kind]}
                </span>
                <code className="min-w-0 wrap-anywhere">
                  {keyLabels[index]}
                </code>
              </button>
            </li>
          ))}
        </ul>
        <div className="max-h-[38vh] min-w-0 overflow-auto rounded border border-grove-line">
          <table
            aria-label={tr("選択した行の差分", "Selected row differences")}
            className="w-full border-collapse text-left text-xs"
          >
            <thead className="sticky top-0 bg-[#1d2b23]">
              <tr>
                <th scope="col" className="p-2">
                  {tr("列", "Column")}
                </th>
                <th scope="col" className="p-2">
                  {tr("比較元", "Before")}
                </th>
                <th scope="col" className="p-2">
                  {tr("比較先", "After")}
                </th>
              </tr>
            </thead>
            <tbody>
              {columns.map((column, index) => {
                const changed = row.changedColumns.includes(index);
                return (
                  <tr
                    key={index}
                    className={changed ? "bg-[#332d1c]" : "even:bg-[#1b231e]"}
                  >
                    <th
                      scope="row"
                      className="max-w-36 border-t border-grove-line p-2 align-top wrap-anywhere"
                    >
                      {column}
                      {keyColumns.includes(index) && (
                        <span className="block text-[0.65rem] text-[#a4b4aa]">
                          {tr("主キー", "Primary key")}
                        </span>
                      )}
                      {changed && (
                        <span className="block text-[0.65rem] text-[#f3d592]">
                          {tr("変更", "Changed")}
                        </span>
                      )}
                    </th>
                    <td className="max-w-48 border-t border-grove-line p-2 align-top wrap-anywhere">
                      {row.before ? (
                        <CellValue cell={row.before[index]} />
                      ) : (
                        tr("行なし", "No row")
                      )}
                    </td>
                    <td className="max-w-48 border-t border-grove-line p-2 align-top wrap-anywhere">
                      {row.after ? (
                        <CellValue cell={row.after[index]} />
                      ) : (
                        tr("行なし", "No row")
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}

export function SqliteRowCompare({
  table,
  ...props
}: {
  session: string;
  path: string;
  files: readonly string[];
  table: { id: string; label: string };
  close: () => void;
}) {
  return (
    <SqliteComparisonDialog
      {...props}
      title={tr("SQLite の行比較", "Compare SQLite rows")}
      context={
        <dl className="m-0 grid min-w-0 gap-1">
          <dt className="text-xs text-[#b7c6bd]">{tr("テーブル", "Table")}</dt>
          <dd className="m-0 wrap-anywhere">{table.label}</dd>
        </dl>
      }
      runComparison={(session, before, after, signal) =>
        compareSnapshotRows(session, before, after, table.id, signal)
      }
      renderResult={(result) =>
        result.kind === "compared" ? (
          <RowChanges differences={result} />
        ) : (
          <p role="alert" className="text-[#ffd4c9]!">
            {failureMessage(result)}
          </p>
        )
      }
    />
  );
}
