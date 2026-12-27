import { useState } from "react";
import { tr } from "../../shared/ja.ts";
import type { TableCatalog } from "./snapshot.worker.ts";
import type {
  SnapshotForeignKey,
  SnapshotRelations,
} from "./snapshotRelations.ts";

function visibleName(label: string) {
  return label.trim() ? label : JSON.stringify(label);
}

export function relatedTableLabel(
  table: SnapshotForeignKey["table"],
  catalog: TableCatalog,
  selected: number,
) {
  return visibleName(
    table.kind === "listed"
      ? catalog.names[table.index].label
      : table.kind === "self"
        ? catalog.names[selected].label
        : table.label,
  );
}

function ForeignKey({
  relation,
  catalog,
  selected,
  reloading,
  onNavigate,
}: {
  relation: SnapshotForeignKey;
  catalog: TableCatalog;
  selected: number;
  reloading: boolean;
  onNavigate: (index: number) => void;
}) {
  const { table, columns, moreColumns, referencesPrimaryKey } = relation;
  const label = relatedTableLabel(table, catalog, selected);
  return (
    <li className="min-w-0 border-t border-[#2a4033] px-2 py-1">
      {table.kind === "listed" ? (
        <button
          type="button"
          aria-label={tr(`${label}を開く`, `Open ${label}`)}
          disabled={reloading}
          className="max-w-full p-0 text-[#b4dfbc] whitespace-normal underline wrap-anywhere"
          onClick={() => onNavigate(table.index)}
        >
          <bdi>{label}</bdi>
        </button>
      ) : (
        <p className="m-0 wrap-anywhere">
          <bdi>{label}</bdi>{" "}
          <span className="text-[#a4b4aa]">
            {
              {
                self: tr("（自己参照）", "(self-reference)"),
                missing: tr(
                  "（コピー内にテーブルがありません）",
                  "(table missing from snapshot)",
                ),
                omitted: tr(
                  "（テーブル一覧の上限で省略）",
                  "(omitted from table list)",
                ),
                unsupported: tr(
                  "（閲覧対象外）",
                  "(unavailable in the preview)",
                ),
              }[table.kind]
            }
          </span>
        </p>
      )}
      <ul className="m-0 list-none pl-2 text-[#a4b4aa]">
        {columns.map(({ from, to }, index) => (
          <li key={index} className="wrap-anywhere">
            <bdi className="whitespace-pre-wrap">{visibleName(from)}</bdi>
            {to !== null && (
              <>
                {" "}
                → <bdi className="whitespace-pre-wrap">{visibleName(to)}</bdi>
              </>
            )}
          </li>
        ))}
      </ul>
      {referencesPrimaryKey && (
        <p className="m-0 text-[#a4b4aa]">
          {columns.some(({ to }) => to === null)
            ? tr(
                "参照先の主キー列を特定できません。",
                "Could not identify the referenced primary key columns.",
              )
            : tr(
                "参照先の主キー順で表示しています。",
                "Referenced columns follow the primary key order.",
              )}
        </p>
      )}
      {moreColumns && (
        <p className="m-0 text-[#a4b4aa]">
          {tr(
            "一部の列の組を省略しています。",
            "Some column pairs are omitted.",
          )}
        </p>
      )}
    </li>
  );
}

export function SqliteRelations({
  foreignKeys,
  catalog,
  selected,
  reloading,
  onNavigate,
}: {
  foreignKeys: SnapshotRelations | null | undefined;
  catalog: TableCatalog;
  selected: number;
  reloading: boolean;
  onNavigate: (index: number) => void;
}) {
  const [expanded, setExpanded] = useState(false);
  return (
    <details
      className="shrink-0 rounded border border-[#2a4033] px-2 py-1"
      onToggle={(event) => setExpanded(event.currentTarget.open)}
    >
      <summary>{tr("外部キー", "Foreign keys")}</summary>
      {expanded && foreignKeys === null && (
        <p role="alert" className="mt-2 text-xs">
          {tr(
            "外部キーを読み込めませんでした。",
            "Could not read foreign keys.",
          )}
        </p>
      )}
      {expanded && foreignKeys && (
        <div className="mt-2 space-y-2 text-xs">
          <p className="m-0 text-[#a4b4aa]">
            {tr(
              "外部キー宣言を表示します。行データの整合性は未検査です。",
              "Showing declared foreign keys. Row integrity is unchecked.",
            )}
          </p>
          {catalog.moreTables && (
            <p className="m-0 text-[#a4b4aa]">
              {tr(
                "テーブル一覧の範囲で参照元を探します。",
                "Incoming references cover the listed tables.",
              )}
            </p>
          )}
          {[
            { label: tr("参照先", "References"), list: foreignKeys.outgoing },
            {
              label: tr("参照元", "Referenced by"),
              list: foreignKeys.incoming,
            },
          ].map(({ label, list }) => (
            <section key={label} aria-label={label}>
              <h3 className="m-0 font-medium">{label}</h3>
              {list.keys.length ? (
                <ul className="m-0 max-h-[min(10rem,24vh)] list-none overflow-auto p-0">
                  {list.keys.map((relation, index) => (
                    <ForeignKey
                      key={index}
                      relation={relation}
                      catalog={catalog}
                      selected={selected}
                      reloading={reloading}
                      onNavigate={onNavigate}
                    />
                  ))}
                </ul>
              ) : (
                <p className="m-0 text-[#a4b4aa]">
                  {tr(
                    "該当する宣言はありません。",
                    "No matching declarations.",
                  )}
                </p>
              )}
              {list.more && (
                <p className="m-0 text-[#a4b4aa]">
                  {tr(
                    "一部の外部キーを省略しています。",
                    "Some foreign keys are omitted.",
                  )}
                </p>
              )}
            </section>
          ))}
        </div>
      )}
    </details>
  );
}
