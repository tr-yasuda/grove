import { SqliteQueryPlan } from "./SqliteQueryPlan.tsx";
import { useEffect, useEffectEvent, useRef, useState } from "react";
import { RefreshCw, Square } from "../../shared/icons.ts";
import { tr } from "../../shared/ja.ts";
import type {
  SnapshotReply,
  SnapshotRequest,
  SnapshotTablePreview,
  TableCatalog,
} from "./snapshot.worker.ts";
import type { SnapshotFilter } from "./snapshotFilter.ts";
import { SqliteGroups, sqliteGroupsTitle } from "./SqliteGroups.tsx";
import { SqliteFilter } from "./SqliteFilter.tsx";
import type { SnapshotTable } from "./snapshotData.ts";
import { SqliteRelations } from "./SqliteRelations.tsx";
import { SqliteSchemaCompare } from "./SqliteSchemaCompare.tsx";
import { SqliteRowCompare } from "./SqliteRowCompare.tsx";
import { SqliteRecord } from "./SqliteRecord.tsx";
import { SqliteParentRow } from "./SqliteParentRow.tsx";
import { SqliteTableRows } from "./SqliteTableRows.tsx";

type TableRequest = Exclude<SnapshotRequest, { kind: "open" }>;

const SQLITE_TIMEOUT_MS = 8_000;
const snapshotName = () => tr("SQLite スナップショット", "SQLite snapshot");

type View =
  | { kind: "opening" }
  | { kind: "stopped" | "failed" | "timedOut"; filtering: boolean }
  | {
      kind: "ready";
      catalog: TableCatalog;
      selected: number;
      table: SnapshotTablePreview | null | undefined;
      reloadingCatalog: boolean;
      transposed: boolean;
      filter?: SnapshotFilter;
      filterStatus: "idle" | "loading" | "failed";
    };

function TableDefinition({ table }: { table: SnapshotTable }) {
  return (
    <>
      <details className="shrink-0 rounded border border-[#2a4033] px-2 py-1">
        <summary className="cursor-pointer">
          {tr("テーブル定義", "Table definition")}
        </summary>
        <pre className="mt-2 max-h-40 overflow-auto whitespace-pre-wrap wrap-anywhere select-text">
          {table.definition}
        </pre>
      </details>
      {table.omittedColumns && (
        <p className="text-[#a4b4aa]">
          {tr("一部の列を省略しています。", "Some columns are omitted.")}
        </p>
      )}
    </>
  );
}

