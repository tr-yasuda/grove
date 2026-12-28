import { tr } from "../../shared/ja.ts";
import type { PlanStep } from "./snapshotPlan.ts";

function visibleDetail(detail: string) {
  if (!/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(detail)) return detail;
  return JSON.stringify(detail).replace(
    /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu,
    (character) => `\\u{${character.codePointAt(0)?.toString(16)}}`,
  );
}

export function SqliteQueryPlan({
  plan,
  parentLookup,
}: {
  plan: PlanStep[] | null;
  parentLookup?: boolean;
}) {
  function children(parent: number) {
    const steps = plan?.filter((step) => step.parent === parent);
    if (!steps?.length) return null;
    return (
      <ul className={parent ? "ml-2 border-l border-grove-line pl-3" : "pl-0"}>
        {steps.map((step) => (
          <li key={step.id} className="list-none py-0.5">
            <code className="whitespace-pre-wrap wrap-anywhere select-text">
              <bdi>{visibleDetail(step.detail)}</bdi>
            </code>
            {children(step.id)}
          </li>
        ))}
      </ul>
    );
  }

  return (
    <details className="shrink-0 rounded border border-[#2a4033] px-2 py-1">
      <summary className="cursor-pointer">
        {tr("行の実行計画", "Row query plan")}
      </summary>
      {plan ? (
        <div className="mt-1 max-h-44 overflow-auto text-xs">
          <p className="text-[#a4b4aa]">
            {parentLookup
              ? tr(
                  "snapshot_row は子テーブル、parent_row は親テーブルの別名です。",
                  "snapshot_row is the child table alias and parent_row is the parent table alias.",
                )
              : tr(
                  "表示用の SELECT に対する SQLite の計画です。snapshot_row は対象テーブルの別名です。",
                  "SQLite plan for the preview SELECT. snapshot_row is the table alias.",
                )}
          </p>
          {children(0)}
        </div>
      ) : (
        <p>
          {tr(
            "行は取得できましたが、実行計画を表示できません。",
            "Rows are available, but the query plan could not be displayed.",
          )}
        </p>
      )}
    </details>
  );
}
