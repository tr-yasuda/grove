import { useState, useMemo } from "react";
import { tr } from "../../shared/ja.ts";
import {
  selectGitHubLines,
  type DiffFile,
  type DiffSide,
  type DiffHunk,
  type GitHubDiffSelection,
} from "./diff.ts";

const sides = ["LEFT", "RIGHT"] as const;

// Limit DOM rows even when a generated file consists of a single hunk.
const rowsPerPage = 100;
function diffPages(file: DiffFile | undefined) {
  const pages: DiffHunk[][] = [];
  let used = 0;
  for (const { header, lines } of file?.hunks ?? []) {
    for (let offset = 0; offset < lines.length;) {
      if (!used) pages.push([]);
      const chunk = lines.slice(offset, offset + rowsPerPage - used);
      pages[pages.length - 1].push({ header, lines: chunk });
      offset += chunk.length;
      used = (used + chunk.length) % rowsPerPage;
    }
  }
  return pages;
}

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
  const pages = useMemo(() => diffPages(file), [file]);
  const [page, setPage] = useState(0);
  const [focused, setFocused] = useState(0);
  const hunks = pages[page] ?? pages[0] ?? [];
  const rows = hunks.flatMap((hunk) => hunk.lines);
  if (!file) return null;

  function changePage(next: number) {
    setPage(next);
    setFocused(0);
  }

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
            changePage(0);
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
          "上下キーで移動し、Enter で行を選べます。同じ側の2行を選ぶと範囲になります。",
          "Use Up and Down to move and Enter to select. Select two lines on the same side for a range.",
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
      {pages.length > 1 && (
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            disabled={!page}
            onClick={() => changePage(page - 1)}
          >
            {tr("前の差分", "Previous diff page")}
          </button>
          <span aria-live="polite">
            {page + 1} / {pages.length}
          </span>
          <button
            type="button"
            disabled={page + 1 >= pages.length}
            onClick={() => changePage(page + 1)}
          >
            {tr("次の差分", "Next diff page")}
          </button>
        </div>
      )}
      <div
        key={index + "-" + page}
        className="max-h-80 overflow-auto rounded border border-grove-line bg-grove-dark font-mono text-xs"
      >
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
          {hunks.map(({ header, lines }, hunkIndex) => (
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
                              tabIndex={rows[focused] === line ? 0 : -1}
                              onFocus={() => setFocused(rows.indexOf(line))}
                              onKeyDown={(event) => {
                                const offset =
                                  event.key === "ArrowDown"
                                    ? 1
                                    : event.key === "ArrowUp"
                                      ? -1
                                      : 0;
                                if (!offset || event.nativeEvent.isComposing)
                                  return;
                                event.preventDefault();
                                const buttons = event.currentTarget
                                  .closest("table")
                                  ?.querySelectorAll("button");
                                buttons?.[rows.indexOf(line) + offset]?.focus();
                              }}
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
