import { useMemo, useState } from "react";
import type { JfrProfile } from "../../../src/modules/jfr/profile.ts";
import { english, tr } from "../../shared/ja.ts";
import {
  compareJfrMethods,
  type ComparisonMetric,
  type ComparedMethod,
} from "./methodComparison.ts";

const METHODS_PER_PAGE = 30;
const locale = english ? "en" : "ja";
const count = new Intl.NumberFormat(locale);
const significantShare = {
  maximumFractionDigits: 2,
  maximumSignificantDigits: 2,
  roundingPriority: "morePrecision",
} as const;
const percent = new Intl.NumberFormat(locale, {
  ...significantShare,
  style: "percent",
});
const points = new Intl.NumberFormat(locale, {
  ...significantShare,
  signDisplay: "exceptZero",
});

type Recording = { name: string; profile: JfrProfile };

function RecordingSummary({
  title,
  recording,
}: {
  title: string;
  recording: Recording;
}) {
  const { name, profile } = recording;
  return (
    <section
      aria-label={title}
      className="min-w-0 rounded border border-[#2a4033] bg-[#18231d] p-2.5"
    >
      <h4 className="font-semibold">{title}</h4>
      <p className="font-mono text-xs wrap-anywhere">
        <bdi>{name || tr("ファイル名なし", "Filename unavailable")}</bdi>
      </p>
      <dl className="mt-2 grid grid-cols-2 gap-x-2 gap-y-1 text-xs">
        {(
          [
            [tr("実行サンプル", "Execution samples"), profile.samples],
            [tr("Java スタックなし", "No Java stack"), profile.missingStacks],
            [
              tr("途中までのスタック", "Truncated stacks"),
              profile.truncatedStacks,
            ],
            [
              tr("データ欠落イベント", "Data loss events"),
              profile.dataLossEvents,
            ],
          ] as const
        ).map(([label, value]) => (
          <div key={label}>
            <dt className="text-[#b4c4ba]">{label}</dt>
            <dd className="m-0 tabular-nums">{count.format(value)}</dd>
          </div>
        ))}
      </dl>
    </section>
  );
}

function SampleShare({
  samples,
  total,
}: {
  samples: number | null;
  total: number;
}) {
  return samples === null ? (
    <span className="text-[#a4b4aa]">{tr("未観測", "Not observed")}</span>
  ) : (
    <>
      <span>{count.format(samples)}</span>
      <span className="block text-[#a4b4aa]">
        {percent.format(samples / total)}
      </span>
    </>
  );
}

function ChangedMethodsTable({
  rows,
  baselineSamples,
  comparisonSamples,
}: {
  rows: ComparedMethod[];
  baselineSamples: number;
  comparisonSamples: number;
}) {
  return (
    <table className="w-full table-fixed border-collapse border border-[#2a4033] text-left text-xs">
      <thead className="bg-[#1d2b23]">
        <tr>
          <th
            scope="col"
            className="w-[35%] px-1 py-2 @min-[26rem]:w-[43%] @min-[26rem]:px-2"
          >
            {tr("メソッド", "Method")}
          </th>
          <th scope="col" className="px-1 py-2 wrap-anywhere @min-[26rem]:px-2">
            {tr("基準", "Baseline")}
          </th>
          <th scope="col" className="px-1 py-2 wrap-anywhere @min-[26rem]:px-2">
            {tr("比較", "Compare")}
          </th>
          <th scope="col" className="px-1 py-2 wrap-anywhere @min-[26rem]:px-2">
            {tr("構成比の差", "Share change")}
          </th>
        </tr>
      </thead>
      <tbody>
        {rows.map(
          ({
            name,
            descriptor,
            baselineCount,
            comparisonCount,
            shareChange,
          }) => {
            const change = points.format(shareChange * 100).replace("-", "−");
            return (
              <tr
                key={JSON.stringify([name, descriptor])}
                className="border-t border-[#29362d] align-top even:bg-[#1b231e]"
              >
                <th
                  scope="row"
                  className="px-1 py-2 font-normal wrap-anywhere @min-[26rem]:px-2"
                >
                  <code>
                    {name}
                    <span className="text-[#a4b4aa]">{descriptor}</span>
                  </code>
                </th>
                <td className="px-1 py-2 wrap-anywhere tabular-nums @min-[26rem]:px-2">
                  <SampleShare
                    samples={baselineCount}
                    total={baselineSamples}
                  />
                </td>
                <td className="px-1 py-2 wrap-anywhere tabular-nums @min-[26rem]:px-2">
                  <SampleShare
                    samples={comparisonCount}
                    total={comparisonSamples}
                  />
                </td>
                <td className="px-1 py-2 wrap-anywhere tabular-nums @min-[26rem]:px-2">
                  {tr(`${change} ポイント`, `${change} pp`)}
                </td>
              </tr>
            );
          },
        )}
      </tbody>
    </table>
  );
}

