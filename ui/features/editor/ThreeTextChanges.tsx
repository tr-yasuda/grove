import { useMemo, useState } from "react";
import { tr } from "../../shared/ja.ts";
import type { LineRange, ThreeTextDiff } from "./threeTextDiff.ts";

const panes = [0, 1, 2] as const;

function sameExcerpt(
  left: readonly string[],
  leftRange: LineRange,
  right: readonly string[],
  rightRange: LineRange,
) {
  const lineCount = leftRange.end - leftRange.start;
  if (lineCount !== rightRange.end - rightRange.start) return false;
  for (let offset = 0; offset < lineCount; offset++) {
    if (left[leftRange.start + offset] !== right[rightRange.start + offset])
      return false;
  }
  return true;
}

function firstDifferenceContext(texts: string[]) {
  const [base, first, second] = texts;
  const limit = Math.min(base.length, first.length, second.length);
  let shared = 0;
  while (
    shared < limit &&
    base[shared] === first[shared] &&
    base[shared] === second[shared]
  )
    shared++;
  if (shared < 80 || (base === first && base === second)) return 0;
  // 前後の文脈を読める位置から表示し、サロゲートペアの途中では開始しない。
  const start = shared - 24;
  const code = base.charCodeAt(start - 1);
  return code >= 0xd800 && code <= 0xdbff ? start - 1 : start;
}

export function ThreeTextChanges({
  result,
  labels,
}: {
  result: ThreeTextDiff;
  labels: readonly [string, string, string];
}) {
  const [selectedChange, setSelectedChange] = useState(0);
  const [changeNumber, setChangeNumber] = useState("1");
  const [showSpaces, setShowSpaces] = useState(false);
  const [nearDifference, setNearDifference] = useState(false);
  function showChange(index: number) {
    setNearDifference(false);
    setSelectedChange(index);
    setChangeNumber(String(index + 1));
  }
  const { changes, lines } = result;
  const lastChange = changes.length - 1;
  const changeIndex = Math.min(selectedChange, lastChange);
  const change = changes[changeIndex];

  const agreement = useMemo(() => {
    if (!change) return;
    const [base, first, second] = change.ranges;
    return {
      context: change.ranges.every(({ start, end }) => start < end)
        ? firstDifferenceContext(
            panes.map((pane) => lines[pane][change.ranges[pane].start]),
          )
        : 0,
      candidatesMatch: sameExcerpt(lines[1], first, lines[2], second),
      matchesBase: [
        true,
        sameExcerpt(lines[0], base, lines[1], first),
        sameExcerpt(lines[0], base, lines[2], second),
      ],
    };
  }, [change, lines]);

  if (!change || !agreement)
    return (
      <output>
        {tr("3件の本文は同じです。", "All three texts are identical.")}
      </output>
    );

  return (
    <div className="@container flex min-h-0 min-w-0 flex-col gap-2">
      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          className="aria-disabled:opacity-50"
          aria-disabled={changeIndex === 0}
          onClick={() => {
            if (changeIndex > 0) showChange(changeIndex - 1);
          }}
        >
          {tr("前の変更", "Previous change")}
        </button>
        <output className="text-grove-dim">
          {tr(
            `変更 ${changeIndex + 1} / ${changes.length}`,
            `Change ${changeIndex + 1} / ${changes.length}`,
          )}
        </output>
        <button
          type="button"
          className="aria-disabled:opacity-50"
          aria-disabled={changeIndex === lastChange}
          onClick={() => {
            if (changeIndex < lastChange) showChange(changeIndex + 1);
          }}
        >
          {tr("次の変更", "Next change")}
        </button>
        {changes.length > 1 && (
          <form
            className="flex items-center gap-1"
            onSubmit={(event) => {
              event.preventDefault();
              const number = Number(changeNumber);
              if (
                Number.isInteger(number) &&
                number > 0 &&
                number <= changes.length
              )
                showChange(number - 1);
            }}
          >
            <input
              type="number"
              name="change"
              min={1}
              max={changes.length}
              required
              value={changeNumber}
              onChange={(event) => setChangeNumber(event.currentTarget.value)}
              aria-label={tr("変更番号", "Change number")}
              className="w-24 rounded border border-grove-line bg-grove-dark px-2 py-1"
            />
            <button type="submit">{tr("移動", "Go")}</button>
          </form>
        )}
        {agreement.context > 0 && (
          <button
            type="button"
            onClick={() => setNearDifference(!nearDifference)}
          >
            {nearDifference
              ? tr("行頭に戻る", "Back to line start")
              : tr("最初に異なる文字へ移動", "Go to first differing character")}
          </button>
        )}
        <label className="flex items-center gap-1 text-xs">
          <input
            type="checkbox"
            checked={showSpaces}
            onChange={(e) => setShowSpaces(e.currentTarget.checked)}
          />
          {tr("空白を表示", "Show whitespace")}
        </label>
      </div>
      {agreement.candidatesMatch && (
        <p className="m-0 text-xs text-grove-dim">
          {tr(
            "この区間では候補2件が同じです。",
            "The two candidates match in this change.",
          )}
        </p>
      )}
      <div
        key={changeIndex + "-" + nearDifference}
        className="grid min-h-0 items-start gap-2 overflow-auto @min-[42rem]:grid-cols-3"
      >
        {panes.map((pane) => {
          const { start, end } = change.ranges[pane];
          const label = labels[pane];
          const relationship =
            pane === 0
              ? tr("基準", "Baseline")
              : agreement.matchesBase[pane]
                ? tr("基準と同じ", "Matches baseline")
                : tr("基準と異なる", "Differs from baseline");
          return (
            <section
              key={pane}
              aria-label={label}
              className={
                pane !== 0 && !agreement.matchesBase[pane]
                  ? "min-w-0 rounded border border-grove-green bg-grove-sel/20"
                  : "min-w-0 rounded border border-grove-line"
              }
            >
              <header className="border-b border-grove-line px-2 py-1">
                <h3 className="m-0 wrap-anywhere text-xs">{label}</h3>
                <p className="m-0 text-xs text-grove-dim">{relationship}</p>
              </header>
              <Excerpt
                lines={lines[pane]}
                range={{ start, end }}
                showSpaces={showSpaces}
                initialOffset={nearDifference ? agreement.context : 0}
              />
            </section>
          );
        })}
      </div>
    </div>
  );
}

