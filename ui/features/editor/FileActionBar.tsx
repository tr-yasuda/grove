import {
  createContext,
  useContext,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
  type SyntheticEvent,
} from "react";
import { ChevronDown, Search } from "../../shared/icons.ts";
import { tr } from "../../shared/ja.ts";
import { isCompositionKey } from "../settings/keyboard.ts";
import { editorAction } from "./editorStyles.ts";

const ActionSearch = createContext<{
  filters: readonly string[];
  dismiss?: () => void;
}>({ filters: [] });

function normalize(text: string) {
  return text.normalize("NFKC").toLowerCase();
}

export function FileAction({
  terms,
  children,
}: {
  terms: string;
  children: ReactNode;
}) {
  const { filters } = useContext(ActionSearch);
  const searchable = normalize(terms);
  const hidden = !filters.every((filter) => searchable.includes(filter));
  const actionWrapper = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const wrapper = actionWrapper.current;
    if (!hidden || !wrapper) return;
    const focused = wrapper.ownerDocument.activeElement;
    if (focused instanceof HTMLElement && wrapper.contains(focused))
      restoreFileActionFocus(focused);
  }, [hidden]);
  return (
    <div className="gc-file-action" ref={actionWrapper} hidden={hidden}>
      {children}
    </div>
  );
}

export function useDismissFileActions() {
  return useContext(ActionSearch).dismiss;
}

export function FileActionGroup({
  label,
  children,
}: {
  label: string;
  children: ReactNode;
}) {
  return (
    <div className="gc-file-action-group">
      <h2>{label}</h2>
      {children}
    </div>
  );
}

export function restoreFileActionFocus(opener: HTMLElement | null) {
  if (!opener?.isConnected) return;
  if (!opener.closest("[hidden]")) {
    opener.focus();
    if (opener.ownerDocument.activeElement === opener) return;
  }
  const toolbar = opener.closest(".gc-file-toolbar");
  const search = toolbar?.querySelector<HTMLInputElement>(
    ".gc-file-actions-search input",
  );
  const toggle = toolbar?.querySelector<HTMLButtonElement>(
    ".gc-file-actions-toggle",
  );
  (search ?? toggle)?.focus();
}

function revealActionInStrip(strip: HTMLElement, control: Element | null) {
  if (
    !control ||
    !strip.contains(control) ||
    !control.matches(":focus-visible") ||
    control.closest("dialog")
  )
    return;
  // フォーカスで省略表示を解除すると、ブラウザーがスクロール先を
  // 決めた後にボタンが広がり、名前の右端が隠れることがある。
  const stripBounds = strip.getBoundingClientRect();
  const controlBounds = control.getBoundingClientRect();
  if (controlBounds.left < stripBounds.left)
    strip.scrollLeft += Math.floor(controlBounds.left - stripBounds.left);
  else if (controlBounds.right > stripBounds.right)
    strip.scrollLeft += Math.ceil(controlBounds.right - stripBounds.right);
}

export function FileActionBar({
  isEditorComposing,
  status,
  save,
  children,
}: {
  isEditorComposing?: () => boolean;
  status: ReactNode;
  save: ReactNode;
  children: ReactNode;
}) {
  const [expanded, setExpanded] = useState(false);
  const [query, setQuery] = useState("");
  const toggle = useRef<HTMLButtonElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const strip = useRef<HTMLDivElement>(null);
  const actionsId = useId();
  const label = tr("このファイルの操作", "Actions for this file");
  const searchLabel = tr("ファイルの操作を検索", "Search file actions");
  const filters = normalize(query).trim().split(/\s+/u).filter(Boolean);

  useLayoutEffect(() => {
    if (expanded) input.current?.focus();
  }, [expanded]);

  useLayoutEffect(() => {
    const actionStrip = strip.current;
    if (expanded || !actionStrip) return;
    const observer = new ResizeObserver(() => {
      revealActionInStrip(actionStrip, actionStrip.ownerDocument.activeElement);
    });
    observer.observe(actionStrip);
    return () => observer.disconnect();
  }, [expanded]);

  function close() {
    setExpanded(false);
    setQuery("");
    toggle.current?.focus();
  }

  // pointerdown で本文がフォーカスを失うと、click より先に Monaco の変換が終わる。
  function preserveComposition(event: SyntheticEvent<HTMLDivElement>) {
    if (
      isEditorComposing?.() &&
      event.target instanceof Node &&
      event.currentTarget.contains(event.target)
    ) {
      event.preventDefault();
      event.stopPropagation();
    }
  }

  function onKeyDown(event: KeyboardEvent) {
    if (
      !expanded ||
      event.key !== "Escape" ||
      event.defaultPrevented ||
      isCompositionKey(event.nativeEvent) ||
      (event.target instanceof Element && event.target.closest("dialog[open]"))
    )
      return;
    event.preventDefault();
    event.stopPropagation();
    close();
  }

  return (
    <div
      className="gc-bar gc-file-toolbar"
      role="presentation"
      data-expanded={expanded}
      onKeyDown={onKeyDown}
      onPointerDownCapture={preserveComposition}
      onClickCapture={preserveComposition}
    >
      <div className="gc-file-save-status">{status}</div>
      <div className="gc-file-save">{save}</div>
      <button
        ref={toggle}
        className={`${editorAction} gc-file-actions-toggle`}
        type="button"
        aria-label={label}
        aria-expanded={expanded}
        aria-controls={actionsId}
        title={label}
        onClick={() => {
          if (expanded) close();
          else setExpanded(true);
        }}
      >
        <span className="gc-file-toggle-label">{label}</span>
        <span className="gc-file-toggle-short" aria-hidden="true">
          {tr("操作", "Actions")}
        </span>
        <ChevronDown aria-hidden="true" />
      </button>
      <div id={actionsId} className="gc-file-actions">
        {expanded && (
          <div className="gc-file-actions-search">
            <Search aria-hidden="true" />
            <input
              ref={input}
              type="search"
              aria-label={searchLabel}
              placeholder={searchLabel}
              value={query}
              onChange={(event) => setQuery(event.currentTarget.value)}
            />
          </div>
        )}
        <div
          className="gc-file-action-groups"
          ref={strip}
          role="presentation"
          onFocus={(event) => {
            if (!expanded)
              revealActionInStrip(event.currentTarget, event.target);
          }}
        >
          <ActionSearch.Provider
            value={{ filters, dismiss: expanded ? close : undefined }}
          >
            {children}
          </ActionSearch.Provider>
          <output className="gc-file-actions-empty">
            {tr("一致する操作がありません。", "No matching actions.")}
          </output>
        </div>
      </div>
    </div>
  );
}
