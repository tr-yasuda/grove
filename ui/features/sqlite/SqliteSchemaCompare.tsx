import { useLayoutEffect, useRef, useState } from "react";
import { tr } from "../../shared/ja.ts";
import { Modal } from "../../shared/Modal.tsx";
import {
  compareSnapshotSchemas,
  type SchemaComparison,
} from "./compareSnapshotSchemas.ts";
import type { SchemaChange } from "./snapshotSchema.ts";

type ComparisonState =
  | { kind: "idle" }
  | { kind: "loading" }
  | { kind: "cancelled" }
  | { kind: "targetMissing"; path: string }
  | SchemaComparison;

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

function compareError(result: Exclude<SchemaComparison, { kind: "compared" }>) {
  if (result.kind === "failed")
    return tr(
      "スキーマを比較できませんでした。",
      "Could not compare the schemas.",
    );
  if (result.kind === "timedOut")
    return tr(
      "スキーマの読み取りが時間内に終わりませんでした。",
      "Reading the schemas timed out.",
    );

  const side = {
    before: tr("比較元", "Before"),
    after: tr("比較先", "After"),
    both: tr("比較元と比較先", "Before and after"),
  }[result.side];
  const message = {
    unsafe: tr(
      "WAL またはジャーナルが不要な静止コピーを選び直してください。",
      "Choose a standalone snapshot without WAL or journal files.",
    ),
    changed: tr(
      "読み取り中にファイルまたは保存先が変わりました。コピーの作成が完了してから比較し直してください。",
      "The file or its directory changed while reading. Compare again once the copy is complete.",
    ),
    invalid: tr(
      "SQLite のスキーマを読み取れませんでした。別の静止コピーを選んでください。",
      "Could not read the SQLite schema. Choose another standalone snapshot.",
    ),
    fileLimit: tr(
      "ファイルが 8 MiB の上限を超えています。",
      "The snapshot exceeds the 8 MiB file limit.",
    ),
    unreadable: tr(
      "ファイルを開けません。作業ツリー内にある通常ファイルを選んでください。",
      "Could not open the file. Choose a regular file in this worktree.",
    ),
    limit: tr(
      "スキーマが比較の上限を超えています。",
      "The schema exceeds the comparison limits.",
    ),
  }[result.kind];
  return `${side} — ${message}`;
}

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

function visibleName(name: string) {
  if (name && !/[\s"\\\p{Cc}\p{Cf}]/u.test(name)) return name;
  return JSON.stringify(name).replace(
    /[\s\p{Cc}\p{Cf}]/gu,
    (character) => `\\u{${character.codePointAt(0)?.toString(16)}}`,
  );
}

function Changes({ changes }: { changes: SchemaChange[] }) {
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

function comparisonOutput(result: ComparisonState) {
  switch (result.kind) {
    case "idle":
      return null;
    case "loading":
      return (
        <output>{tr("スキーマを比較しています…", "Comparing schemas…")}</output>
      );
    case "cancelled":
      return (
        <output>{tr("比較を中止しました。", "Comparison cancelled.")}</output>
      );
    case "targetMissing":
      return (
        <p role="alert" className="wrap-anywhere text-[#ffd4c9]!">
          <code>{visibleName(result.path)}</code>{" "}
          {tr(
            "がファイル一覧からなくなりました。比較先を選び直してください。",
            "is no longer in the file list. Select another snapshot.",
          )}
        </p>
      );
    case "compared":
      return <Changes changes={result.changes} />;
    default:
      return (
        <p role="alert" className="text-[#ffd4c9]!">
          {compareError(result)}
        </p>
      );
  }
}

export function SqliteSchemaCompare({
  session,
  path,
  files,
  close,
}: {
  session: string;
  path: string;
  files: readonly string[];
  close: () => void;
}) {
  const title = tr("SQLite のスキーマ比較", "Compare SQLite schemas");
  const [afterPath, setAfter] = useState("");
  const [result, setResult] = useState<ComparisonState>({ kind: "idle" });
  const pending = useRef<AbortController | undefined>(undefined);
  useLayoutEffect(() => () => pending.current?.abort(), []);

  const paths = files.filter(
    (file) => file !== path && /\.(db|sqlite3?)$/i.test(file),
  );
  const canCompare = paths.includes(afterPath);
  const targetMissing = afterPath !== "" && !canCompare;
  if (targetMissing) {
    setAfter("");
    setResult({ kind: "targetMissing", path: afterPath });
  }
  useLayoutEffect(() => {
    if (result.kind === "targetMissing") pending.current?.abort();
  }, [result.kind]);

  function clearResult(kind: "idle" | "cancelled") {
    pending.current?.abort();
    setResult({ kind });
  }

  async function compare() {
    if (!canCompare || result.kind === "loading") return;
    pending.current?.abort();
    const request = new AbortController();
    pending.current = request;
    setResult({ kind: "loading" });
    try {
      const comparison = await compareSnapshotSchemas(
        session,
        path,
        afterPath,
        request.signal,
      );
      if (!request.signal.aborted) setResult(comparison);
    } catch {
      if (!request.signal.aborted) setResult({ kind: "failed" });
    } finally {
      if (pending.current === request) pending.current = undefined;
    }
  }

  return (
    <Modal title={title} close={close}>
      <section className="dialog grid w-[min(940px,94vw)] min-w-0 gap-3 p-4 text-sm">
        <header className="flex flex-wrap items-center gap-2">
          <h2 className="mr-auto text-base font-medium">{title}</h2>
          <button type="button" onClick={close}>
            {tr("閉じる", "Close")}
          </button>
        </header>
        <form
          className="grid min-w-0 gap-2 border-b border-grove-line pb-3"
          onSubmit={(event) => {
            event.preventDefault();
            void compare();
          }}
        >
          <dl className="m-0 grid min-w-0 gap-1">
            <dt className="text-xs text-[#b7c6bd]">{tr("比較元", "Before")}</dt>
            <dd className="m-0 whitespace-pre-wrap wrap-anywhere">
              {visibleName(path)}
            </dd>
          </dl>
          <label className="grid min-w-0 gap-1">
            <span className="text-xs text-[#b7c6bd]">
              {tr("比較先", "After")}
            </span>
            <select
              value={afterPath}
              title={afterPath ? visibleName(afterPath) : undefined}
              className="w-full min-w-0 rounded border border-grove-line bg-[#17231c] p-1.5"
              onChange={(event) => {
                setAfter(event.currentTarget.value);
                clearResult("idle");
              }}
            >
              <option value="">
                {tr("静止コピーを選択", "Select a snapshot")}
              </option>
              {paths.map((file) => (
                <option key={file} value={file}>
                  {visibleName(file)}
                </option>
              ))}
            </select>
          </label>
          {paths.length === 0 && (
            <p>
              {tr(
                "同じ作業ツリーに比較できる SQLite ファイルがありません。",
                "There are no other SQLite files in this worktree.",
              )}
            </p>
          )}
          <div className="flex flex-wrap gap-2">
            <button
              type="submit"
              disabled={!canCompare || result.kind === "loading"}
            >
              {tr("比較を実行", "Compare")}
            </button>
            {result.kind === "loading" && (
              <button type="button" onClick={() => clearResult("cancelled")}>
                {tr("中止", "Cancel")}
              </button>
            )}
          </div>
        </form>
        {comparisonOutput(result)}
      </section>
    </Modal>
  );
}
