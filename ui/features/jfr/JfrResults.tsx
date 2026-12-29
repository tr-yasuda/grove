import { Fragment, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { JfrProfile } from "../../../src/modules/jfr/profile.ts";
import { ChevronDown, ChevronRight } from "../../shared/icons.ts";
import { english, tr } from "../../shared/ja.ts";

const RESULTS_PER_PAGE = 30;
const SAMPLED_LINES_VISIBLE_ON_EXPAND = 3;

const count = new Intl.NumberFormat(english ? "en" : "ja");
const percent = new Intl.NumberFormat(english ? "en" : "ja", {
  style: "percent",
  maximumFractionDigits: 1,
});

function threadName(thread: string | null) {
  return thread === null
    ? tr("スレッド未記録", "Thread unavailable")
    : tr(`スレッド #${thread}`, `Thread #${thread}`);
}

function MethodName({
  name,
  descriptor,
}: {
  name: string;
  descriptor: string;
}) {
  return (
    <code className="wrap-anywhere select-text">
      {name}
      <span className="ml-1 text-[#a4b4aa]">{descriptor}</span>
    </code>
  );
}

export function JfrResults({ profile }: { profile: JfrProfile }) {
  const groups = [
    {
      id: "methods",
      name: tr("メソッド", "Methods"),
      total: profile.methodCount,
    },
    {
      id: "paths",
      name: tr("呼び出し経路", "Call paths"),
      total: profile.pathCount,
    },
    {
      id: "threads",
      name: tr("スレッド", "Threads"),
      total: profile.threadCount,
    },
  ] as const;
  const [group, setGroup] = useState<(typeof groups)[number]["id"]>("methods");
  return (
    <>
      <dl
        className="mt-3 grid max-w-3xl grid-cols-2 gap-x-5 gap-y-2 rounded border border-[#2a4033] bg-[#18231d] p-3 @min-[36rem]:grid-cols-4"
        aria-label={tr("記録の内訳", "Recording totals")}
      >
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
          <div key={label} className="flex flex-col justify-between gap-0.5">
            <dt className="text-xs text-[#b4c4ba]">{label}</dt>
            <dd className="m-0 text-lg font-semibold tabular-nums">
              {count.format(value)}
            </dd>
          </div>
        ))}
      </dl>
      {profile.samples === 0 ? (
        <output className="mt-3 block max-w-2xl text-[#a4b4aa]">
          {tr(
            "対応する形式の jdk.ExecutionSample がありません。実行サンプルを有効にして記録し直してください。",
            "No supported jdk.ExecutionSample events were found. Enable execution sampling and record again.",
          )}
        </output>
      ) : (
        <>
          <p className="mt-3 max-w-3xl text-xs text-[#a4b4aa]">
            {tr(
              "割合の分母は Java スタックがないものを含む全実行サンプルです。サンプルが少ない場合は、長めの記録でも確かめてください。",
              "Shares use all execution samples, including samples without Java stacks. When samples are sparse, check a longer recording.",
            )}
          </p>
          <fieldset className="mt-3 mb-2 flex min-w-0 flex-wrap gap-1 border-0 p-0">
            <legend className="sr-only">
              {tr("分析結果の表示", "Profile views")}
            </legend>
            {groups.map(({ id, name, total }) => (
              <button
                type="button"
                key={id}
                aria-pressed={group === id}
                className={group === id ? "primary" : undefined}
                onClick={() => setGroup(id)}
              >
                {name}{" "}
                <span className="tabular-nums">{count.format(total)}</span>
              </button>
            ))}
          </fieldset>
          {group === "methods" && (
            <MethodResults methods={profile.methods} total={profile.samples} />
          )}
          {group === "paths" && (
            <PathResults paths={profile.paths} total={profile.samples} />
          )}
          {group === "threads" && (
            <ThreadResults threads={profile.threads} total={profile.samples} />
          )}
          {groups.some(
            ({ id, total }) =>
              id !== "methods" && id === group && total > profile[id].length,
          ) && (
            <p className="mt-2 text-xs text-[#a4b4aa]">
              {tr(
                `上位 ${profile[group].length} 件を表示しています。`,
                `Showing the top ${profile[group].length} results.`,
              )}
            </p>
          )}
        </>
      )}
    </>
  );
}