export default function SqliteSnapshot({
  session,
  path,
  projectFiles,
  bytes,
  readingSource,
  onOpened,
  onReload,
}: {
  session: string;
  path: string;
  projectFiles: readonly string[] | undefined;
  bytes: ArrayBuffer;
  readingSource: boolean;
  onOpened: () => void;
  onReload: () => void;
}) {
  const [comparingSchema, setComparingSchema] = useState(false);
  const [comparingRows, setComparingRows] =
    useState<TableCatalog["names"][number]>();
  const [groupingTable, setGroupingTable] = useState<string>();
  const [recordRows, setRecordRows] = useState<SnapshotTablePreview>();
  const [parentRowSource, setParentRowSource] = useState<number>();
  const [view, setView] = useState<View>({ kind: "opening" });
  const [displayedBytes, setDisplayedBytes] = useState(bytes);
  const [workerVersion, setWorkerVersion] = useState(0);
  if (displayedBytes !== bytes) {
    setDisplayedBytes(bytes);
    setView(
      view.kind === "ready"
        ? {
            ...view,
            table: undefined,
            reloadingCatalog: true,
            transposed: false,
            filter: undefined,
            filterStatus: "idle",
          }
        : { kind: "opening" },
    );
  }
  const connection = useRef<
    | {
        select: (index: number) => void;
        filter: (filter: SnapshotFilter | undefined) => void;
        stop: () => void;
      }
    | undefined
  >(undefined);
  const opened = useEffectEvent(onOpened);
  const isCurrentCopy = useEffectEvent(
    (workerCopy: ArrayBuffer) => bytes === workerCopy,
  );
  const preferredTable = useRef<string | undefined>(undefined);
  const tablePicker = useRef<HTMLSelectElement>(null);

  useEffect(() => {
    async function connect() {
      // The workspace can remount the same immutable snapshot.
      const workerBytes = bytes.slice(0);
      const sqliteWorker = new Worker(
        new URL("./snapshot.worker.ts", import.meta.url),
        { type: "module" },
      );
      let deadline: ReturnType<typeof setTimeout>;
      let selectedTable: TableRequest = { kind: "table", index: 0 };
      let readingTable: TableRequest | undefined;
      let catalog: TableCatalog | undefined;
      let disposed = false;
      function dispose() {
        if (disposed) return;
        disposed = true;
        clearTimeout(deadline);
        sqliteWorker.onmessage = null;
        sqliteWorker.onerror = null;
        sqliteWorker.onmessageerror = null;
        sqliteWorker.terminate();
        if (connection.current === controls) connection.current = undefined;
      }

      function fail(kind: "failed" | "stopped" | "timedOut") {
        if (disposed) return;
        const filtering = readingTable?.kind === "filter";
        dispose();
        if (isCurrentCopy(bytes)) setView({ kind, filtering });
      }

      function send(request: SnapshotRequest, transfer: Transferable[] = []) {
        clearTimeout(deadline);
        deadline = setTimeout(() => fail("timedOut"), SQLITE_TIMEOUT_MS);
        try {
          sqliteWorker.postMessage(request, transfer);
        } catch {
          fail("failed");
        }
      }

      function readSelectedTable() {
        readingTable = selectedTable;
        send(readingTable);
      }

      sqliteWorker.onerror = () => fail("failed");
      sqliteWorker.onmessageerror = () => fail("failed");
      sqliteWorker.onmessage = ({ data }: MessageEvent<SnapshotReply>) => {
        if (disposed) return;
        if (!isCurrentCopy(bytes)) {
          dispose();
          return;
        }
        clearTimeout(deadline);
        switch (data.kind) {
          case "opened":
            catalog = data.catalog;
            selectedTable = { kind: "table", index: data.selected };
            preferredTable.current = catalog.names[data.selected]?.id;
            setView({
              kind: "ready",
              catalog,
              selected: data.selected,
              table: data.table,
              reloadingCatalog: false,
              transposed: false,
              filterStatus: "idle",
            });
            opened();
            break;
          case "table":
            if (readingTable !== selectedTable) {
              readSelectedTable();
              break;
            }
            readingTable = undefined;
            setView((current) => {
              if (current.kind !== "ready" || current.reloadingCatalog)
                return current;
              const filterFailed = !data.table && current.filter !== undefined;
              return {
                ...current,
                table: filterFailed ? current.table : data.table,
                filterStatus: filterFailed ? "failed" : "idle",
              };
            });
            break;
          case "failed":
            fail("failed");
            break;
        }
      };
      const controls = {
        select(index: number) {
          const selection = catalog?.names[index];
          if (!selection) return;
          preferredTable.current = selection.id;
          const restartWorker = readingTable?.kind === "filter";
          selectedTable = { kind: "table", index };
          setView((current) =>
            current.kind === "ready"
              ? {
                  ...current,
                  selected: index,
                  table: undefined,
                  reloadingCatalog: restartWorker,
                  transposed: current.selected === index && current.transposed,
                  filter: undefined,
                  filterStatus: "idle",
                }
              : current,
          );
          if (restartWorker) {
            // A synchronous SQLite read cannot be interrupted by the next message.
            dispose();
            setWorkerVersion((version) => version + 1);
          } else if (readingTable === undefined) {
            readSelectedTable();
          }
        },
        filter(filter: SnapshotFilter | undefined) {
          selectedTable = {
            kind: "filter",
            index: selectedTable.index,
            filter,
          };
          setView((current) =>
            current.kind === "ready"
              ? { ...current, filter, filterStatus: "loading" }
              : current,
          );
          if (readingTable === undefined) readSelectedTable();
        },
        stop: () => fail("stopped"),
      };
      connection.current = controls;
      send(
        {
          kind: "open",
          bytes: workerBytes,
          preferredTable: preferredTable.current,
        },
        [workerBytes],
      );
      return dispose;
    }

    let active = true;
    let disconnect: (() => void) | undefined;
    void connect().then(
      (dispose) => {
        if (active) disconnect = dispose;
        else dispose();
      },
      () => {
        if (active && isCurrentCopy(bytes))
          setView({ kind: "failed", filtering: false });
      },
    );
    return () => {
      active = false;
      disconnect?.();
    };
  }, [bytes, workerVersion]);

  const loading =
    view.kind === "opening" ||
    (view.kind === "ready" &&
      (view.table === undefined || view.filterStatus === "loading"));
  const renewing =
    readingSource || (view.kind === "ready" && view.reloadingCatalog);
  const selectedTable =
    view.kind === "ready" ? view.catalog.names[view.selected] : undefined;
  if (
    groupingTable !== undefined &&
    (loading || renewing || groupingTable !== selectedTable?.id)
  )
    setGroupingTable(undefined);
  const availableRows =
    view.kind === "ready" &&
    !loading &&
    !renewing &&
    view.filterStatus === "idle" &&
    view.table?.rows.length
      ? view.table
      : undefined;
  if (recordRows && recordRows !== availableRows) setRecordRows(undefined);
  if (parentRowSource !== undefined && (loading || renewing))
    setParentRowSource(undefined);
  return (
    <section
      aria-label={snapshotName()}
      className="flex h-full min-h-0 flex-col gap-2 overflow-y-auto p-3 text-sm"
    >
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-2">
        <h2 className="mr-auto font-medium">{snapshotName()}</h2>
        <button
          type="button"
          disabled={!projectFiles}
          onClick={() => setComparingSchema(true)}
        >
          {tr("スキーマを比較", "Compare schemas")}
        </button>
        <button
          type="button"
          disabled={!projectFiles || !selectedTable || renewing}
          onClick={() => setComparingRows(selectedTable)}
        >
          {tr("行を比較", "Compare rows")}
        </button>
        <button
          type="button"
          disabled={
            view.kind !== "ready" ||
            !selectedTable ||
            !view.table ||
            loading ||
            renewing
          }
          onClick={() => setGroupingTable(selectedTable?.id)}
        >
          {sqliteGroupsTitle()}
        </button>
        <button
          type="button"
          disabled={!availableRows}
          onClick={() => setRecordRows(availableRows)}
        >
          {tr("行の詳細", "Row details")}
        </button>
        {loading ? (
          <button type="button" onClick={() => connection.current?.stop()}>
            <Square aria-hidden="true" />
            {tr("中止", "Cancel")}
          </button>
        ) : (
          <button
            type="button"
            aria-disabled={readingSource}
            onClick={() => {
              if (!readingSource) onReload();
            }}
          >
            <RefreshCw aria-hidden="true" />
            {readingSource
              ? tr("コピーを読み込み中…", "Reading snapshot file…")
              : tr("再読み込み", "Reload snapshot")}
          </button>
        )}
      </div>
      {loading && (
        <output>
          {renewing
            ? tr("テーブル一覧を再読み込み中…", "Refreshing tables…")
            : view.kind === "ready" && view.filterStatus === "loading"
              ? tr("絞り込み中…", "Filtering rows…")
              : tr("読み込み中…", "Loading…")}
        </output>
      )}
      {view.kind === "stopped" && (
        <output>
          {view.filtering
            ? tr("絞り込みを中止しました。", "Filtering was cancelled.")
            : tr("読み込みを中止しました。", "Snapshot loading was cancelled.")}
        </output>
      )}
      {view.kind === "failed" && (
        <p role="alert">
          {view.filtering
            ? tr(
                "絞り込みを完了できませんでした。コピーを再読み込みしてください。",
                "Filtering could not finish. Reload the snapshot.",
              )
            : tr(
                "スナップショットを開けませんでした。別のコピーをお試しください。",
                "Could not open the snapshot. Try a different copy.",
              )}
        </p>
      )}
      {view.kind === "timedOut" && (
        <p role="alert">
          {view.filtering
            ? tr(
                "絞り込みが時間内に終わりませんでした。",
                "Filtering took too long.",
              )
            : tr(
                "読み込みが時間内に終わりませんでした。",
                "The snapshot took too long to read.",
              )}
        </p>
      )}
      {view.kind === "ready" &&
        (view.catalog.names.length === 0 ? (
          <p>
            {tr("表示できるテーブルがありません。", "No tables to display.")}
          </p>
        ) : (
          <>
            <label className="flex shrink-0 flex-wrap items-center gap-2">
              {tr("テーブル", "Table")}
              <select
                ref={tablePicker}
                className="min-w-0 max-w-full grow rounded border border-[#344a3b] bg-[#1d2b23] p-1 aria-disabled:opacity-60"
                aria-disabled={renewing}
                value={view.selected}
                onChange={(event) => {
                  if (!renewing)
                    connection.current?.select(Number(event.target.value));
                }}
              >
                {view.catalog.names.map(({ id, label }, index) => (
                  <option key={id} value={index}>
                    {label}
                  </option>
                ))}
              </select>
            </label>
            {view.catalog.moreTables && (
              <p className="text-[#a4b4aa]">
                {tr(
                  "一部のテーブルを省略しています。",
                  "Some tables are omitted.",
                )}
              </p>
            )}
            {view.table === null && (
              <p role="alert">
                {tr(
                  "このテーブルを読み込めませんでした。",
                  "Could not read this table.",
                )}
              </p>
            )}
            {view.table !== null && (
              <SqliteRelations
                foreignKeys={view.table?.foreignKeys}
                catalog={view.catalog}
                selected={view.selected}
                reloading={renewing}
                onNavigate={(index) => {
                  connection.current?.select(index);
                  tablePicker.current?.focus();
                }}
              />
            )}
            {view.table && (
              <>
                <SqliteFilter
                  key={view.catalog.names[view.selected]?.id}
                  columns={view.table.columns}
                  applied={
                    view.filterStatus === "failed" ? undefined : view.filter
                  }
                  canClear={view.filter !== undefined}
                  busy={loading || renewing}
                  onChange={(filter) => connection.current?.filter(filter)}
                />
                <TableDefinition table={view.table} />
                {!loading && !renewing && view.filterStatus === "idle" && (
                  <SqliteQueryPlan plan={view.table.plan} />
                )}
                <button
                  type="button"
                  className="self-start aria-pressed:border-[#538969] aria-pressed:bg-[#273c30]"
                  aria-pressed={view.transposed}
                  disabled={
                    loading || renewing || view.filterStatus === "failed"
                  }
                  onClick={() =>
                    setView((current) =>
                      current.kind === "ready"
                        ? { ...current, transposed: !current.transposed }
                        : current,
                    )
                  }
                >
                  {tr("行と列を入れ替える", "Transpose rows and columns")}
                </button>
              </>
            )}
            {view.filterStatus === "failed" && (
              <p role="alert">
                {tr(
                  "この条件で絞り込めませんでした。",
                  "Could not filter rows with this condition.",
                )}
              </p>
            )}
            {view.table &&
              !loading &&
              view.filterStatus !== "failed" &&
              (!readingSource || view.filter === undefined) && (
                <SqliteTableRows
                  key={view.transposed ? "transposed" : "standard"}
                  table={view.table}
                  filtered={view.filter !== undefined}
                  transposed={view.transposed}
                  onOpenParent={
                    !renewing && view.table.foreignKeys?.outgoing.keys.length
                      ? setParentRowSource
                      : undefined
                  }
                />
              )}
          </>
        ))}
      {recordRows && recordRows === availableRows && view.kind === "ready" && (
        <SqliteRecord
          bytes={bytes}
          tableIndex={view.selected}
          filter={view.filter}
          rows={recordRows}
          onClose={() => setRecordRows(undefined)}
        />
      )}
      {parentRowSource !== undefined &&
        !loading &&
        !renewing &&
        view.kind === "ready" &&
        view.table?.foreignKeys && (
          <SqliteParentRow
            bytes={bytes}
            tableIndex={view.selected}
            rowIndex={parentRowSource}
            filter={view.filter}
            catalog={view.catalog}
            outgoing={view.table.foreignKeys.outgoing}
            close={() => setParentRowSource(undefined)}
          />
        )}
      {groupingTable &&
        selectedTable?.id === groupingTable &&
        view.kind === "ready" &&
        !loading &&
        !renewing && (
          <SqliteGroups
            bytes={bytes}
            tableIndex={view.selected}
            tableId={selectedTable.id}
            tableLabel={selectedTable.label}
            close={() => setGroupingTable(undefined)}
          />
        )}
      {comparingRows && (
        <SqliteRowCompare
          session={session}
          path={path}
          files={projectFiles ?? []}
          table={comparingRows}
          close={() => setComparingRows(undefined)}
        />
      )}
      {comparingSchema && (
        <SqliteSchemaCompare
          session={session}
          path={path}
          files={projectFiles ?? []}
          close={() => setComparingSchema(false)}
        />
      )}
    </section>
  );
}
