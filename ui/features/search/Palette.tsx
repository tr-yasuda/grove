import { sessionContexts } from "../sessions/sessionContext.ts";
import { useEffect, useEffectEvent, useMemo, useRef, useState } from "react";
import type { Session } from "../../../src/store.ts";
import type { Meta } from "../../shared/bridge.ts";
import { CornerDownLeft, Search } from "../../shared/icons.ts";
import { ja, tr } from "../../shared/ja.ts";
import type { Result } from "./search.ts";
import {
  type Action,
  type shortcuts,
  isCompositionKey,
} from "../settings/keyboard.ts";
import { usePaletteSearch } from "./usePaletteSearch.ts";
const PAGE_STEP = 8;
// Keep scroll geometry stable while only mounting the first screenful.
// Any scroll, resize or keyboard navigation expands the bounded result set.
const RESULT_HEIGHT_PX = 34;
const LIST_HEIGHT_VH = 58;
const OVERSCAN_ROWS = 2;
export function Palette({
  sessions,
  meta,
  select,
  commands,
  plugins,
  pluginTitle,
  openWorktreeSearch,
  openTodos,
  bindings,
}: {
  sessions: Session[];
  meta?: Meta;
  select: (result: Result) => void;
  commands: boolean;
  bindings: typeof shortcuts;
  plugins?: Result[];
  pluginTitle?: (id: string) => string | undefined;
  openWorktreeSearch?: () => void;
  openTodos?: () => void;
}) {
  const {
    results,
    scrollKey,
    selectedIndex,
    setSelectedIndex,
    pending,
    failure,
    searchInput,
    isCurrent,
    queryChanged,
  } = usePaletteSearch({ sessions, meta, commands, plugins, bindings });
  const hasScrolled = useRef(false);
  const keyboardSelection = useRef(false);
  const stopFollowing = () => {
    keyboardSelection.current = false;
  };
  const [navigation, setNavigation] = useState(0);
  const revealSelection = useEffectEvent(() => {
    if (selectedIndex === 0 && !hasScrolled.current) return;
    document
      .getElementById("result-" + selectedIndex)
      ?.scrollIntoView({ block: "nearest" });
  });
  const [expanded, setExpanded] = useState(false);
  useEffect(() => {
    const expand = () => setExpanded(true);
    window.addEventListener("resize", expand);
    return () => window.removeEventListener("resize", expand);
  }, []);
  const visibleCount =
    expanded || selectedIndex > 0
      ? results.length
      : Math.min(
          results.length,
          Math.ceil(
            (window.innerHeight * LIST_HEIGHT_VH) / 100 / RESULT_HEIGHT_PX,
          ) + OVERSCAN_ROWS,
        );
  // Pending state changes on input. Keep the existing options mounted and
  // suppress activation until the worker publishes the matching query.
  const contexts = useMemo(() => sessionContexts(sessions), [sessions]);
  const historyLabels = useMemo(
    () =>
      new Map(
        sessions.map((session) => [
          session.id,
          [contexts.get(session.id), session.name].filter(Boolean).join(" · "),
        ]),
      ),
    [sessions, contexts],
  );
  const options = useMemo(
    () =>
      results.slice(0, visibleCount).map((result, resultIndex) => (
        <button
          type="button"
          // oxlint-disable-next-line jsx-a11y/prefer-tag-over-role -- Rich results need keyboard-managed selection and a file icon.
          role="option"
          aria-setsize={results.length}
          aria-posinset={resultIndex + 1}
          style={{ height: RESULT_HEIGHT_PX }}
          aria-selected={resultIndex === selectedIndex}
          tabIndex={-1}
          key={result.type + (result.seq ?? result.id ?? result.label)}
          id={`result-${resultIndex}`}
          className={resultIndex === selectedIndex ? "selected" : ""}
          onMouseDown={(mouseEvent) => mouseEvent.preventDefault()}
          onClick={() => {
            select(result);
          }}
          title={
            result.type === "Plugin" && result.id
              ? (pluginTitle?.(result.id) ?? result.label)
              : (result.alias ?? result.label)
          }
        >
          <small>{ja(result.type)}</small>
          <span className="ellipsis">{result.alias ?? result.label}</span>
          {result.type === "Session" &&
            result.id &&
            contexts.has(result.id) && (
              <small
                className="ellipsis ml-auto max-w-1/2"
                title={contexts.get(result.id)}
              >
                {contexts.get(result.id)}
              </small>
            )}
          {result.type === "History" && result.id && (
            <small
              className="ellipsis ml-auto max-w-1/2"
              title={historyLabels.get(result.id)}
            >
              {historyLabels.get(result.id)}
            </small>
          )}
          {result.type === "Command" && bindings[result.label as Action] && (
            <kbd>{bindings[result.label as Action]}</kbd>
          )}
          {resultIndex === selectedIndex && (
            <CornerDownLeft aria-hidden="true" />
          )}
        </button>
      )),
    [
      contexts,
      results,
      historyLabels,
      pluginTitle,
      selectedIndex,
      select,
      bindings,
      visibleCount,
    ],
  );
  const title = ja(commands ? "Commands" : "Search everywhere");
  // Keep a keyboard selection visible as the filtered list changes. An
  // explicit scroll gesture takes precedence until the next navigation key.
  const lastReveal = useRef({ navigation, scrollKey });
  useEffect(() => {
    const last = lastReveal.current;
    if (
      keyboardSelection.current ||
      navigation !== last.navigation ||
      scrollKey !== last.scrollKey
    )
      revealSelection();
    lastReveal.current = { navigation, scrollKey };
  }, [navigation, scrollKey, selectedIndex]);
  return (
    <section className="palette" aria-label={title}>
      <div className={commands ? "bar" : "bar max-[540px]:flex-wrap"}>
        <Search aria-hidden="true" />
        <input
          className={commands ? "min-w-0" : "min-w-0 max-[540px]:min-w-[80%]"}
          role="combobox"
          aria-expanded="true"
          aria-autocomplete="list"
          aria-label={title}
          aria-controls="grove-results"
          aria-activedescendant={
            results[selectedIndex] ? `result-${selectedIndex}` : undefined
          }
          autoComplete="off"
          spellCheck={false}
          data-testid="search"
          ref={searchInput}
          placeholder={
            commands
              ? tr("コマンドを検索", "Find a command")
              : tr(
                  "セッション、ファイル、履歴、ブランチを検索…",
                  "Search sessions, files, history, branches…",
                )
          }
          onChange={() => {
            stopFollowing();
            queryChanged();
          }}
          onKeyDown={(keyEvent) => {
            if (isCompositionKey(keyEvent.nativeEvent)) return;
            if (
              keyEvent.key === "Enter" &&
              isCurrent() &&
              results[selectedIndex]
            ) {
              keyEvent.preventDefault();
              select(results[selectedIndex]);
              return;
            }
            if (!results.length) return;
            const lastIndex = results.length - 1;
            const indexByKey: Record<string, number> = {
              ArrowDown: selectedIndex === lastIndex ? 0 : selectedIndex + 1,
              ArrowUp: selectedIndex === 0 ? lastIndex : selectedIndex - 1,
              PageDown: Math.min(lastIndex, selectedIndex + PAGE_STEP),
              PageUp: Math.max(0, selectedIndex - PAGE_STEP),
            };
            if (keyEvent.ctrlKey || keyEvent.metaKey) {
              indexByKey.Home = 0;
              indexByKey.End = lastIndex;
            }
            const nextIndex = indexByKey[keyEvent.key];
            if (typeof nextIndex === "number") {
              keyEvent.preventDefault();
              keyboardSelection.current = true;
              setSelectedIndex(nextIndex);
              setNavigation((value) => value + 1);
            }
          }}
        />
        {!commands && openWorktreeSearch && (
          <button
            type="button"
            className="shrink-0"
            onClick={openWorktreeSearch}
          >
            {ja("Find in worktree")}
          </button>
        )}
        {!commands && openTodos && (
          <button type="button" className="shrink-0" onClick={openTodos}>
            {ja("TODO & FIXME")}
          </button>
        )}
      </div>
      <div
        className="results"
        style={{ maxHeight: `${LIST_HEIGHT_VH}vh` }}
        onWheel={stopFollowing}
        onPointerDown={stopFollowing}
        onTouchStart={stopFollowing}
        onScroll={() => {
          hasScrolled.current = true;
          setExpanded(true);
        }}
        id="grove-results"
        // oxlint-disable-next-line jsx-a11y/prefer-tag-over-role -- A native select cannot virtualize the scrolling result list.
        role="listbox"
        aria-label={tr("検索結果", "Results")}
        aria-busy={pending}
        onClickCapture={(event) => {
          if (!isCurrent()) event.stopPropagation();
        }}
      >
        {options}
        {results.length > visibleCount && (
          <div
            aria-hidden="true"
            style={{
              height: (results.length - visibleCount) * RESULT_HEIGHT_PX,
            }}
          />
        )}
      </div>
      {failure && (
        <div className="hint" role="alert">
          {failure}
        </div>
      )}
      {!results.length && !failure && (
        <output className="hint block">
          {pending
            ? tr("検索中…", "Searching…")
            : tr("一致する項目がありません", "No matches")}
        </output>
      )}
    </section>
  );
}
