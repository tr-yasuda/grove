import { useId, useState } from "react";
import type { TestFailures } from "../../../src/modules/build/vitestFailures.ts";
import { ChevronDown, ChevronRight } from "../../shared/icons.ts";
import { tr } from "../../shared/ja.ts";
import { SourceLine } from "./SourceLine.tsx";

export function TestFailureList({
  session,
  revision,
  evidence,
  testRunId,
  interrupted,
}: {
  session: string;
  revision: string;
  evidence: TestFailures;
  testRunId?: string;
  interrupted: boolean;
}) {
  const headingId = useId();
  const [query, setQuery] = useState("");
  const [selected, setSelected] = useState<number>();
  const needle = query.trim().toLowerCase();
  const { total, entries } = evidence;
  const shortenedNames = entries.some(({ nameEnding }) => nameEnding);
  const nameHintId = `${headingId}-filter`;
  const matches = entries.flatMap((failure, index) => {
    const { name, nameEnding } = failure;
    if (
      name.toLowerCase().includes(needle) ||
      nameEnding?.toLowerCase().includes(needle)
    )
      return [{ failure, index }];
    return [];
  });
  const incomplete = evidence.incomplete || interrupted;
  const filterLabel = tr("テスト名で絞り込む", "Filter by test name");

  return (
    <section
      aria-labelledby={headingId}
      className="my-3 grid min-w-0 gap-2 border-0 border-y border-solid border-grove-line py-3"
    >
      <h4 id={headingId} className="m-0 text-sm">
        {tr("失敗テスト", "Failed tests")}
      </h4>
      {incomplete && (
        <small>
          {tr(
            "レポートの一部を取得できませんでした。タスクの出力を確認してください。",
            "The report is incomplete. Check the task output.",
          )}
        </small>
      )}
      {total !== undefined && total > entries.length && (
        <small>
          {tr(
            `${total} 件の失敗のうち、${entries.length} 件の名前を表示しています。`,
            `Showing ${entries.length} of ${total} reported failures.`,
          )}
        </small>
      )}
      {entries.length > 0 ? (
        <>
          <input
            type="search"
            className="w-full min-w-0 border border-solid border-grove-line bg-grove-dark px-2 py-1"
            aria-label={filterLabel}
            aria-describedby={shortenedNames ? nameHintId : undefined}
            placeholder={filterLabel}
            value={query}
            onChange={(event) => {
              setQuery(event.target.value);
              setSelected(undefined);
            }}
          />
          {shortenedNames && (
            <small id={nameHintId}>
              {tr(
                "長い名前は「…」で省略し、表示されている先頭と末尾を検索できます。",
                "Search the visible start or end of names shortened with an ellipsis.",
              )}
            </small>
          )}
          <output className="text-xs text-grove-dim">
            {matches.length === 0
              ? tr("一致する失敗テストがありません", "No failed tests match")
              : needle
                ? tr(`${matches.length} 件が一致`, `${matches.length} matching`)
                : tr(`${entries.length} 件`, `${entries.length} listed`)}
          </output>
          {matches.length > 0 && (
            <ul className="m-0 grid list-none gap-2 p-0">
              {matches.map(
                ({ failure: { name, nameEnding, location }, index }) => (
                  <li key={index} className="min-w-0 wrap-anywhere">
                    {location && testRunId ? (
                      <>
                        <button
                          type="button"
                          className="w-full items-start border border-solid border-grove-line bg-grove-dark text-left whitespace-normal"
                          aria-expanded={selected === index}
                          onClick={() =>
                            setSelected(selected === index ? undefined : index)
                          }
                        >
                          {selected === index ? (
                            <ChevronDown aria-hidden />
                          ) : (
                            <ChevronRight aria-hidden />
                          )}
                          <span className="grid min-w-0 gap-1">
                            <span>
                              {name}
                              {nameEnding && `…${nameEnding}`}
                            </span>
                            <small>
                              {tr(
                                "実行前の同じ行番号",
                                "Same line in the pre-run snapshot",
                              )}{" "}
                              ·{" "}
                              <code>
                                {location.path}:{location.line}
                              </code>
                            </small>
                          </span>
                        </button>
                        {selected === index && (
                          <div className="px-2 pb-1">
                            <SourceLine
                              session={session}
                              revision={revision}
                              location={location}
                              testRunId={testRunId}
                            />
                            <small>
                              {tr(
                                "実行中に元に戻された変更や Git の変換で生じた行のずれは検出できません。",
                                "Line shifts from reverted edits or Git filters cannot be detected.",
                              )}
                            </small>
                          </div>
                        )}
                      </>
                    ) : (
                      <div className="grid gap-1 px-2 py-1">
                        <span>
                          {name}
                          {nameEnding && `…${nameEnding}`}
                        </span>
                        <small>
                          {tr(
                            "宣言位置を取得できませんでした",
                            "Declaration location unavailable",
                          )}
                        </small>
                      </div>
                    )}
                  </li>
                ),
              )}
            </ul>
          )}
        </>
      ) : (
        !incomplete && (
          <small>
            {tr(
              "失敗したテストの名前を取得できませんでした。",
              "No failed test names were available.",
            )}
          </small>
        )
      )}
    </section>
  );
}
