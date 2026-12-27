import { useState } from "react";
import { tr } from "../../shared/ja.ts";
import type { SchemaChange } from "./snapshotSchema.ts";

const schemaTypeLabel = {
  table: tr("テーブル", "Table"),
  view: tr("ビュー", "View"),
  index: tr("インデックス", "Index"),
  trigger: tr("トリガー", "Trigger"),
};

const changeLabel = {
  added: tr("追加", "Added"),
  changed: tr("変更", "Changed"),
  removed: tr("削除", "Removed"),
};

const changeColor = {
  added: "text-[#a9e0ba]",
  changed: "text-[#f3d592]",
  removed: "text-[#f4b2a7]",
};

function Definition({ label, sql }: { label: string; sql: string | null }) {
  return (
    <section aria-label={label} className="grid min-w-0 content-start gap-1">
      <h3 className="m-0! text-xs font-medium text-[#b7c6bd]">{label}</h3>
      {sql === null ? (
        <p>{tr("定義なし", "No definition")}</p>
      ) : (
        <pre className="m-0 max-h-[30vh] overflow-auto rounded border border-grove-line bg-[#111713] p-2 text-xs whitespace-pre-wrap wrap-anywhere select-text">
          {sql}
        </pre>
      )}
    </section>
  );
}

export function visibleName(name: string) {
  if (name && !/[\s"\\\p{Cc}\p{Cf}]/u.test(name)) return name;
  return JSON.stringify(name).replace(
    /[\s\p{Cc}\p{Cf}]/gu,
    (character) => `\\u{${character.codePointAt(0)?.toString(16)}}`,
  );
}

export function SqliteSchemaChanges({ changes }: { changes: SchemaChange[] }) {
  const [selected, select] = useState(0);
  const change = changes[selected];
  if (!change)
    return (
      <output>
        {tr("スキーマに差分がありません。", "No schema differences.")}
      </output>
    );

  return (
    <div className="grid min-w-0 gap-3">
      <ul
        aria-label={tr("スキーマの差分", "Schema differences")}
        className="m-0 grid max-h-[30vh] list-none gap-1 overflow-auto rounded border border-grove-line p-1"
      >
        {changes.map(({ type, name, shadow, kind }, index) => (
          <li className="min-w-0" key={`${type}:${name}`}>
            <button
              type="button"
              aria-pressed={selected === index}
              onClick={() => select(index)}
              className="flex w-full flex-wrap gap-x-2 text-left aria-pressed:border-[#538969] aria-pressed:bg-[#273c30]"
            >
              <span className={changeColor[kind]}>{changeLabel[kind]}</span>
              <span className="text-[#b7c6bd]">
                {shadow
                  ? tr("内部テーブル", "Shadow table")
                  : schemaTypeLabel[type]}
              </span>
              <code className="min-w-0 whitespace-pre-wrap wrap-anywhere">
                {visibleName(name)}
              </code>
            </button>
          </li>
        ))}
      </ul>
      <div className="grid min-w-0 gap-3 sm:grid-cols-2">
        <Definition
          label={tr("比較元の定義", "Before definition")}
          sql={change.before}
        />
        <Definition
          label={tr("比較先の定義", "After definition")}
          sql={change.after}
        />
      </div>
    </div>
  );
}
