import { useMemo, useState } from "react";
import { tr } from "../../shared/ja.ts";
import { editorAction, editorLocationRow } from "./editorStyles.ts";
import type { YamlAnchorIndex, YamlOccurrence } from "./yamlAnchors.ts";

type Props = {
  index: Extract<YamlAnchorIndex, { kind: "ready" }>;
  text: string;
  cursor: number;
  onJump: (target: YamlOccurrence) => void;
};
type RowKind = "definition" | "reference" | "unused" | "unresolved";
type Scope = "related" | "all" | RowKind;
type Row = { target: YamlOccurrence; kind: RowKind };

const ROWS_PER_PAGE = 40;
const DISPLAYED_INVALID_DOCUMENT_LIMIT = 8;
const EXCERPT_CONTEXT_UTF16 = 70;
const inputClass =
  "w-full max-w-none! min-w-0 rounded border border-grove-line bg-[#121514] px-2 py-1 text-inherit";

function atCursor(occurrence: YamlOccurrence, cursor: number) {
  return occurrence.start <= cursor && cursor <= occurrence.end;
}

function lineStarts(text: string) {
  return [
    0,
    ...Array.from(
      text.matchAll(/\r\n|\n|\r/g),
      (match) => match.index + match[0].length,
    ),
  ];
}

function rowLocation(text: string, starts: number[], target: YamlOccurrence) {
  let first = 0;
  let last = starts.length - 1;
  while (first < last) {
    const middle = Math.ceil((first + last) / 2);
    if (starts[middle]! <= target.start) first = middle;
    else last = middle - 1;
  }
  const lineStart = starts[first]!;
  const lineEnd = starts[first + 1] ?? text.length;
  const excerptStart = Math.max(
    lineStart,
    target.start - EXCERPT_CONTEXT_UTF16,
  );
  const excerptEnd = Math.min(
    lineEnd,
    target.start + 2 * EXCERPT_CONTEXT_UTF16,
  );
  return {
    position: `${first + 1}:${target.start - lineStart + 1}`,
    excerpt:
      (excerptStart > lineStart ? "…" : "") +
      text.slice(excerptStart, excerptEnd).trimEnd() +
      (excerptEnd < lineEnd ? "…" : ""),
  };
}

