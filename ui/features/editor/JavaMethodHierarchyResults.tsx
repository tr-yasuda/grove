import { useState, type ReactNode } from "react";
import { tr } from "../../shared/ja.ts";
import { editorAction, editorLocationRow } from "./editorStyles.ts";
import type { JavaMethodHierarchy } from "./JavaHierarchy.tsx";

type Method = JavaMethodHierarchy["selected"];
type Subtype = JavaMethodHierarchy["descendants"][number];

const DECLARATIONS_PER_PAGE = 20;
const statusLabel: Record<Subtype["status"], string> = {
  declared: tr("この型で宣言", "Declared in this type"),
  inherited: tr("メソッドを継承", "Inherited method"),
  required: tr("実装が必要", "Implementation required"),
  outsideScope: tr(
    "実装元は検索範囲外です",
    "Implementation outside search scope",
  ),
  unknown: tr("関係を確認できません", "Relationship unverified"),
};

export function JavaMethodHierarchyResults({
  hierarchy,
  open,
  disabled,
}: {
  hierarchy: JavaMethodHierarchy;
  open: (declaration: Subtype["type"]) => void;
  disabled: boolean;
}) {
  function methodLink(method: Method) {
    const label = `${method.name}.${method.signature}`;
    return (
      <button
        type="button"
        className={editorLocationRow}
        disabled={disabled}
        aria-label={tr(`${label} の宣言を開く`, `Open declaration of ${label}`)}
        onClick={() => open(method)}
      >
        <code>{label}</code>
        {method.abstract && (
          <span className="ms-2 text-grove-dim">
            {tr("抽象メソッド", "Abstract method")}
          </span>
        )}
        <span className="block text-grove-dim">
          {method.path}:{method.line}
        </span>
      </button>
    );
  }

  const parentTitle = tr("上位の宣言", "Overridden declarations");
  const childTitle = tr("下位型", "Subtypes");

  return (
    <div className="my-1 w-full max-w-[760px] min-w-0">
      <p className="my-1 text-grove-dim">
        {tr(
          "同じ src/main/java の保存済みソースから、トップレベル型とメンバー型の宣言を表示します。JDK の宣言、ローカル型、匿名型は対象外です。外部依存で参照先が変わる場合があります。",
          "Results show declarations in top-level and member types from the same saved src/main/java tree. JDK declarations, local types, and anonymous types are outside this scope. External dependencies can change resolution.",
        )}
      </p>
      {hierarchy.partial && (
        <output className="my-1 block text-[#f0cb87]">
          {tr(
            "一部を表示しています。解決できない参照や Java のエラーがあります。",
            "Partial results. Some references could not be resolved or Java errors were found.",
          )}
        </output>
      )}
      <DeclarationList
        title={parentTitle}
        previousLabel={tr(
          "上位の宣言の前のページ",
          "Previous page of overridden declarations",
        )}
        nextLabel={tr(
          "上位の宣言の次のページ",
          "Next page of overridden declarations",
        )}
        declarations={hierarchy.ancestors}
        render={(method) => (
          <li key={methodPositionKey(method)}>{methodLink(method)}</li>
        )}
      />
      <div className="my-2 rounded border border-solid border-[#659374] bg-[#20352a] px-2 py-1">
        <h3 className="m-0 px-[5px] font-semibold text-white">
          {tr("選択したメソッド", "Selected method")}
        </h3>
        {methodLink(hierarchy.selected)}
      </div>
      <DeclarationList
        title={childTitle}
        previousLabel={tr("下位型の前のページ", "Previous page of subtypes")}
        nextLabel={tr("下位型の次のページ", "Next page of subtypes")}
        declarations={hierarchy.descendants}
        render={({ type, status, methods }) => (
          <li
            key={type.name}
            aria-label={type.name}
            className="rounded border border-solid border-grove-line bg-[#18231e] px-2 py-1"
          >
            <button
              type="button"
              className={editorLocationRow}
              disabled={disabled}
              aria-label={tr(
                `${type.name} の型宣言を開く`,
                `Open type declaration of ${type.name}`,
              )}
              onClick={() => open(type)}
            >
              <code>{type.name}</code>
            </button>
            <span className="px-[5px] text-grove-dim">
              {statusLabel[status]}
            </span>
            {methods.length > 0 && (
              <ul className="m-0 ms-2 list-none border-0 border-s border-solid border-grove-line ps-2">
                {methods.map((method) => (
                  <li key={methodPositionKey(method)}>{methodLink(method)}</li>
                ))}
              </ul>
            )}
          </li>
        )}
      />
      {hierarchy.ancestors.length === 0 &&
        hierarchy.descendants.length === 0 && (
          <p className="my-1 text-grove-dim">
            {tr(
              "この調査範囲では、上位の宣言や下位型は見つかりませんでした。",
              "No overridden declarations or subtypes were found in this search scope.",
            )}
          </p>
        )}
    </div>
  );
}

function methodPositionKey(method: Method) {
  return `${method.path}:${method.line}:${method.column}`;
}

function DeclarationList<T>({
  title,
  previousLabel,
  nextLabel,
  declarations,
  render,
}: {
  title: string;
  previousLabel: string;
  nextLabel: string;
  declarations: readonly T[];
  render: (declaration: T) => ReactNode;
}) {
  const [page, setPage] = useState(0);
  const count = declarations.length;
  if (count === 0) return null;

  const start = page * DECLARATIONS_PER_PAGE;
  const end = Math.min(start + DECLARATIONS_PER_PAGE, count);
  return (
    <>
      <div className="mt-2 mb-1 flex flex-wrap items-center justify-between gap-x-2">
        <h3 className="m-0 font-semibold text-[#c3d2cb]">{title}</h3>
        {count > DECLARATIONS_PER_PAGE && (
          <div className="flex flex-wrap items-center gap-x-2">
            <output className="text-grove-dim">
              {start + 1}–{end} / {count}
            </output>
            <button
              type="button"
              className={editorAction}
              aria-label={previousLabel}
              disabled={page === 0}
              onClick={() => setPage(page - 1)}
            >
              {tr("前へ", "Previous")}
            </button>
            <button
              type="button"
              className={editorAction}
              aria-label={nextLabel}
              disabled={end >= count}
              onClick={() => setPage(page + 1)}
            >
              {tr("次へ", "Next")}
            </button>
          </div>
        )}
      </div>
      <ul aria-label={title} className="m-0 list-none space-y-1 ps-0">
        {declarations.slice(start, end).map(render)}
      </ul>
    </>
  );
}