export function JfrComparison({
  baseline,
  comparison,
  onBack,
}: {
  baseline: Recording;
  comparison: Recording;
  onBack: () => void;
}) {
  const [metric, setMetric] = useState<ComparisonMetric>("self");
  const [search, setSearch] = useState("");
  const [page, setPage] = useState(0);
  const rows = useMemo(
    () => compareJfrMethods(baseline.profile, comparison.profile, metric),
    [baseline.profile, comparison.profile, metric],
  );
  const query = search.trim().toLowerCase();
  const matching = useMemo(
    () =>
      query
        ? rows?.filter(({ name, descriptor }) =>
            `${name}${descriptor}`.toLowerCase().includes(query),
          )
        : rows,
    [query, rows],
  );
  const offset = page * METHODS_PER_PAGE;
  const end = Math.min(offset + METHODS_PER_PAGE, matching?.length ?? 0);
  const title = tr("実行サンプルの比較", "Execution sample comparison");

  return (
    <section className="mt-3" aria-label={title}>
      <header className="mb-2 flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-base font-semibold">{title}</h3>
        <button type="button" onClick={onBack}>
          {tr("基準の分析に戻る", "Back to baseline analysis")}
        </button>
      </header>
      <div className="grid grid-cols-1 gap-2 @min-[26rem]:grid-cols-2">
        <RecordingSummary
          title={tr("基準記録", "Baseline recording")}
          recording={baseline}
        />
        <RecordingSummary
          title={tr("比較記録", "Comparison recording")}
          recording={comparison}
        />
      </div>
      <p className="my-2 max-w-3xl text-xs text-[#a4b4aa]">
        {tr(
          "負荷と記録条件は照合していません。サンプルの構成比だけでは実行速度を判断できません。",
          "Workload and recording settings have not been matched. Sample shares alone cannot determine execution speed.",
        )}
      </p>
      {matching ? (
        <>
          <p className="my-2 max-w-3xl text-xs text-[#a4b4aa]">
            {tr(
              "各記録の全実行サンプルに占める割合を比べ、差の絶対値が大きい順に表示します。差は比較から基準を引いた値です。未観測の側は 0 件として計算します。",
              "Shares use all execution samples in each recording. Rows are ordered by the size of the change. The change subtracts the baseline from the comparison and counts unobserved methods as zero.",
            )}
          </p>
          <div className="my-2 flex flex-wrap items-center gap-x-3 gap-y-2">
            <fieldset className="flex gap-1 border-0 p-0">
              <legend className="sr-only">
                {tr("集計対象", "Counting mode")}
              </legend>
              {(
                [
                  ["self", tr("先頭", "Self")],
                  ["inclusive", tr("経路内", "In stack")],
                ] as const
              ).map(([id, label]) => (
                <button
                  key={id}
                  type="button"
                  aria-pressed={metric === id}
                  className={metric === id ? "primary" : undefined}
                  onClick={() => {
                    setMetric(id);
                    setPage(0);
                  }}
                >
                  {label}
                </button>
              ))}
            </fieldset>
            <input
              className="min-w-0 max-w-full grow"
              type="search"
              aria-label={tr("メソッドを検索", "Search methods")}
              placeholder={tr(
                "メソッド名または JVM 記述子",
                "Method name or JVM descriptor",
              )}
              value={search}
              onChange={(event) => {
                setSearch(event.target.value);
                setPage(0);
              }}
            />
          </div>
          {matching.length ? (
            <>
              <ChangedMethodsTable
                rows={matching.slice(offset, end)}
                baselineSamples={baseline.profile.samples}
                comparisonSamples={comparison.profile.samples}
              />
              <div className="mt-2 flex flex-wrap items-center gap-2">
                <output className="text-xs text-[#a4b4aa]">
                  {matching.length === 1
                    ? tr("1 件", "1 method")
                    : tr(
                        `${count.format(offset + 1)}–${count.format(end)} / ${count.format(matching.length)} 件`,
                        `${count.format(offset + 1)}–${count.format(end)} of ${count.format(matching.length)} methods`,
                      )}
                </output>
                {matching.length > METHODS_PER_PAGE && (
                  <>
                    <button
                      type="button"
                      disabled={page === 0}
                      onClick={() => setPage(page - 1)}
                    >
                      {tr("前のページ", "Previous page")}
                    </button>
                    <button
                      type="button"
                      disabled={end === matching.length}
                      onClick={() => setPage(page + 1)}
                    >
                      {tr("次のページ", "Next page")}
                    </button>
                  </>
                )}
              </div>
            </>
          ) : (
            <output className="mt-2 block text-xs text-[#a4b4aa]">
              {tr("一致するメソッドがありません。", "No matching methods.")}
            </output>
          )}
        </>
      ) : (
        <output className="mt-2 block text-xs text-[#a4b4aa]">
          {tr(
            "構成比の差を出すには、両方の記録に読み取れる Java スタックが必要です。",
            "Both recordings need execution samples with readable Java stacks to show share changes.",
          )}
        </output>
      )}
    </section>
  );
}
