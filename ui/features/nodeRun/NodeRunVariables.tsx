import { useEffect, useId, useState } from "react";
import type {
  NodeFrameValuesUnavailable,
  NodeProperties,
  NodeProperty,
  NodeVariable,
} from "../../../src/modules/nodeRun/contract.ts";
import { call } from "../../shared/bridge.ts";
import { ChevronDown, ChevronRight } from "../../shared/icons.ts";
import { tr } from "../../shared/ja.ts";

type Inspection = {
  session: string;
  run: string;
  pause: string;
  frame: number;
};

type PropertyState = NodeProperties | "reading" | "failed";

export function NodeRunVariables({
  selection,
  valuesUnavailable,
}: {
  selection: Inspection;
  valuesUnavailable?: NodeFrameValuesUnavailable;
}) {
  const { session, run, pause, frame } = selection;
  const [variables, setVariables] = useState<NodeVariable[] | "failed">();
  useEffect(() => {
    let active = true;
    void call("inspectNodeFrame", session, run, pause, frame).then(
      (result) => {
        if (active) setVariables(result ?? []);
      },
      () => {
        if (active) setVariables("failed");
      },
    );
    return () => {
      active = false;
    };
  }, [session, run, pause, frame]);

  return (
    <section className="min-w-0" aria-label={tr("変数", "Variables")}>
      <strong>{tr("変数", "Variables")}</strong>
      {valuesUnavailable ? (
        <p className="m-0 text-grove-dim">
          {valuesUnavailable === "otherContext"
            ? tr(
                "別の JavaScript 実行コンテキストの変数は表示できません。",
                "Variables in another JavaScript execution context are unavailable.",
              )
            : tr(
                "変数の読み取りを開始できませんでした。Node.js の版を確認してください。",
                "Could not start reading variables. Check the Node.js version.",
              )}
        </p>
      ) : variables === "failed" ? (
        <p role="alert" className="m-0 text-[#ffaaa2]">
          {tr("変数を取得できませんでした。", "Could not read variables.")}
        </p>
      ) : variables?.length ? (
        <ul className="my-1 max-h-40 list-none overflow-auto px-0">
          {variables.map((variable, index) => (
            <ValueRow
              key={index}
              property={variable}
              scope={variable.scope}
              selection={selection}
              ancestors={[]}
            />
          ))}
        </ul>
      ) : (
        <p className="m-0 text-grove-dim">
          {variables
            ? tr("表示できる変数はありません", "No visible variables")
            : tr("変数を確認中…", "Reading variables…")}
        </p>
      )}
    </section>
  );
}

function unavailable(reason: NodeProperty["unavailable"]) {
  switch (reason) {
    case "accessor":
      return tr("アクセサー", "Accessor");
    case "proxy":
      return tr("展開できません", "Cannot be expanded");
    case "growableBuffer":
      return tr("拡張可能な共有バッファー", "Growable shared buffer");
    case "indexedLimit":
      return tr("要素数が上限を超えています", "Too many indexed elements");
    case "lazyStack":
      return tr("スタックの値は取得しません", "Stack property skipped");
    case "unreadable":
      return tr("値を取得できません", "Value unavailable");
    case "referenceLimit":
      return tr(
        "表示できる参照数の上限に達しました",
        "Value reference limit reached",
      );
  }
}

function ValueRow({
  property,
  scope,
  selection,
  ancestors,
}: {
  property: NodeProperty;
  scope?: string;
  selection: Inspection;
  ancestors: string[];
}) {
  const [expanded, setExpanded] = useState(false);
  const contentId = useId();
  const { handle, value } = property;
  const name = property.name.trim()
    ? property.name
    : JSON.stringify(property.name);
  const circular = handle !== undefined && ancestors.includes(handle);
  const deep = ancestors.length >= 12;
  const expandable = handle && !circular && !deep;
  const note = circular
    ? tr("循環参照", "Circular reference")
    : handle && deep
      ? tr("展開できる深さの上限に達しました", "Expansion depth limit reached")
      : unavailable(property.unavailable);
  const label = expanded
    ? tr(`${name} を折りたたむ`, `Collapse ${name}`)
    : tr(`${name} を展開`, `Expand ${name}`);
  const Chevron = expanded ? ChevronDown : ChevronRight;

  return (
    <li className="@container">
      <div className="grid items-start gap-x-1 wrap-anywhere @[260px]:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
        <div className="flex min-w-0 items-start gap-1">
          {expandable ? (
            <button
              type="button"
              className="inline-flex min-w-0 items-start gap-0.5 rounded px-0 text-left hover:bg-[#29342e] hover:text-white focus-visible:outline focus-visible:outline-1 focus-visible:outline-[#a2c7ab]"
              aria-label={label}
              aria-expanded={expanded}
              aria-controls={expanded ? contentId : undefined}
              onClick={() => setExpanded((open) => !open)}
            >
              <Chevron aria-hidden className="size-4 shrink-0" />
              <code className="min-w-0">{name}</code>
            </button>
          ) : (
            <code className="ml-[18px] min-w-0">{name}</code>
          )}
          {scope && <span className="shrink-0 text-grove-dim">{scope}</span>}
        </div>
        <div className="min-w-0 pl-[18px] @[260px]:pl-0">
          <code>{value}</code>
          {note && <span className="ml-1 text-grove-dim">{note}</span>}
        </div>
      </div>
      {expanded && expandable && (
        <div id={contentId} className="ml-2 border-l border-grove-line pl-1">
          <ValueChildren
            selection={selection}
            handle={handle}
            ancestors={[...ancestors, handle]}
          />
        </div>
      )}
    </li>
  );
}

function ValueChildren({
  selection,
  handle,
  ancestors,
}: {
  selection: Inspection;
  handle: string;
  ancestors: string[];
}) {
  const { session, run, pause, frame } = selection;
  const [result, setResult] = useState<PropertyState>("reading");
  useEffect(() => {
    let active = true;
    void call("inspectNodeValue", session, run, pause, frame, handle).then(
      (properties) => {
        if (active) setResult(properties ?? "failed");
      },
      () => {
        if (active) setResult("failed");
      },
    );
    return () => {
      active = false;
    };
  }, [session, run, pause, frame, handle]);

  if (result === "reading")
    return (
      <output className="block text-grove-dim">
        {tr("値を確認中…", "Reading value…")}
      </output>
    );
  if (result === "failed" || result.unavailable === "readFailed")
    return (
      <p role="alert" className="m-0 text-[#ffaaa2]">
        {tr(
          "値を取得できませんでした。閉じてから再度展開してください。",
          "Could not read this value. Collapse and expand it to retry.",
        )}
      </p>
    );
  if (!result.properties.length)
    return (
      <p className="m-0 text-grove-dim">
        {unavailable(result.unavailable) ??
          tr("自身のプロパティはありません", "No own properties")}
      </p>
    );
  return (
    <>
      <ul className="m-0 list-none p-0">
        {result.properties.map((property, index) => (
          <ValueRow key={index} {...{ property, selection, ancestors }} />
        ))}
      </ul>
      {result.truncated && (
        <p className="m-0 text-grove-dim">
          {tr(
            `先頭 ${result.properties.length} 件を表示しています`,
            `Showing the first ${result.properties.length} properties`,
          )}
        </p>
      )}
    </>
  );
}