function MethodResults({
  methods,
  total,
}: {
  methods: JfrProfile["methods"];
  total: number;
}) {
  const [query, setQuery] = useState("");
  const [page, setPage] = useState(0);
  const [selectedMethod, setSelectedMethod] =
    useState<JfrProfile["methods"][number]>();
  const term = query.trim().toLowerCase();
  const matches = useMemo(
    () =>
      term
        ? methods.filter(({ name, descriptor }) => {
            const methodName = name.toLowerCase();
            const signature = descriptor.toLowerCase();
            return (
              `${methodName}${signature}`.includes(term) ||
              `${methodName} ${signature}`.includes(term)
            );
          })
        : methods,
    [methods, term],
  );
  const visibleMethods = matches.slice(
    page * RESULTS_PER_PAGE,
    (page + 1) * RESULTS_PER_PAGE,
  );
  if (!methods.length)
    return (
      <p className="text-[#a4b4aa]">
        {tr(
          "Java メソッドを特定できません。",
          "No Java methods were identified.",
        )}
      </p>
    );
  return (
    <>
      <label className="mb-2 flex max-w-xl flex-col gap-1 text-xs text-[#b4c4ba]">
        {tr("メソッドを検索", "Search methods")}
        <input
          type="search"
          className="min-w-0 border border-[#304539] bg-[#161f1a] px-2 py-1.5 text-sm"
          spellCheck={false}
          value={query}
          onChange={(event) => {
            setQuery(event.target.value);
            setPage(0);
            setSelectedMethod(undefined);
          }}
        />
      </label>
      {matches.length ? (
        <table className="w-full border-collapse border border-[#2a4033] text-left text-xs">
          <caption className="pb-2 text-left text-[#a4b4aa]">
            {tr(
              "メソッド名の左のボタンで採取行を開きます。「先頭」はメソッド内で採取された件数、「経路内」は呼び出し経路に現れた件数です。再帰呼び出しも各サンプルを1回と数えます。",
              "Use the arrow beside a method to open its sampled lines. Self counts samples taken in the method. In stack counts each sample once, including recursive stacks.",
            )}
          </caption>
          <thead className="bg-[#1d2b23]">
            <tr>
              <th scope="col" className="px-2 py-1.5">
                {tr("メソッド", "Method")}
              </th>
              <th scope="col" className="w-26 px-2 py-1.5 text-right">
                {tr("先頭", "Self")}
              </th>
              <th scope="col" className="w-18 px-2 py-1.5 text-right">
                {tr("経路内", "In stack")}
              </th>
            </tr>
          </thead>
          <tbody>
            {visibleMethods.map((method) => {
              const selected = method === selectedMethod;
              const signature = `${method.name}${method.descriptor}`;
              return (
                <Fragment
                  key={JSON.stringify([method.name, method.descriptor])}
                >
                  <tr className="border-t border-[#29362d] even:bg-[#1b231e]">
                    <th
                      scope="row"
                      aria-label={signature}
                      className="p-0 font-normal"
                    >
                      <div className="flex items-start gap-1 px-1 py-1">
                        <button
                          type="button"
                          aria-label={tr(
                            `${signature} の採取行`,
                            `Sampled lines for ${signature}`,
                          )}
                          aria-expanded={selected}
                          className="flex size-6 shrink-0 items-center justify-center p-0"
                          onClick={() =>
                            setSelectedMethod(selected ? undefined : method)
                          }
                        >
                          {selected ? (
                            <ChevronDown aria-hidden />
                          ) : (
                            <ChevronRight aria-hidden />
                          )}
                        </button>
                        <MethodName {...method} />
                      </div>
                    </th>
                    <td className="px-2 py-1.5 text-right tabular-nums">
                      {count.format(method.self)}
                      <span className="ml-1 inline-block text-[#a4b4aa]">
                        {percent.format(method.self / total)}
                      </span>
                    </td>
                    <td className="px-2 py-1.5 text-right tabular-nums">
                      {count.format(method.inclusive)}
                    </td>
                  </tr>
                  {selected && (
                    <tr className="border-t border-[#29362d] bg-[#18231d]">
                      <td colSpan={3} className="px-3 py-2">
                        <SampledLines lines={method.lines} total={total} />
                      </td>
                    </tr>
                  )}
                </Fragment>
              );
            })}
          </tbody>
        </table>
      ) : (
        <output className="block text-xs text-[#a4b4aa]">
          {tr("一致するメソッドがありません。", "No matching methods.")}
        </output>
      )}
      {term ? (
        <ResultPages
          label={tr("メソッド検索結果のページ", "Method search pages")}
          page={page}
          total={matches.length}
          onPage={(nextPage) => {
            setPage(nextPage);
            setSelectedMethod(undefined);
          }}
        />
      ) : (
        methods.length > RESULTS_PER_PAGE && (
          <p className="mt-2 text-xs text-[#a4b4aa]">
            {tr(
              `上位 ${RESULTS_PER_PAGE} 件を表示しています。`,
              `Showing the top ${RESULTS_PER_PAGE} results.`,
            )}
          </p>
        )
      )}
    </>
  );
}

