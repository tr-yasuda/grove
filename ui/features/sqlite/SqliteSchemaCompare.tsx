import { tr } from "../../shared/ja.ts";
import { SqliteComparisonDialog } from "./SqliteComparisonDialog.tsx";
import { SqliteSchemaChanges } from "./SqliteSchemaChanges.tsx";
import {
  compareSnapshotSchemas,
  type SchemaComparison,
} from "./compareSnapshotPair.ts";
import {
  describeComparisonSide,
  snapshotFileIssue,
} from "./snapshotComparisonText.ts";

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
          <SqliteSchemaChanges changes={result.changes} />
        ) : (
          <p role="alert" className="text-[#ffd4c9]!">
            {compareError(result)}
          </p>
        )
      }
    />
  );
}