export function YamlAnchorList({ index, text, cursor, onJump }: Props) {
  const [selection, setSelection] = useState<Scope>();
  const [query, setQuery] = useState("");
  const [page, setPage] = useState(0);
  const starts = useMemo(() => lineStarts(text), [text]);

  const { all, related } = useMemo(() => {
    const rows: Row[] = [];
    const related: Row[] = [];
    for (const anchor of index.anchors) {
      const definition: Row = {
        target: anchor,
        kind: anchor.references.length ? "definition" : "unused",
      };
      const references = anchor.references.map((target): Row => ({
        target,
        kind: "reference",
      }));
      rows.push(definition, ...references);
      if (
        atCursor(anchor, cursor) ||
        references.some(({ target }) => atCursor(target, cursor))
      ) {
        related.push(
          definition,
          ...references.filter(({ target }) => !atCursor(target, cursor)),
        );
      }
    }
    for (const target of index.unresolved) {
      const row: Row = { target, kind: "unresolved" };
      rows.push(row);
      if (atCursor(target, cursor)) related.push(row);
    }
    return {
      all: rows.sort((left, right) => left.target.start - right.target.start),
      related,
    };
  }, [index, cursor]);

  const scope = selection ?? (related.length ? "related" : "all");
  const labels = {
    related: tr("カーソル位置の関連項目", "Related to the cursor"),
    all: tr("すべて", "All"),
    definition: tr("定義", "Definition"),
    reference: tr("参照", "Reference"),
    unused: tr("未使用", "Unused"),
    unresolved: tr("未解決", "Unresolved"),
  };
  const filter = query.trim().replace(/^[&*]/u, "").toLowerCase();
  const candidates = scope === "related" ? related : all;
  const matches = candidates.filter(
    ({ kind, target }) =>
      (scope === "related" ||
        scope === "all" ||
        kind === scope ||
        (scope === "definition" && kind === "unused")) &&
      (!filter || target.name.toLowerCase().includes(filter)),
  );
  const lastPage = Math.max(0, Math.ceil(matches.length / ROWS_PER_PAGE) - 1);
  const visiblePage = Math.min(page, lastPage);
  const firstRow = visiblePage * ROWS_PER_PAGE;
  const endRow = Math.min(matches.length, firstRow + ROWS_PER_PAGE);
  const invalidDocuments = index.invalidDocuments
    .slice(0, DISPLAYED_INVALID_DOCUMENT_LIMIT)
    .join(", ");
  const moreInvalidDocuments =
    index.invalidDocuments.length - DISPLAYED_INVALID_DOCUMENT_LIMIT;
  const invalidDocumentList =
    invalidDocuments +
    (moreInvalidDocuments > 0
      ? tr(
          ` ほか ${moreInvalidDocuments} 件`,
          ` and ${moreInvalidDocuments} more`,
        )
      : "");

  return (
    <div className="min-w-0 space-y-2">
      <div className="grid min-w-0 grid-cols-1 gap-2 sm:grid-cols-2">
        <label className="grid min-w-0 gap-1">
          {tr("表示", "Show")}
          <select
            className={inputClass}
            value={scope}
            onChange={(event) => {
              setSelection(event.target.value as Scope);
              setPage(0);
            }}
          >
            {!!related.length && (
              <option value="related">{labels.related}</option>
            )}
            <option value="all">{labels.all}</option>
            <option value="definition">{tr("定義", "Definitions")}</option>
            <option value="reference">{tr("参照", "References")}</option>
            <option value="unused">{labels.unused}</option>
            <option value="unresolved">{labels.unresolved}</option>
          </select>
        </label>
        <label className="grid min-w-0 gap-1">
          {tr("アンカー名で絞り込む", "Filter by anchor name")}
          <input
            className={inputClass}
            type="search"
            value={query}
            onChange={(event) => {
              setQuery(event.target.value);
              setPage(0);
            }}
          />
        </label>
      </div>
      {!!index.invalidDocuments.length && (
        <output className="block wrap-anywhere text-[#ffcf9d]">
          {tr(
            `文書 ${invalidDocumentList} は解析できませんでした。これらの文書は一覧に含まれません。`,
            `Could not analyze documents ${invalidDocumentList} and omitted them from this list.`,
          )}
        </output>
      )}
      {scope === "unresolved" && (
        <p>
          {tr(
            "同じ文書内で、それより前に定義が見つからないエイリアスです。",
            "These aliases have no preceding definition in the same document.",
          )}
        </p>
      )}
      {matches.length ? (
        <ul
          key={JSON.stringify([scope, query, visiblePage])}
          className="m-0 max-h-[50vh] min-w-0 list-none divide-y divide-grove-line overflow-y-auto rounded border border-grove-line p-0"
        >
          {matches.slice(firstRow, endRow).map(({ target, kind }) => {
            const { position, excerpt } = rowLocation(text, starts, target);
            const sigil =
              kind === "reference" || kind === "unresolved" ? "*" : "&";
            const name =
              target.name.length > EXCERPT_CONTEXT_UTF16
                ? `${target.name.slice(0, EXCERPT_CONTEXT_UTF16)}…`
                : target.name;
            return (
              <li key={target.start}>
                <button
                  className={`${editorLocationRow} py-1.5!`}
                  type="button"
                  onClick={() => onJump(target)}
                >
                  <span
                    className={
                      kind === "unresolved"
                        ? "text-[#ffcf9d]"
                        : kind === "definition"
                          ? "text-[#80d6ad]"
                          : "text-[#b6c7be]"
                    }
                  >
                    {labels[kind]}
                  </span>{" "}
                  <code>
                    {sigil}
                    {name}
                  </code>{" "}
                  <span className="ml-2 inline-block text-xs text-[#a8b6ae]">
                    {tr(
                      `文書 ${target.document}`,
                      `Document ${target.document}`,
                    )}{" "}
                    · {position}
                  </span>
                  <code className="block text-[#a8b6ae]">{excerpt}</code>
                </button>
              </li>
            );
          })}
        </ul>
      ) : (
        <output className="block">
          {tr("表示できる項目がありません。", "No matching items.")}
        </output>
      )}
      {lastPage > 0 && (
        <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
          <button
            className={editorAction}
            type="button"
            disabled={visiblePage === 0}
            onClick={() => setPage(visiblePage - 1)}
          >
            {tr("前のページ", "Previous page")}
          </button>
          <output aria-live="polite">
            {tr(
              `${matches.length} 件中 ${firstRow + 1}–${endRow} 件`,
              `${firstRow + 1}–${endRow} of ${matches.length}`,
            )}
          </output>
          <button
            className={editorAction}
            type="button"
            disabled={visiblePage === lastPage}
            onClick={() => setPage(visiblePage + 1)}
          >
            {tr("次のページ", "Next page")}
          </button>
        </div>
      )}
    </div>
  );
}