const excerptPageMaxLines = 48;
const excerptPageMaxUtf16Units = 8_192;

type ExcerptPosition = {
  line: number;
  offset: number;
  previous?: ExcerptPosition;
};

function Excerpt({
  lines,
  range,
  initialOffset,
  showSpaces,
}: {
  initialOffset: number;
  showSpaces: boolean;
  lines: readonly string[];
  range: LineRange;
}) {
  const [position, setPosition] = useState<ExcerptPosition>({
    line: range.start,
    offset: initialOffset,
  });
  if (range.start === range.end)
    return (
      <p className="m-0 p-2 text-xs text-grove-dim">
        <span className="block">
          {range.start === 0
            ? tr("先頭", "Start of text")
            : range.start === lines.length
              ? tr(
                  `末尾（${range.start} 行目の後）`,
                  `End of text (after line ${range.start})`,
                )
              : tr(`${range.start} 行目の後`, `After line ${range.start}`)}
        </span>
        <span>
          {tr("この区間に行はありません。", "No lines in this change.")}
        </span>
      </p>
    );

  let { line, offset } = position;
  let remaining = excerptPageMaxUtf16Units;
  const rows = [];
  while (
    line < range.end &&
    rows.length < excerptPageMaxLines &&
    remaining > 0
  ) {
    const source = lines[line];
    const hasNewline = source.endsWith("\n");
    const contentEnd = source.length - Number(hasNewline);
    let endOffset = Math.min(contentEnd, offset + remaining);
    if (endOffset < contentEnd) {
      // UTF-16 のサロゲートペアを別々のページに表示すると、両方に代替文字が現れる。
      const codeUnit = source.charCodeAt(endOffset - 1);
      if (codeUnit >= 0xd800 && codeUnit <= 0xdbff) endOffset--;
      if (endOffset === offset) break;
    }
    rows.push({
      lineNumber: line + 1,
      bom: line === 0 && offset === 0 && source.startsWith("\uFEFF"),
      text: source.slice(offset, endOffset),
      continued: offset > 0,
      continues: endOffset < contentEnd,
      missingNewline:
        line + 1 === lines.length && endOffset === contentEnd && !hasNewline,
    });
    remaining -= endOffset - offset;
    if (endOffset < contentEnd) {
      offset = endOffset;
      break;
    }
    line++;
    offset = 0;
  }
  const previous = position.previous;
  const hasNext = line < range.end;

  return (
    <>
      {(previous || hasNext) && (
        <div className="flex flex-wrap items-center gap-2 border-b border-grove-line px-2 py-1 text-xs">
          <button
            type="button"
            className="aria-disabled:opacity-50"
            aria-disabled={!previous}
            onClick={() => {
              if (previous) setPosition(previous);
            }}
          >
            {tr("前の抜粋", "Previous excerpt")}
          </button>
          <button
            type="button"
            className="aria-disabled:opacity-50"
            aria-disabled={!hasNext}
            onClick={() => {
              if (hasNext) setPosition({ line, offset, previous: position });
            }}
          >
            {tr("次の抜粋", "Next excerpt")}
          </button>
          <span aria-live="polite" className="text-grove-dim">
            {tr(
              `行 ${rows[0].lineNumber}–${rows[rows.length - 1].lineNumber}`,
              `Lines ${rows[0].lineNumber}–${rows[rows.length - 1].lineNumber}`,
            )}
          </span>
        </div>
      )}
      <section
        key={`${position.line}:${position.offset}`}
        aria-label={tr("抜粋の本文", "Excerpt text")}
        // oxlint-disable-next-line jsx-a11y/no-noninteractive-tabindex -- Tab must reach the scroll region so PageDown can reveal the rest of the excerpt.
        tabIndex={0}
        className="max-h-56 overflow-auto p-2 font-mono text-xs"
      >
        {rows.map(
          ({ lineNumber, text, bom, continued, continues, missingNewline }) => (
            <div key={lineNumber} className="flex gap-3">
              <span className="w-10 shrink-0 text-right text-grove-dim">
                {lineNumber}
              </span>
              <div className="min-w-0">
                {continued && (
                  <div className="text-grove-dim">
                    {tr("行の続き", "Continued line")}
                  </div>
                )}
                {text ? (
                  <code className="whitespace-pre-wrap wrap-anywhere">
                    {bom && (
                      <span className="mr-1 rounded bg-grove-sel px-1 text-xs">
                        BOM
                      </span>
                    )}
                    {showSpaces
                      ? text
                          .slice(bom ? 1 : 0)
                          .replaceAll(" ", "·")
                          .replaceAll("\t", "→")
                          .replaceAll("\uFEFF", "⟨U+FEFF⟩")
                      : text.slice(bom ? 1 : 0)}
                  </code>
                ) : (
                  <span className="text-grove-dim">
                    {tr("空行", "Blank line")}
                  </span>
                )}
                {continues && (
                  <div className="text-grove-dim">
                    {tr("次の抜粋へ続く", "Continued in the next excerpt")}
                  </div>
                )}
                {missingNewline && (
                  <div className="text-grove-dim">
                    {tr("末尾改行なし", "No final newline")}
                  </div>
                )}
              </div>
            </div>
          ),
        )}
      </section>
    </>
  );
}
