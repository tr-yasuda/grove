import { tr } from "../../shared/ja.ts";
import { SqliteSchemaChanges } from "./SqliteSchemaChanges.tsx";
import type { ForeignKeyCheck, MigrationReply } from "./snapshotMigration.ts";

function ForeignKeySummary({
  title,
  result,
}: {
  title: string;
  result?: ForeignKeyCheck;
}) {
  let label = tr("未検査", "Not checked");
  if (result?.kind === "counted") {
    label = tr(`違反 ${result.count} 件`, `${result.count} violations`);
  } else if (result?.kind === "limit") {
    label = tr(
      `違反 ${result.count} 件以上（検査上限）`,
      `At least ${result.count} violations (check limit)`,
    );
  } else if (result?.kind === "failed") {
    label = tr(
      `検査失敗（${result.count} 件を検出）`,
      `Check failed (${result.count} observed)`,
    );
  }
  return (
    <div className="min-w-0">
      <dt className="font-medium text-[#b7c6bd]">{title}</dt>
      <dd className="m-0">
        {label}
        {result?.kind === "failed" && (
          <pre className="m-0 whitespace-pre-wrap wrap-anywhere text-[#ffd4c9]">
            {result.message}
          </pre>
        )}
      </dd>
    </div>
  );
}

function ExecutionError({
  message,
  detail,
}: {
  message: string;
  detail?: string;
}) {
  return (
    <div role="alert" className="text-[#ffd4c9]">
      <p className="m-0">{message}</p>
      {detail && (
        <pre className="m-0 whitespace-pre-wrap wrap-anywhere">{detail}</pre>
      )}
    </div>
  );
}

function executionNotice(result: MigrationReply) {
  switch (result.kind) {
    case "failed":
      return (
        <ExecutionError
          message={tr(
            "移行を試せませんでした。",
            "Could not run the migration trial.",
          )}
        />
      );
    case "invalidSource":
      return (
        <ExecutionError
          message={tr(
            "SQL に NUL 文字が含まれています。その文字を削除して再試行してください。",
            "The SQL contains a NUL character. Remove it and run the trial again.",
          )}
        />
      );
    case "statementFailed":
      return (
        <ExecutionError
          message={tr(
            `SQL の ${result.statement} 文目で停止しました。`,
            `SQL statement ${result.statement} failed.`,
          )}
          detail={result.message}
        />
      );
    case "uncommitted":
      return (
        <ExecutionError
          message={tr(
            "トランザクションが開いたままです。COMMIT、ROLLBACK、または RELEASE を確認してください。",
            "A transaction is still open. Check COMMIT, ROLLBACK, or RELEASE.",
          )}
        />
      );
    case "transactionCheckFailed":
      return (
        <ExecutionError
          message={tr(
            "トランザクションの状態を確認できませんでした。",
            "Could not check the transaction state.",
          )}
          detail={result.message}
        />
      );
    case "compared":
    case "schemaUnavailable":
      return (
        <output>
          {tr("SQL を最後まで実行しました。", "All SQL statements ran.")}
        </output>
      );
  }
}

const schemaAlerts = {
  before: {
    limit: tr(
      "試行前のスキーマが比較の上限を超えています。",
      "The schema before the trial exceeds the comparison limits.",
    ),
    invalid: tr(
      "試行前のスキーマを読み取れませんでした。",
      "Could not read the schema before the trial.",
    ),
  },
  after: {
    limit: tr(
      "試行後のスキーマが比較の上限を超えています。",
      "The schema after the trial exceeds the comparison limits.",
    ),
    invalid: tr(
      "試行後のスキーマを読み取れませんでした。",
      "Could not read the schema after the trial.",
    ),
  },
};

export function MigrationReport({ result }: { result: MigrationReply }) {
  if (!("foreignKeysBefore" in result)) return executionNotice(result);
  return (
    <div className="grid min-w-0 gap-2">
      {executionNotice(result)}
      <p className="m-0 text-xs text-[#b7c6bd]">
        {tr(
          "結果の対象は main のスキーマと外部キー違反です。",
          "Results cover the main schema and its foreign key violations.",
        )}
      </p>
      <section aria-label={tr("外部キー違反", "Foreign key violations")}>
        <h3 className="m-0 font-medium">
          {tr("外部キー違反", "Foreign key violations")}
        </h3>
        <dl className="m-0 grid grid-cols-2 gap-2">
          <ForeignKeySummary
            title={tr("試行前", "Before")}
            result={result.foreignKeysBefore}
          />
          <ForeignKeySummary
            title={tr("試行後", "After")}
            result={
              "foreignKeysAfter" in result ? result.foreignKeysAfter : undefined
            }
          />
        </dl>
      </section>
      {result.kind === "compared" && (
        <SqliteSchemaChanges changes={result.changes} />
      )}
      {result.kind === "schemaUnavailable" && (
        <ExecutionError message={schemaAlerts[result.side][result.reason]} />
      )}
    </div>
  );
}
