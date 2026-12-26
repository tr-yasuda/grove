import { useState } from "react";
import { tr } from "../../shared/ja.ts";
import { CoverageBranches } from "./CoverageBranches.tsx";
import type { JaCoCoFile } from "./jacoco.ts";
import type { LcovFile } from "./lcov.ts";

export function CoverageFileEntry({
  file,
  detailsGroup,
}: {
  file: LcovFile | JaCoCoFile;
  detailsGroup: string;
}) {
  const [expanded, setExpanded] = useState(false);
  const { path, lineCount, missedCount, missedRanges } = file;
  const jacoco = "groupPath" in file ? file : undefined;
  const groups = jacoco?.groupPath;
  const groupPosition = groups?.map(({ position }) => position).join(".");

  const label = (
    <>
      <code className="whitespace-pre-wrap">{path}</code>
      <span className="ml-2 inline-block text-xs text-grove-dim">
        {lineCount
          ? tr(
              `未実行 ${missedCount} / ${lineCount} 行`,
              `${missedCount} of ${lineCount} lines missed`,
            )
          : tr("行の計測記録なし", "No line data")}
      </span>
      {!!jacoco?.partialCount && (
        <span className="ml-2 inline-block text-xs text-grove-dim">
          {tr(
            `部分実行 ${jacoco.partialCount} 行`,
            `${jacoco.partialCount} partially covered`,
          )}
        </span>
      )}
      {!!groups?.length && (
        <span className="mt-1 flex flex-wrap items-center gap-1 text-xs">
          <span className="text-grove-dim">
            {tr(`グループ ${groupPosition}`, `Group ${groupPosition}`)}
          </span>
          {groups.map(({ name }, index) => (
            <span
              key={index}
              className="min-w-0 rounded-sm border border-grove-line px-1 whitespace-pre-wrap wrap-anywhere"
            >
              {name.trim() ? name : tr("名前のないグループ", "Unnamed group")}
            </span>
          ))}
        </span>
      )}
    </>
  );

  if (!(missedCount || jacoco?.partialCount || jacoco?.branches.length)) {
    return (
      <div className="border-t border-grove-line py-2 wrap-anywhere">
        {label}
      </div>
    );
  }

  const missedLines = expanded ? missedRanges.join(", ") : "";
  const partialLines = expanded ? jacoco?.partialRanges.join(", ") : "";
  return (
    <details
      name={detailsGroup}
      className="border-t border-grove-line"
      onToggle={(event) => setExpanded(event.currentTarget.open)}
    >
      <summary className="cursor-pointer py-2 wrap-anywhere">{label}</summary>
      {missedLines && (
        <p className="my-1 max-h-40 overflow-auto pb-1 wrap-anywhere">
          {tr(`未実行の行 ${missedLines}`, `Uncovered lines: ${missedLines}`)}
        </p>
      )}
      {partialLines && (
        <p className="my-1 max-h-40 overflow-auto pb-1 wrap-anywhere">
          {tr(
            `部分実行の行 ${partialLines}`,
            `Partially covered lines: ${partialLines}`,
          )}
        </p>
      )}
      {expanded && !!jacoco?.branches.length && (
        <CoverageBranches lines={jacoco.branches} />
      )}
    </details>
  );
}
