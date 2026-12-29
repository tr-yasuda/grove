import {
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
  type RefObject,
} from "react";
import type {
  JavaDebugValue,
  JavaValueInspection,
  JavaValueView,
} from "../../../src/modules/java/runContract.ts";
import { call } from "../../shared/bridge.ts";
import { ChevronDown, ChevronRight } from "../../shared/icons.ts";
import { tr } from "../../shared/ja.ts";
import { editorAction } from "../editor/editorStyles.ts";

const MAX_EXPANSION_DEPTH = 12;

export type JavaValueSelection = {
  session: string;
  execution: string;
  pause: string;
};

export function JavaRunVariables({
  variables,
  selection,
  moving,
}: {
  variables: JavaDebugValue[];
  selection: JavaValueSelection;
  moving: boolean;
}) {
  return (
    <section
      aria-label={tr("ローカル変数", "Local variables")}
      className="min-w-0"
      hidden={moving}
    >
      <h3 className="m-0 mb-1 text-xs text-grove-dim">
        {tr("ローカル変数", "Local variables")}
      </h3>
      {variables.length ? (
        <div className="@container max-h-48 overflow-auto rounded border border-grove-line px-2 py-1">
          <ValueRows
            values={variables}
            selection={selection}
            ancestors={[]}
            moving={moving}
          />
        </div>
      ) : (
        <p className="my-1 text-grove-dim">
          {tr("表示できる変数はありません。", "No variables available.")}
        </p>
      )}
    </section>
  );
}

type ValueRowsProps = {
  selection: JavaValueSelection;
  ancestors: number[];
  moving: boolean;
};

function ValueRows({
  values,
  ...scope
}: ValueRowsProps & { values: JavaDebugValue[] }) {
  return (
    <ul className="m-0 list-none p-0">
      {values.map((value, index) => (
        <ValueRow key={index} entry={value} {...scope} />
      ))}
    </ul>
  );
}

function ValueRow({
  entry,
  selection,
  ancestors,
  moving,
}: ValueRowsProps & { entry: JavaDebugValue }) {
  const [expanded, setExpanded] = useState(false);
  const childId = useId();
  const expander = useRef<HTMLButtonElement>(null);
  const { name, value, declaringType, reference } = entry;
  const circular = reference !== undefined && ancestors.includes(reference);
  const depthLimited =
    reference !== undefined && ancestors.length >= MAX_EXPANSION_DEPTH;
  const expandable = reference !== undefined && !circular && !depthLimited;
  const note = circular
    ? tr("循環参照", "Circular reference")
    : depthLimited
      ? tr("展開できる深さの上限に達しました", "Expansion depth limit reached")
      : entry.referenceLimited
        ? tr(
            "表示できる参照数の上限に達しました",
            "Value reference limit reached",
          )
        : undefined;
  const qualifiedName = declaringType ? `${name} (${declaringType})` : name;
  const Chevron = expanded ? ChevronDown : ChevronRight;

  return (
    <li>
      <div className="grid items-start gap-x-2 py-0.5 wrap-anywhere @[240px]:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
        <div className="min-w-0">
          {expandable ? (
            <button
              type="button"
              ref={expander}
              aria-label={
                expanded
                  ? tr(
                      `${qualifiedName} を折りたたむ`,
                      `Collapse ${qualifiedName}`,
                    )
                  : tr(`${qualifiedName} を展開`, `Expand ${qualifiedName}`)
              }
              aria-expanded={expanded}
              aria-controls={expanded ? childId : undefined}
              className="flex min-w-0 items-start gap-1 rounded text-left hover:bg-[#29342e] focus-visible:outline focus-visible:outline-[#a2c7ab]"
              onClick={() => setExpanded(!expanded)}
            >
              <Chevron aria-hidden className="size-3.5 shrink-0" />
              <code>{name}</code>
            </button>
          ) : (
            <code className="ml-[18px]">{name}</code>
          )}
          {declaringType && (
            <span className="ml-1 text-grove-dim">{declaringType}</span>
          )}
        </div>
        <div className="min-w-0 pl-[18px] @[240px]:pl-0">
          <code className="whitespace-pre-wrap">{value}</code>
          {note && <span className="ml-1 text-grove-dim">{note}</span>}
        </div>
      </div>
      {expanded && expandable && (
        <div id={childId} className="ml-2 border-l border-grove-line pl-1.5">
          <ValueChildren
            selection={selection}
            reference={reference}
            moving={moving}
            expander={expander}
            ancestors={[...ancestors, reference]}
          />
        </div>
      )}
    </li>
  );
}

