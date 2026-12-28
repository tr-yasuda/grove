import { useState } from "react";
import type { JfrProfile } from "../../../src/modules/jfr/profile.ts";
import { english, tr } from "../../shared/ja.ts";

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
    <code className="wrap-anywhere">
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
            ({ id, total }) => id === group && total > profile[id].length,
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
    <table className="w-full border-collapse border border-[#2a4033] text-left text-xs">
      <caption className="pb-2 text-left text-[#a4b4aa]">
        {tr(
          "「先頭」は実行中に採取されたメソッドです。「経路内」は同じメソッドが何度現れても各サンプルを1回と数えます。",
          "Self counts samples taken in the method. In stack counts each sample once, including recursive stacks.",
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
        {methods.map((method) => (
          <tr
            key={JSON.stringify([method.name, method.descriptor])}
            className="border-t border-[#29362d] even:bg-[#1b231e]"
          >
            <th scope="row" className="px-2 py-1.5 font-normal">
              <MethodName {...method} />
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
        ))}
      </tbody>
    </table>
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
