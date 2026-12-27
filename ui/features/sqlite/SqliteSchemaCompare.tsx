import { useState } from "react";
import { tr } from "../../shared/ja.ts";
import {
  SqliteComparisonDialog,
  visibleName,
} from "./SqliteComparisonDialog.tsx";
import {
  compareSnapshotSchemas,
  type SchemaComparison,
} from "./compareSnapshotPair.ts";
import {
  changeColor,
  changeLabel,
  describeComparisonSide,
  snapshotFileIssue,
} from "./snapshotComparisonText.ts";
import type { SchemaChange } from "./snapshotSchema.ts";

const schemaTypeLabel = {
  table: tr("テーブル", "Table"),
  view: tr("ビュー", "View"),
  index: tr("インデックス", "Index"),
  trigger: tr("トリガー", "Trigger"),
};

function compareError(result: Exclude<SchemaComparison, { kind: "compared" }>) {
  if (result.kind === "failed")
    return tr(
      "スキーマを比較できませんでした。",
      "Could not compare the schemas.",
    );
  if (result.kind === "timedOut")
    return tr(
      "スキーマの読み取りが時間内に終わりませんでした。",
      "Reading the schemas timed out.",
    );

  if (result.kind === "limit")
    return describeComparisonSide(
      result.side,
      tr(
        "スキーマが比較の上限を超えています。",
        "The schema exceeds the comparison limits.",
      ),
    );
  if (result.kind === "invalid")
    return describeComparisonSide(
      result.side,
      tr(
        "SQLite のスキーマを読み取れませんでした。別の静止コピーを選んでください。",
        "Could not read the SQLite schema. Choose another standalone snapshot.",
      ),
    );
  return snapshotFileIssue(result.kind, result.side);
}

function Definition({ label, sql }: { label: string; sql: string | null }) {
  return (
    <section aria-label={label} className="grid min-w-0 content-start gap-1">
      <h3 className="m-0! text-xs font-medium text-[#b7c6bd]">{label}</h3>
      {sql === null ? (
        <p>{tr("定義なし", "No definition")}</p>
      ) : (
        <pre className="m-0 max-h-[30vh] overflow-auto rounded border border-grove-line bg-[#111713] p-2 text-xs whitespace-pre-wrap wrap-anywhere select-text">
          {sql}
        </pre>
      )}
    </section>
  );
}

function Changes({ changes }: { changes: SchemaChange[] }) {
  const [selected, select] = useState(0);
  const change = changes[selected];
  if (!change)
    return (
      <output>
        {tr("スキーマに差分がありません。", "No schema differences.")}
      </output>
    );

  return (
    <div className="grid min-w-0 gap-3">
      <ul
        aria-label={tr("スキーマの差分", "Schema differences")}
        className="m-0 grid max-h-[30vh] list-none gap-1 overflow-auto rounded border border-grove-line p-1"
      >
        {changes.map(({ type, name, shadow, kind }, index) => (
          <li className="min-w-0" key={`${type}:${name}`}>
            <button
              type="button"
              aria-pressed={selected === index}
              onClick={() => select(index)}
              className="flex w-full flex-wrap gap-x-2 text-left aria-pressed:border-[#538969] aria-pressed:bg-[#273c30]"
            >
              <span className={changeColor[kind]}>{changeLabel[kind]}</span>
              <span className="text-[#b7c6bd]">
                {shadow
                  ? tr("内部テーブル", "Shadow table")
                  : schemaTypeLabel[type]}
              </span>
              <code className="min-w-0 whitespace-pre-wrap wrap-anywhere">
                {visibleName(name)}
              </code>
            </button>
          </li>
        ))}
      </ul>
      <div className="grid min-w-0 gap-3 sm:grid-cols-2">
        <Definition
          label={tr("比較元の定義", "Before definition")}
          sql={change.before}
        />
        <Definition
          label={tr("比較先の定義", "After definition")}
          sql={change.after}
        />
      </div>
    </div>
  );
}

export function SqliteSchemaCompare(props: {
  session: string;
  path: string;
  files: readonly string[];
  close: () => void;
}) {
  return (
    <SqliteComparisonDialog
      {...props}
      title={tr("SQLite のスキーマ比較", "Compare SQLite schemas")}
      busyLabel={tr("スキーマを比較しています…", "Comparing schemas…")}
      runComparison={compareSnapshotSchemas}
      renderResult={(result) =>
        result.kind === "compared" ? (
          <Changes changes={result.changes} />
        ) : (
          <p role="alert" className="text-[#ffd4c9]!">
            {compareError(result)}
          </p>
        )
      }
    />
  );
}