function ValueChildren({
  selection,
  reference,
  ancestors,
  moving,
  expander,
}: ValueRowsProps & {
  reference: number;
  expander: RefObject<HTMLButtonElement | null>;
}) {
  const [requested, setRequested] = useState<{
    offset: number;
    view?: JavaValueView;
    retry?: true;
  }>({ offset: 0 });
  const [listElementsAvailable, setListElementsAvailable] = useState(false);
  const [page, setPage] = useState<{
    request: typeof requested;
    result: JavaValueInspection;
  }>();
  const [pageSize, setPageSize] = useState<number>();
  const { session, execution, pause } = selection;
  const { offset, view } = requested;
  const showingFields = view === "fields";
  const result = page?.request === requested ? page.result : undefined;
  const attachRetryButton = useCallback(
    (button: HTMLButtonElement | null) => {
      if (!button) return;
      return () => {
        if (button.ownerDocument.activeElement === button)
          expander.current?.focus();
      };
    },
    [expander],
  );
  useEffect(() => {
    if (moving || result) return;
    let active = true;
    void call(
      "inspectJavaRunValue",
      session,
      execution,
      pause,
      reference,
      offset,
      ...(view ? ([view] as const) : []),
    )
      .catch((): JavaValueInspection => ({ kind: "unavailable" }))
      .then((result) => {
        if (!active) return;
        if (result.kind === "values") {
          if (result.nextOffset !== undefined)
            setPageSize(result.nextOffset - offset);
          if (result.listElements) setListElementsAvailable(true);
        }
        setPage({ request: requested, result });
      });
    return () => {
      active = false;
    };
  }, [
    session,
    execution,
    pause,
    reference,
    offset,
    view,
    requested,
    moving,
    result,
  ]);
  const previous =
    result && pageSize && offset > 0
      ? Math.max(0, offset - pageSize)
      : undefined;
  const next = result?.kind === "values" ? result.nextOffset : undefined;
  const navigation = [
    [tr("前の範囲", "Previous range"), previous],
    [tr("次の範囲", "Next range"), next],
  ] as const;

  return (
    <>
      {listElementsAvailable && (
        <div className="flex flex-wrap items-center gap-x-2 py-0.5">
          <span className="text-grove-dim">
            {showingFields
              ? tr("フィールド", "Fields")
              : tr(
                  "要素（停止時の内部状態）",
                  "Elements (internal state at pause)",
                )}
          </span>
          <button
            type="button"
            aria-disabled={!result}
            className={`${editorAction} aria-disabled:opacity-55`}
            onClick={() => {
              if (!result) return;
              setPageSize(undefined);
              setRequested({
                offset: 0,
                view: showingFields ? undefined : "fields",
              });
            }}
          >
            {showingFields
              ? tr("要素を表示", "Show elements")
              : tr("フィールドを表示", "Show fields")}
          </button>
        </div>
      )}
      {pageSize !== undefined && (
        <div className="flex flex-wrap gap-x-1">
          {navigation.map(([label, destination]) => (
            <button
              key={label}
              type="button"
              aria-disabled={destination === undefined}
              className={`${editorAction} aria-disabled:opacity-55`}
              onClick={() => {
                if (destination !== undefined)
                  setRequested({ offset: destination, view });
              }}
            >
              {label}
            </button>
          ))}
        </div>
      )}
      {!result ? (
        <output className="block text-grove-dim">
          {tr("値を読み取り中…", "Reading value…")}
        </output>
      ) : result.kind !== "values" ? (
        <p role="alert" className="m-0 text-[#ffaaa2]">
          {result.kind === "busy"
            ? tr("別の値を読み取り中です。", "Another value is being read.")
            : tr("値を取得できませんでした。", "Could not read this value.")}
        </p>
      ) : result.values.length ? (
        <ValueRows
          values={result.values}
          selection={selection}
          ancestors={ancestors}
          moving={moving}
        />
      ) : (
        <p className="m-0 text-grove-dim">
          {result.listElements
            ? tr("要素がありません。", "No elements.")
            : tr(
                "表示できるフィールドや要素はありません。",
                "No fields or elements to display.",
              )}
        </p>
      )}
      {(result ? result.kind !== "values" : requested.retry) && (
        <button
          type="button"
          ref={attachRetryButton}
          aria-disabled={!result}
          className={`${editorAction} aria-disabled:opacity-55`}
          onClick={() => {
            if (result) setRequested({ offset, view, retry: true });
          }}
        >
          {tr("もう一度読み取る", "Read again")}
        </button>
      )}
    </>
  );
}