function SampledLines({
  lines,
  total,
}: {
  lines: JfrProfile["methods"][number]["lines"];
  total: number;
}) {
  const [page, setPage] = useState(0);
  const previewLine = useRef<HTMLTableRowElement>(null);
  useLayoutEffect(() => {
    previewLine.current?.scrollIntoView?.({ block: "nearest" });
  }, []);
  if (lines.length === 0)
    return (
      <p className="text-[#a4b4aa]">
        {tr(
          "先頭で採取されたサンプルはありません。",
          "No samples were taken in this method.",
        )}
      </p>
    );
  const hasDifferentClasses = lines.some(
    ({ classId }) => classId !== lines[0].classId,
  );
  const visibleLines = lines.slice(
    page * RESULTS_PER_PAGE,
    (page + 1) * RESULTS_PER_PAGE,
  );
  const lastPreviewIndex =
    Math.min(visibleLines.length, SAMPLED_LINES_VISIBLE_ON_EXPAND) - 1;
  return (
    <>
      <p className="mb-1 text-[#a4b4aa]">
        {tr(
          "行番号は記録上の位置です。割合の分母は全実行サンプルです。",
          "Line numbers come from the recording. Shares use all execution samples.",
        )}
      </p>
      <table className="w-full max-w-xl border-collapse border border-[#2a4033] text-left">
        <caption className="pb-1 text-left font-semibold">
          {tr("採取行", "Sampled lines")}
        </caption>
        <thead className="bg-[#1d2b23]">
          <tr>
            <th scope="col" className="px-2 py-1">
              {tr("行番号", "Line")}
            </th>
            {hasDifferentClasses && (
              <th scope="col" className="px-2 py-1">
                {tr("クラス ID", "Class ID")}
              </th>
            )}
            <th scope="col" className="px-2 py-1 text-right">
              {tr("件数", "Samples")}
            </th>
            <th scope="col" className="px-2 py-1 text-right">
              {tr("割合", "Share")}
            </th>
          </tr>
        </thead>
        <tbody>
          {visibleLines.map(({ classId, line, samples }, index) => (
            <tr
              key={`${classId}:${line}`}
              ref={index === lastPreviewIndex ? previewLine : undefined}
              className="scroll-mb-2 border-t border-[#29362d] tabular-nums"
            >
              <th scope="row" className="px-2 py-1 font-normal">
                {line === null
                  ? tr("行番号なし", "Line unavailable")
                  : count.format(line)}
              </th>
              {hasDifferentClasses && (
                <td className="px-2 py-1 wrap-anywhere">{classId}</td>
              )}
              <td className="px-2 py-1 text-right">{count.format(samples)}</td>
              <td className="px-2 py-1 text-right">
                {percent.format(samples / total)}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <ResultPages
        label={tr("採取行のページ", "Sampled line pages")}
        page={page}
        total={lines.length}
        onPage={setPage}
      />
    </>
  );
}

function ResultPages({
  label,
  page,
  total,
  onPage,
}: {
  label: string;
  page: number;
  total: number;
  onPage: (page: number) => void;
}) {
  const pageCount = Math.ceil(total / RESULTS_PER_PAGE);
  if (pageCount <= 1) return null;
  return (
    <nav
      aria-label={label}
      className="mt-2 flex flex-wrap items-center gap-2 text-xs"
    >
      <button
        type="button"
        disabled={page === 0}
        onClick={() => onPage(page - 1)}
      >
        {tr("前のページ", "Previous page")}
      </button>
      <span aria-live="polite">
        {count.format(page + 1)} / {count.format(pageCount)}
      </span>
      <button
        type="button"
        disabled={page + 1 === pageCount}
        onClick={() => onPage(page + 1)}
      >
        {tr("次のページ", "Next page")}
      </button>
    </nav>
  );
}

function PathResults({
  paths,
  total,
}: {
  paths: JfrProfile["paths"];
  total: number;
}) {
  if (!paths.length)
    return (
      <p className="text-[#a4b4aa]">
        {tr("呼び出し経路を特定できません。", "No call paths were identified.")}
      </p>
    );
  return (
    <section
      className="grid gap-2 text-xs"
      aria-label={tr("呼び出し経路の一覧", "Recorded call paths")}
    >
      <p className="text-[#a4b4aa]">
        {tr(
          "展開すると、呼び出し元から採取されたメソッドまで順に表示します。",
          "Expand a path to see the recorded frames in order, from the caller to the sampled method.",
        )}
      </p>
      {paths.map(({ frames, samples, thread, truncated }, index) => (
        <details
          key={index}
          className="rounded border border-[#2a4033] px-2 py-1.5"
        >
          <summary className="cursor-pointer">
            <MethodName {...frames[frames.length - 1]} />
            <span className="ml-2 inline-flex flex-wrap gap-x-3 text-[#a4b4aa]">
              <span>{threadName(thread)}</span>
              <span className="tabular-nums">
                {count.format(samples)} · {percent.format(samples / total)}
              </span>
              {truncated && <span>{tr("途中まで", "Truncated")}</span>}
            </span>
          </summary>
          <ol className="mt-2 ml-5 list-decimal space-y-1 border-l border-[#2a4033] pl-6">
            {frames.map((frame, index) => (
              <li key={index}>
                <MethodName {...frame} />
              </li>
            ))}
          </ol>
        </details>
      ))}
    </section>
  );
}

function ThreadResults({
  threads,
  total,
}: {
  threads: JfrProfile["threads"];
  total: number;
}) {
  return (
    <table className="w-full border-collapse border border-[#2a4033] text-left text-xs">
      <caption className="pb-2 text-left text-[#a4b4aa]">
        {tr(
          "JFR が記録したスレッド ID で集計します。",
          "Samples are grouped by the thread IDs recorded by JFR.",
        )}
      </caption>
      <thead className="bg-[#1d2b23]">
        <tr>
          <th scope="col" className="px-2 py-1.5">
            {tr("スレッド", "Thread")}
          </th>
          <th scope="col" className="px-2 py-1.5 text-right">
            {tr("実行サンプル", "Execution samples")}
          </th>
          <th scope="col" className="px-2 py-1.5 text-right">
            {tr("割合", "Share")}
          </th>
        </tr>
      </thead>
      <tbody>
        {threads.map(({ thread, samples }) => (
          <tr
            key={thread ?? "unknown"}
            className="border-t border-[#29362d] even:bg-[#1b231e]"
          >
            <th scope="row" className="px-2 py-1.5 font-normal">
              {threadName(thread)}
            </th>
            <td className="px-2 py-1.5 text-right tabular-nums">
              {count.format(samples)}
            </td>
            <td className="px-2 py-1.5 text-right tabular-nums">
              {percent.format(samples / total)}
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}
