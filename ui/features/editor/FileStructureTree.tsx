import type { editor, IPosition } from "monaco-editor/editor/editor.api.js";
import {
  type KeyboardEvent,
  type RefObject,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { ChevronDown, ChevronRight } from "../../shared/icons.ts";
import { tr } from "../../shared/ja.ts";
import { isCompositionKey } from "../settings/keyboard.ts";
import { editorAction } from "./editorStyles.ts";
import { filterStructureTree, type StructureSymbol } from "./structureTree.ts";
import {
  useStructureTree,
  type DocumentSymbolReader,
} from "./useStructureTree.ts";
import {
  STRUCTURE_ROW_HEIGHT_PX,
  useStructureViewport,
} from "./useStructureViewport.ts";

export const structureTreeLabel = tr("構造ツリー", "Structure tree");
const filterLabel = tr("名前で絞り込む", "Filter by name");
const noSymbols: readonly StructureSymbol[] = [];

type Row = {
  symbol: StructureSymbol;
  parent?: string;
  container: string;
  depth: number;
  indexInGroup: number;
  groupSize: number;
  expanded?: boolean;
  duplicateName: boolean;
};

const accessorKeyword: Partial<Record<string, string>> = {
  getter: "get",
  setter: "set",
};

function duplicateDetail(
  symbol: StructureSymbol,
  model: editor.ITextModel,
): string {
  const { lineNumber, column } = model.getPositionAt(symbol.offset);
  const access = accessorKeyword[symbol.kind];
  const qualifier = [symbol.isStatic ? "static" : undefined, access]
    .filter(Boolean)
    .join(" ");
  const location = `${lineNumber}:${column}`;
  return qualifier ? `${qualifier} · ${location}` : location;
}

function visibleRows(
  symbols: readonly StructureSymbol[],
  collapsed: ReadonlySet<string>,
) {
  const rows: Row[] = [];
  function append(
    siblings: readonly StructureSymbol[],
    parents: readonly StructureSymbol[],
  ) {
    const names = new Map<string, number>();
    for (const { name } of siblings)
      names.set(name, (names.get(name) ?? 0) + 1);
    const container = parents.map(({ name }) => name).join(" › ");
    const parent = parents.at(-1)?.id;
    siblings.forEach((symbol, index) => {
      const expanded = symbol.children.length
        ? !collapsed.has(symbol.id)
        : undefined;
      rows.push({
        symbol,
        parent,
        container,
        depth: parents.length,
        indexInGroup: index + 1,
        groupSize: siblings.length,
        expanded,
        duplicateName: (names.get(symbol.name) ?? 0) > 1,
      });
      if (expanded) append(symbol.children, [...parents, symbol]);
    });
  }
  append(symbols, []);
  return rows;
}

export function FileStructureTree({
  id,
  editorRef,
  triggerRef,
  openDefinition,
  readDocumentSymbols,
  close,
}: {
  id: string;
  editorRef: RefObject<editor.IStandaloneCodeEditor | null>;
  triggerRef: RefObject<HTMLButtonElement | null>;
  openDefinition: (position: IPosition, nameLength: number) => void;
  readDocumentSymbols?: DocumentSymbolReader;
  close: () => void;
}) {
  const labelId = useId();
  const panel = useRef<HTMLElement>(null);
  const field = useRef<HTMLInputElement>(null);
  const composing = useRef(false);
  const [retry, setRetry] = useState(0);
  const { state, cursorPath } = useStructureTree(
    editorRef,
    retry,
    readDocumentSymbols,
  );
  const [query, setQuery] = useState("");
  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(new Set());
  const [filteredCollapsed, setFilteredCollapsed] = useState<
    ReadonlySet<string>
  >(new Set());
  const [focused, setFocused] = useState<string>();

  const symbols = state.status === "ready" ? state.symbols : noSymbols;
  const filtering = query.trim() !== "";
  const expandedState = filtering ? filteredCollapsed : collapsed;
  const rows = useMemo(
    () => visibleRows(filterStructureTree(symbols, query), expandedState),
    [symbols, query, expandedState],
  );
  const rowIndices = useMemo(
    () => new Map(rows.map(({ symbol }, index) => [symbol.id, index])),
    [rows],
  );
  const current = cursorPath.findLast(({ id }) => rowIndices.has(id))?.id;
  const focusedIndex =
    (focused ? rowIndices.get(focused) : undefined) ??
    (current ? rowIndices.get(current) : undefined) ??
    0;
  const rowId = (index: number) => `${id}-item-${index}`;
  const currentIndex = current ? rowIndices.get(current) : undefined;
  const statusMessage = {
    loading: tr("宣言を読み込み中…", "Loading declarations…"),
    failed:
      (state.status === "failed" && state.message) ||
      tr("構造を取得できません。", "Couldn't load structure."),
    ready: symbols.length
      ? tr("一致する項目がありません。", "No matching items.")
      : tr("宣言がありません。", "No declarations."),
  }[state.status];
  const { tree, indices, reveal, setScrollTop } = useStructureViewport(
    rows.length,
    focusedIndex,
    currentIndex,
  );

  useLayoutEffect(() => {
    const region = panel.current;
    const pane = editorRef.current;
    if (document.activeElement === triggerRef.current) field.current?.focus();
    return () => {
      if (pane?.getModel() && region?.contains(document.activeElement))
        pane.focus();
    };
  }, [editorRef, triggerRef]);

  function updateQuery(value: string) {
    setQuery(value);
    setFilteredCollapsed(new Set());
    setFocused(undefined);
  }

  function toggle(row: Row) {
    setFocused(row.symbol.id);
    const update = filtering ? setFilteredCollapsed : setCollapsed;
    update((previous) => {
      const next = new Set(previous);
      if (row.expanded) next.add(row.symbol.id);
      else next.delete(row.symbol.id);
      return next;
    });
  }

  function jump(symbol: StructureSymbol) {
    const pane = editorRef.current;
    if (
      state.status !== "ready" ||
      !pane ||
      pane.getModel() !== state.model ||
      state.model.getVersionId() !== state.version
    )
      return;
    const position = state.model.getPositionAt(symbol.offset);
    openDefinition(position, symbol.previewLength);
  }

  function closeOnEscape(event: KeyboardEvent<HTMLElement>) {
    if (event.key !== "Escape") return false;
    event.stopPropagation();
    if (!composing.current && !isCompositionKey(event.nativeEvent)) {
      event.preventDefault();
      close();
    }
    return true;
  }

  function navigate(event: KeyboardEvent<HTMLDivElement>) {
    if (closeOnEscape(event)) return;
    const row = rows[focusedIndex];
    if (
      !row ||
      isCompositionKey(event.nativeEvent) ||
      event.altKey ||
      event.ctrlKey ||
      event.metaKey ||
      event.shiftKey
    )
      return;
    let next: number | undefined;
    switch (event.key) {
      case "ArrowUp":
        next = Math.max(0, focusedIndex - 1);
        break;
      case "ArrowDown":
        next = Math.min(rows.length - 1, focusedIndex + 1);
        break;
      case "Home":
        next = 0;
        break;
      case "End":
        next = rows.length - 1;
        break;
      case "ArrowRight":
        if (row.expanded === false) toggle(row);
        if (row.expanded === true) next = focusedIndex + 1;
        break;
      case "ArrowLeft":
        if (row.expanded) toggle(row);
        else if (row.parent) next = rowIndices.get(row.parent);
        break;
      case "Enter":
        jump(row.symbol);
        break;
      default:
        return;
    }
    event.preventDefault();
    if (next !== undefined) setFocused(rows[next].symbol.id);
  }

  return (
    <section
      id={id}
      ref={panel}
      aria-labelledby={labelId}
      className="flex h-[44%] max-h-[216px] min-w-0 shrink-0 flex-col overflow-auto border-b border-grove-line bg-grove-panel @min-[640px]/buffer:h-full @min-[640px]/buffer:max-h-none @min-[640px]/buffer:w-[220px] @min-[640px]/buffer:border-b-0 @min-[640px]/buffer:border-l"
    >
      <div className="flex flex-none items-center justify-between gap-2 px-2 py-1">
        <h2
          id={labelId}
          className="m-0 truncate text-[13px] leading-5 font-semibold text-[#d7dfdb]"
        >
          {structureTreeLabel}
        </h2>
        <button
          className={editorAction}
          type="button"
          onClick={close}
          onKeyDown={closeOnEscape}
        >
          {tr("閉じる", "Close")}
        </button>
      </div>
      <input
        className="mx-2 mb-1 min-w-0 shrink-0 border border-grove-line bg-grove-dark px-2 py-1 text-[#d7dfdb]"
        type="search"
        ref={field}
        aria-label={filterLabel}
        placeholder={filterLabel}
        onCompositionStart={() => {
          composing.current = true;
        }}
        onCompositionEnd={(event) => {
          composing.current = false;
          updateQuery(event.currentTarget.value);
        }}
        onChange={(event) => {
          if (!composing.current) updateQuery(event.currentTarget.value);
        }}
        onKeyDown={(event) => {
          if (closeOnEscape(event)) return;
          if (
            event.key !== "ArrowDown" ||
            composing.current ||
            isCompositionKey(event.nativeEvent) ||
            !rows.length
          )
            return;
          event.preventDefault();
          tree.current?.focus();
        }}
      />
      <div
        role="tree"
        aria-labelledby={labelId}
        ref={tree}
        aria-busy={state.status === "loading"}
        tabIndex={rows.length ? 0 : -1}
        aria-activedescendant={rows.length ? rowId(focusedIndex) : undefined}
        className="group/structure min-h-0 flex-1 overflow-auto px-1 pb-1 focus-visible:outline-none"
        onKeyDown={navigate}
        onScroll={(event) => setScrollTop(event.currentTarget.scrollTop)}
        onFocus={(event) => {
          if (event.target === event.currentTarget && rows.length)
            reveal(focusedIndex);
        }}
      >
        <div
          role="presentation"
          className="relative"
          style={{ height: rows.length * STRUCTURE_ROW_HEIGHT_PX }}
        >
          {indices.map((index) => {
            const row = rows[index];
            const { symbol } = row;
            const detail =
              row.duplicateName && state.status === "ready"
                ? duplicateDetail(symbol, state.model)
                : undefined;
            return (
              <button
                className="absolute inset-x-0 flex items-center gap-1 rounded pl-0 pr-1 text-left text-[#d7dfdb] hover:bg-grove-sel aria-[current=location]:bg-[#1e372c] aria-[current=location]:text-[#c2f1d8] group-focus-visible/structure:data-[active=true]:outline group-focus-visible/structure:data-[active=true]:-outline-offset-1 group-focus-visible/structure:data-[active=true]:outline-grove-green"
                type="button"
                key={symbol.id}
                id={rowId(index)}
                role="treeitem"
                tabIndex={-1}
                title={[row.container, symbol.name, detail]
                  .filter(Boolean)
                  .join(" › ")}
                aria-label={detail ? `${symbol.name} ${detail}` : symbol.name}
                aria-level={row.depth + 1}
                aria-posinset={row.indexInGroup}
                aria-setsize={row.groupSize}
                aria-expanded={row.expanded}
                aria-current={symbol.id === current ? "location" : undefined}
                data-active={index === focusedIndex || undefined}
                style={{
                  height: STRUCTURE_ROW_HEIGHT_PX,
                  top: index * STRUCTURE_ROW_HEIGHT_PX,
                  paddingInlineStart: Math.min(row.depth, 10) * 12,
                }}
                onClick={(event) => {
                  if (
                    row.expanded !== undefined &&
                    event.target instanceof Element &&
                    event.target.closest("[data-structure-disclosure]")
                  ) {
                    tree.current?.focus();
                    toggle(row);
                  } else {
                    setFocused(symbol.id);
                    jump(symbol);
                  }
                }}
              >
                <span
                  aria-hidden="true"
                  data-structure-disclosure={
                    row.expanded !== undefined || undefined
                  }
                  className="grid h-full w-6 shrink-0 place-items-center"
                >
                  {row.expanded === true && <ChevronDown />}
                  {row.expanded === false && <ChevronRight />}
                </span>
                <span className="min-w-0 flex-1 truncate">{symbol.name}</span>
                {detail && (
                  <span aria-hidden="true" className="shrink-0 text-grove-dim">
                    {detail}
                  </span>
                )}
              </button>
            );
          })}
        </div>
      </div>
      {state.status === "ready" && state.jsxLimited && (
        <output className="shrink-0 px-2 pb-2">
          {tr(
            "JSX の構造が表示上限を超えました。",
            "The JSX structure exceeds display limits.",
          )}
        </output>
      )}
      {!rows.length && (
        <div className="shrink-0 px-2 pb-2">
          <output className="block">{statusMessage}</output>
          {state.status === "failed" && (
            <button
              className={editorAction}
              type="button"
              onKeyDown={closeOnEscape}
              onClick={() => {
                field.current?.focus();
                setRetry((attempt) => attempt + 1);
              }}
            >
              {tr("再試行", "Retry")}
            </button>
          )}
        </div>
      )}
    </section>
  );
}
