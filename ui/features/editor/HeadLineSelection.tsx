import { useCallback, useLayoutEffect, useMemo, useRef, useState } from "react";
import { tr } from "../../shared/ja.ts";

import { isCompositionKey } from "../settings/keyboard.ts";

function lineAt(text: string, offset: number) {
  let line = 1;
  for (let i = 0; i < offset; i++) if (text.charCodeAt(i) === 10) line++;
  return line;
}

function selectedRows(source: string, start: number, end: number) {
  const text = source.replace(/\r\n?/g, "\n");
  let begin = 0;
  for (let line = 1; line < start; line++)
    begin = text.indexOf("\n", begin) + 1;
  let after = begin;
  for (let line = start; line <= end; line++) {
    after = text.indexOf("\n", after);
    if (after < 0) return text.slice(begin);
    after++;
  }
  return text.slice(begin, after - 1);
}

export function HeadLineSelection({
  source,
  start,
  end,
  head,
  onSelect,
}: {
  source: string;
  start: number;
  end: number;
  head: string;
  onSelect: (start: number, end: number) => void;
}) {
  const preview = useRef<HTMLTextAreaElement>(null);
  const excerpt = useMemo(
    () => selectedRows(source, start, end),
    [source, start, end],
  );
  const [query, setQuery] = useState("");
  const [range, setRange] = useState<{ first: number; last: number }>();
  const padded = useMemo(
    () => "\n" + head + (head.endsWith("\n") ? "" : "\n"),
    [head],
  );
  const needle = query || "\n" + excerpt + "\n";
  const haystack = query ? head : padded;
  const first = haystack.indexOf(needle);
  const multiple = first >= 0 && haystack.indexOf(needle, first + 1) >= 0;

  const search = useRef<HTMLInputElement>(null);
  const selectMatch = useCallback(
    (offset: number, length: number) => {
      const field = preview.current;
      if (!field || offset < 0) return;
      const line = lineAt(head, offset);
      const last = offset + Math.max(length, 1);
      field.focus();
      field.setSelectionRange(offset, last);
      field.scrollTop =
        Math.max(0, line - 3) * parseFloat(getComputedStyle(field).lineHeight);
      setRange({ first: line, last: lineAt(head, last - 1) });
    },
    [head],
  );
  useLayoutEffect(() => {
    const initial = padded.indexOf("\n" + excerpt + "\n");
    if (initial < 0) search.current?.focus();
    else selectMatch(initial, excerpt.length);
  }, [padded, excerpt, selectMatch]);
  return (
    <div className="grid min-w-0 gap-2 text-xs">
      <p className="m-0">
        {tr(
          "編集中の本文が HEAD と異なります。元の選択行と照らし合わせ、HEAD の本文から調べる行を選んでください。",
          "The editor differs from HEAD. Compare your original lines and select the lines to inspect in HEAD.",
        )}
      </p>
      <pre className="m-0 max-h-24 overflow-auto rounded bg-[#17261e] p-2">
        {excerpt}
      </pre>
      <div className="flex flex-wrap items-center gap-2">
        <input
          ref={search}
          type="search"
          value={query}
          aria-label={tr("HEAD の本文を検索", "Search HEAD")}
          placeholder={tr("HEAD の本文を検索", "Search HEAD")}
          onChange={(event) => {
            setRange(undefined);
            setQuery(event.currentTarget.value);
          }}
          onKeyDown={(event) => {
            if (event.key === "Enter" && !isCompositionKey(event.nativeEvent))
              selectMatch(first, (query || excerpt).length);
          }}
        />
        <button
          type="button"
          disabled={first < 0}
          onClick={() => {
            const next = haystack.indexOf(
              needle,
              range ? (preview.current?.selectionStart ?? -1) + 1 : 0,
            );
            selectMatch(next < 0 ? first : next, (query || excerpt).length);
          }}
        >
          {tr("次の一致", "Next match")}
        </button>
        {multiple && (
          <span>
            {tr(
              "一致する箇所が複数あります。前後の行を確認してください。",
              "Multiple matches. Check the surrounding lines.",
            )}
          </span>
        )}
        {first < 0 && (
          <span>{tr("一致する箇所はありません。", "No matches.")}</span>
        )}
      </div>
      <textarea
        ref={preview}
        aria-label={tr("HEAD の本文", "HEAD source")}
        readOnly
        value={head}
        wrap="off"
        rows={10}
        className="w-full min-w-0 rounded border border-grove-line bg-[#101613] p-2 font-mono text-xs leading-5"
        onSelect={(event) => {
          const { selectionStart: a, selectionEnd: b } = event.currentTarget;
          setRange(
            !head || (a === head.length && head.endsWith("\n"))
              ? undefined
              : {
                  first: lineAt(head, a),
                  last: lineAt(head, Math.max(a, b - 1)),
                },
          );
        }}
      />
      <div className="flex flex-wrap items-center justify-between gap-2">
        <output>
          {range &&
            tr("HEAD の行", "HEAD lines") +
              " " +
              range.first +
              "–" +
              range.last}
        </output>
        <button
          type="button"
          disabled={!range}
          onClick={() => range && onSelect(range.first, range.last)}
        >
          {tr("選んだ行の履歴を表示", "Show history for these lines")}
        </button>
      </div>
    </div>
  );
}
