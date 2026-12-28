import { SqliteQueryPlan } from "./SqliteQueryPlan.tsx";
import { useLayoutEffect, useState } from "react";
import { tr } from "../../shared/ja.ts";
import { Modal } from "../../shared/Modal.tsx";
import type { SnapshotWorkerReply, TableCatalog } from "./snapshot.worker.ts";
import type { SnapshotRelationList } from "./snapshotRelations.ts";
import { relatedTableLabel } from "./SqliteRelations.tsx";
import type { SnapshotFilter } from "./snapshotFilter.ts";
import type { ParentRowReply, ParentRowRequest } from "./snapshotParentRow.ts";
import { SqliteTableRows } from "./SqliteTableRows.tsx";

type ParentRowState = ParentRowReply | { kind: "loading" | "timedOut" };
const PARENT_ROW_TIMEOUT_MS = 8_000;

function keyLabelName(name: string) {
  return /[",()→\\\p{Cc}]/u.test(name) ? JSON.stringify(name) : name;
}

function parentRowStatus(
  kind: Exclude<ParentRowState["kind"], "found" | "loading">,
) {
  const message = {
    nullKey: tr(
      "外部キーに NULL が含まれています。",
      "The foreign key contains NULL.",
    ),
    orphaned: tr("一致する親行がありません。", "No matching parent row."),
    ambiguous: tr(
      "複数の親行が一致しました。",
      "More than one parent row matches.",
    ),
    missingTable: tr(
      "コピーに参照先のテーブルがありません。",
      "The referenced table is missing from the snapshot.",
    ),
    invalidKey: tr(
      "このテーブルの外部キー定義を検証できません。",
      "The foreign key definitions for this table could not be validated.",
    ),
    unsupportedKey: tr(
      "この外部キーを使った行の参照は未対応です。",
      "Row lookup for this foreign key is unavailable.",
    ),
    failed: tr(
      "親行を読み取れませんでした。",
      "Could not read the parent row.",
    ),
    timedOut: tr(
      "親行の検索が時間内に終わりませんでした。",
      "Looking up the parent row timed out.",
    ),
  }[kind];
  return kind === "nullKey" || kind === "orphaned" ? (
    <output>{message}</output>
  ) : (
    <p role="alert">{message}</p>
  );
}

export function SqliteParentRow({
  bytes,
  tableIndex,
  rowIndex,
  filter,
  catalog,
  outgoing,
  close,
}: {
  bytes: ArrayBuffer;
  tableIndex: number;
  rowIndex: number;
  filter?: SnapshotFilter;
  catalog: TableCatalog;
  outgoing: SnapshotRelationList;
  close: () => void;
}) {
  const title = tr("参照先の行", "Referenced row");
  const { keys, more } = outgoing;
  const [keyIndex, selectKey] = useState(0);
  const [result, setResult] = useState<ParentRowState>({ kind: "loading" });
  useLayoutEffect(() => {
    let snapshotWorker: Worker | undefined;
    let deadline: ReturnType<typeof setTimeout> | undefined;
    let finished = false;

    function stop() {
      if (finished) return;
      finished = true;
      clearTimeout(deadline);
      if (!snapshotWorker) return;
      snapshotWorker.onmessage = null;
      snapshotWorker.onerror = null;
      snapshotWorker.onmessageerror = null;
      snapshotWorker.terminate();
    }
    function complete(result: ParentRowState) {
      if (finished) return;
      stop();
      setResult(result);
    }

    queueMicrotask(() => {
      if (finished) return;
      try {
        snapshotWorker = new Worker(
          new URL("./snapshot.worker.ts", import.meta.url),
          { type: "module" },
        );
        deadline = setTimeout(
          () => complete({ kind: "timedOut" }),
          PARENT_ROW_TIMEOUT_MS,
        );
        snapshotWorker.onmessage = ({
          data,
        }: MessageEvent<SnapshotWorkerReply>) =>
          complete(
            data.kind === "parentRow" ? data.result : { kind: "failed" },
          );
        snapshotWorker.onerror = () => complete({ kind: "failed" });
        snapshotWorker.onmessageerror = () => complete({ kind: "failed" });
        const workerBytes = bytes.slice(0);
        const request: ParentRowRequest = {
          kind: "findParentRow",
          bytes: workerBytes,
          tableIndex,
          rowIndex,
          filter,
          keyIndex,
        };
        snapshotWorker.postMessage(request, [workerBytes]);
      } catch {
        complete({ kind: "failed" });
      }
    });
    return stop;
  }, [bytes, tableIndex, rowIndex, filter, keyIndex]);

  const keyLabels = keys.map(
    ({ table, columns, moreColumns, parentNameExcerpt }) => {
      const label = keyLabelName(relatedTableLabel(table, catalog, tableIndex));
      const pairs = columns.map(({ from, to }) => {
        const source = keyLabelName(from);
        const target =
          to === null ? tr("主キー", "primary key") : keyLabelName(to);
        return `${source} → ${target}`;
      });
      if (moreColumns) pairs.push("…");
      const heading = parentNameExcerpt
        ? `${parentNameExcerpt} · ${label}`
        : label;
      return `${heading} (${pairs.join(", ")})`;
    },
  );

  return (
    <Modal title={title} close={close}>
      <section className="dialog grid w-[min(900px,94vw)] min-w-0 gap-3 p-4 text-sm">
        <header className="flex flex-wrap items-center gap-2">
          <h2 className="mr-auto text-base font-medium">{title}</h2>
          <button type="button" onClick={close}>
            {result.kind === "loading"
              ? tr("中止", "Cancel")
              : tr("子行に戻る", "Back to child row")}
          </button>
        </header>
        {keys.length > 1 ? (
          <label className="grid min-w-0 gap-1">
            {tr("外部キー", "Foreign key")}
            <select
              className="w-full min-w-0 max-w-full rounded border border-grove-line bg-[#17231c] p-1.5"
              value={keyIndex}
              onChange={(event) => {
                const index = Number(event.currentTarget.value);
                if (index === keyIndex) return;
                setResult({ kind: "loading" });
                selectKey(index);
              }}
            >
              {keyLabels.map((label, index) => (
                <option key={index} value={index} title={label}>
                  {label}
                </option>
              ))}
            </select>
          </label>
        ) : (
          <p className="m-0 whitespace-pre-wrap wrap-anywhere">
            <bdi>{keyLabels[keyIndex]}</bdi>
          </p>
        )}
        {more && (
          <p className="m-0 text-xs text-[#a4b4aa]">
            {tr(
              `外部キーを${keys.length}件表示しています。続く外部キーは省略しています。`,
              `Showing ${keys.length} foreign keys. More keys are omitted.`,
            )}
          </p>
        )}
        {result.kind === "loading" && (
          <output>{tr("親行を検索中…", "Looking up the parent row…")}</output>
        )}
        {result.kind === "found" && (
          <>
            {result.table.omittedColumns && (
              <p className="text-[#a4b4aa]">
                {tr("一部の列を省略しています。", "Some columns are omitted.")}
              </p>
            )}
            <SqliteQueryPlan parentLookup plan={result.table.plan} />
            <SqliteTableRows table={result.table} />
          </>
        )}
        {result.kind !== "loading" &&
          result.kind !== "found" &&
          parentRowStatus(result.kind)}
      </section>
    </Modal>
  );
}
