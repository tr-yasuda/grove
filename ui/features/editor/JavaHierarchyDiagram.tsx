import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { tr } from "../../shared/ja.ts";
import { editorAction } from "./editorStyles.ts";
import type { JavaHierarchyGraph } from "./JavaHierarchy.tsx";

type Declaration = JavaHierarchyGraph["declarations"][number];
type Relation = JavaHierarchyGraph["edges"][number];
const NODES_PER_PAGE = 20;
const typeLabel: Record<Declaration["type"], string> = {
  CLASS: "class",
  INTERFACE: "interface",
  ENUM: "enum",
  RECORD: "record",
  ANNOTATION_TYPE: "@interface",
};

export function JavaHierarchyDiagram({
  graph,
  open,
  disabled,
}: {
  graph: JavaHierarchyGraph;
  open: (declaration: Declaration) => void;
  disabled: boolean;
}) {
  const [center, setCenter] = useState(graph.center);
  const centerTitle = useRef<HTMLHeadingElement>(null);
  useLayoutEffect(() => {
    centerTitle.current?.focus();
  }, [center]);
  const selected = graph.declarations[center];
  const parents = graph.edges.filter(({ child }) => child === center);
  const children = graph.edges.filter(
    (edge) => edge.kind === "link" && edge.parent === center,
  );

  function openButton(declaration: Declaration) {
    return (
      <button
        type="button"
        className={editorAction}
        disabled={disabled}
        aria-label={tr(
          `${declaration.name} の宣言を開く`,
          `Open declaration of ${declaration.name}`,
        )}
        onClick={() => open(declaration)}
      >
        {tr("宣言を開く", "Open")}
      </button>
    );
  }

  function relatedType(id: number) {
    const declaration = graph.declarations[id];
    return (
      <div className="flex min-w-0 flex-wrap items-start gap-x-2 rounded border border-solid border-grove-line bg-[#18231e] px-2 py-1">
        <button
          type="button"
          className={`${editorAction} !h-auto min-h-[25px] min-w-0 max-w-full whitespace-normal text-left`}
          aria-label={tr(
            `${declaration.name} を中心に表示`,
            `Center on ${declaration.name}`,
          )}
          disabled={disabled}
          onClick={() => setCenter(id)}
        >
          <code className="min-w-0 wrap-anywhere">
            <span className="text-grove-dim">
              {typeLabel[declaration.type]}
            </span>{" "}
            {declaration.name}
          </code>
        </button>
        {openButton(declaration)}
      </div>
    );
  }

  return (
    <>
      <p className="my-1 text-grove-dim">
        {tr(
          "候補は同じモジュールの保存済み src/main/java と JDK で照合しました。外部依存で参照先が変わる場合があります。",
          "Candidates use this module’s saved src/main/java and the JDK. External dependencies can change resolution.",
        )}
      </p>
      {graph.partial && (
        <output className="my-1 block text-[#f0cb87]">
          {tr(
            "一部を表示しています。解決できない参照や Java のエラーがあります。",
            "Partial results. Some references could not be resolved or Java errors were found.",
          )}
        </output>
      )}
      <div className="my-2 w-full max-w-[760px] min-w-0">
        <HierarchyConnections
          key={`parent-${center}`}
          relations={parents}
          direction="parent"
          content={(edge) =>
            edge.kind === "link" ? (
              relatedType(edge.parent)
            ) : (
              <div className="rounded border border-dashed border-grove-line px-2 py-1">
                <code className="wrap-anywhere">{edge.name}</code>{" "}
                <span className="text-grove-dim">
                  {edge.kind === "external"
                    ? tr("対象範囲外", "Outside source scope")
                    : tr("未解決", "Unresolved")}
                </span>
              </div>
            )
          }
        />
        <div className="flex min-w-0 flex-wrap items-center gap-x-3 rounded border border-solid border-[#659374] bg-[#20352a] px-3 py-1">
          <h3
            ref={centerTitle}
            tabIndex={-1}
            className="m-0 min-w-0 scroll-mt-14 wrap-anywhere text-sm font-semibold text-white"
          >
            <code>
              {typeLabel[selected.type]} {selected.name}
            </code>
          </h3>
          {openButton(selected)}
          <p className="my-0.5 w-full wrap-anywhere text-grove-dim">
            {selected.path}:{selected.line}
          </p>
        </div>
        <HierarchyConnections
          key={`child-${center}`}
          relations={children}
          direction="child"
          content={(edge) => relatedType(edge.child)}
        />
      </div>
      {parents.length === 0 && children.length === 0 && (
        <p className="my-1 text-grove-dim">
          {tr(
            "表示できる直接の関係がありません。",
            "No direct relationships to display.",
          )}
        </p>
      )}
    </>
  );
}

function HierarchyConnections({
  relations,
  direction,
  content,
}: {
  relations: Relation[];
  direction: "parent" | "child";
  content: (relation: Relation) => ReactNode;
}) {
  const [page, setPage] = useState(0);
  if (!relations.length) return null;
  const parent = direction === "parent";
  const title = parent
    ? tr("直接の親型", "Direct supertypes")
    : tr("直接の子型", "Direct subtypes");
  const start = page * NODES_PER_PAGE;
  const end = Math.min(start + NODES_PER_PAGE, relations.length);
  return (
    <>
      {relations.length > NODES_PER_PAGE && (
        <div className="flex flex-wrap items-center justify-between gap-x-2 px-2">
          <span className="text-grove-dim">
            {title} {start + 1}–{end} / {relations.length}
          </span>
          <div className="flex gap-1">
            <button
              type="button"
              className={editorAction}
              disabled={page === 0}
              aria-label={
                parent
                  ? tr("前の親型", "Previous supertypes")
                  : tr("前の子型", "Previous subtypes")
              }
              onClick={() => setPage(page - 1)}
            >
              {tr("前へ", "Previous")}
            </button>
            <button
              type="button"
              className={editorAction}
              disabled={end === relations.length}
              aria-label={
                parent
                  ? tr("次の親型", "Next supertypes")
                  : tr("次の子型", "Next subtypes")
              }
              onClick={() => setPage(page + 1)}
            >
              {tr("次へ", "Next")}
            </button>
          </div>
        </div>
      )}
      <ul className="m-0 list-none space-y-1 ps-0" aria-label={title}>
        {relations.slice(start, end).map((edge, index) => {
          const node = content(edge);
          const arrow = (
            <p className="m-0 px-2 font-mono text-[#95d4ae]">
              {edge.relation} ↑
            </p>
          );
          return (
            <li
              key={start + index}
              className="ms-3 border-0 border-s border-solid border-[#496a58] ps-2"
            >
              {parent ? (
                <>
                  {node}
                  {arrow}
                </>
              ) : (
                <>
                  {arrow}
                  {node}
                </>
              )}
            </li>
          );
        })}
      </ul>
    </>
  );
}
