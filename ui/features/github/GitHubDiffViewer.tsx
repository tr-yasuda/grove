import { useState } from "react";
import { tr } from "../../shared/ja.ts";
import {
  selectGitHubLines,
  type DiffFile,
  type DiffSide,
  type GitHubDiffSelection,
} from "./diff.ts";

const sides = ["LEFT", "RIGHT"] as const;

export function GitHubDiffViewer({
  files,
  selection,
  onSelect,
}: {
  files: DiffFile[];
  selection?: GitHubDiffSelection;
  onSelect: (selection: GitHubDiffSelection | undefined) => void;
}) {
  const [index, setIndex] = useState(0);
  const [rangeStart, setRangeStart] = useState<{
    side: DiffSide;
    line: number;
  }>();
  const file = files[index] ?? files[0];
  if (!file) return null;

  function choose(side: DiffSide, line: number) {
    const start =
      selection && rangeStart?.side === side ? rangeStart.line : line;
    if (!file) return;
    const selected = selectGitHubLines(file, side, start, line);
    if (selected && start !== line) {
      onSelect(selected);
      setRangeStart(undefined);
    } else {
      onSelect(selectGitHubLines(file, side, line, line));
      setRangeStart({ side, line });
    }
  }

  return (
    <section className="grid min-w-0 gap-2">
      <label className="grid min-w-0 gap-1">
        {tr("差分のファイル", "Diff file")}
        <select
          className="max-w-full rounded border border-grove-line bg-grove-dark p-1"
          value={files[index] ? index : 0}
          onChange={(event) => {
            setIndex(Number(event.target.value));
            setRangeStart(undefined);
            onSelect(undefined);
          }}
        >
          {files.map(({ path }, fileIndex) => (
            <option key={fileIndex} value={fileIndex}>
              {path}
            </option>
          ))}
        </select>
      </label>
      <p className="m-0 text-grove-dim">
        {tr(
          "1 行を選ぶか、同じ側の行を続けて選んで範囲を指定します。",
          "Select one line, or select two lines on the same side for a range.",
        )}
      </p>
      {selection && (
        <div className="flex flex-wrap items-center gap-2">
          <output className="break-all">
            {selection.path}:
            {selection.startLine ? `${selection.startLine}–` : ""}
            {selection.line} ({selection.side})
          </output>
          <button
            type="button"
            onClick={() => {
              setRangeStart(undefined);
              onSelect(undefined);
            }}
          >
            {tr("行の選択を解除", "Clear line selection")}
          </button>
        </div>
      )}
      <div className="max-h-80 overflow-auto rounded border border-grove-line bg-grove-dark font-mono text-xs">
        <table className="w-full border-collapse text-left">
          <thead className="sticky top-0 bg-grove-panel">
            <tr>
              <th className="px-2 whitespace-nowrap">
                {tr("変更前", "Before")}
              </th>
              <th className="px-2 whitespace-nowrap">
                {tr("変更後", "After")}
              </th>
              <th className="px-2">{tr("内容", "Content")}</th>
            </tr>
          </thead>
          {file.hunks.map(({ header, lines }, hunkIndex) => (
            <tbody key={hunkIndex}>
              <tr>
                <th
                  className="bg-grove-panel px-2 py-1 text-grove-dim"
                  colSpan={3}
                >
                  {header}
                </th>
              </tr>
              {lines.map((line, lineIndex) => (
                <tr
                  key={lineIndex}
                  className={
                    line.marker === "+"
                      ? "bg-emerald-900/25"
                      : line.marker === "-"
                        ? "bg-red-900/25"
                        : ""
                  }
                >
                  {sides.map((side) => {
                    const number = line[side];
                    const pressed =
                      number !== undefined &&
                      selection?.path === file.path &&
                      selection.side === side &&
                      number >= (selection.startLine ?? selection.line) &&
                      number <= selection.line;
                    return (
                      <td key={side} className="w-px align-top">
                        {number !== undefined &&
                          (side === "LEFT" && line.marker !== "-" ? (
                            <span className="block px-2 text-right">
                              {number}
                            </span>
                          ) : (
                            <button
                              type="button"
                              className={
                                pressed
                                  ? "selected ml-auto rounded px-2 py-0 text-right"
                                  : "ml-auto rounded px-2 py-0 text-right"
                              }
                              aria-label={`${side === "LEFT" ? tr("変更前", "Before") : tr("変更後", "After")} ${number}`}
                              aria-pressed={pressed}
                              onClick={() => choose(side, number)}
                            >
                              {number}
                            </button>
                          ))}
                      </td>
                    );
                  })}
                  <td className="px-2 align-top whitespace-pre-wrap break-all">
                    <code>
                      {line.marker}
                      {line.text}
                    </code>
                  </td>
                </tr>
              ))}
            </tbody>
          ))}
        </table>
      </div>
    </section>
  );
}
