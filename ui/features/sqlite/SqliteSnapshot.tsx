import { useEffect, useEffectEvent, useRef, useState } from "react";
import { RefreshCw, Square } from "../../shared/icons.ts";
import { tr } from "../../shared/ja.ts";
import type {
  SnapshotReply,
  SnapshotRequest,
  SnapshotTablePreview,
  TableCatalog,
} from "./snapshot.worker.ts";
import type { SnapshotCell, SnapshotTable } from "./snapshotData.ts";
import { SqliteRelations } from "./SqliteRelations.tsx";
import { SqliteSchemaCompare } from "./SqliteSchemaCompare.tsx";

const SQLITE_TIMEOUT_MS = 8_000;
const snapshotName = () => tr("SQLite スナップショット", "SQLite snapshot");

type View =
  | { kind: "opening" | "stopped" | "failed" | "timedOut" }
  | {
      kind: "ready";
      catalog: TableCatalog;
      selected: number;
      table: SnapshotTablePreview | null | undefined;
      reloadingCatalog: boolean;
    };

function formatCell(cell: SnapshotCell) {
  if (cell === null) return <span className="text-[#a4b4aa]">NULL</span>;
  if (typeof cell === "string") return cell.replaceAll("\0", "\\0");
  return <span className="text-[#a4b4aa]">{`BLOB (${cell.bytes} B)`}</span>;
}

function TablePreview({ table }: { table: SnapshotTable }) {
  const rowCount = table.rows.length;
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
      <p className="text-[#a4b4aa]">
        {table.moreRows
          ? tr(
              `${table.rows.length} 行を表示中。続く行は省略しています。`,
              `Showing ${table.rows.length} rows. More rows are omitted.`,
            )
          : tr(`${rowCount} 行`, rowCount === 1 ? "1 row" : `${rowCount} rows`)}
      </p>
      <section
        aria-label={tr("テーブルの行", "Table rows")}
        className="min-h-24 overflow-auto rounded border border-[#2a4033]"
      >
        <table className="w-full border-collapse text-left text-xs">
          <thead className="sticky top-0 bg-[#1d2b23]">
            <tr>
              {table.columns.map((column, index) => (
                <th
                  key={index}
                  scope="col"
                  className="min-w-18 max-w-[16rem] border-b border-[#2a4033] px-2 py-1.5 wrap-anywhere"
                >
                  {column}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {table.rows.map((row, index) => (
              <tr key={index} className="even:bg-[#1b231e]">
                {row.map((cell, position) => (
                  <td
                    key={position}
                    className="max-w-[16rem] border-b border-[#29362d] px-2 py-1 whitespace-pre-wrap wrap-anywhere select-text"
                  >
                    {formatCell(cell)}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </section>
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
  const [view, setView] = useState<View>({ kind: "opening" });
  const [displayedBytes, setDisplayedBytes] = useState(bytes);
  if (displayedBytes !== bytes) {
    setDisplayedBytes(bytes);
    setView(
      view.kind === "ready"
        ? { ...view, table: undefined, reloadingCatalog: true }
        : { kind: "opening" },
    );
  }
  const connection = useRef<
    | {
        select: (index: number) => void;
        stop: () => void;
      }
    | undefined
  >(undefined);
  const opened = useEffectEvent(onOpened);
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
      let selectedTable = 0;
      let readingTable: number | undefined;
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
        dispose();
        setView({ kind });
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
        send({ kind: "table", index: readingTable });
      }

      sqliteWorker.onerror = () => fail("failed");
      sqliteWorker.onmessageerror = () => fail("failed");
      sqliteWorker.onmessage = ({ data }: MessageEvent<SnapshotReply>) => {
        clearTimeout(deadline);
        switch (data.kind) {
          case "opened":
            catalog = data.catalog;
            selectedTable = data.selected;
            preferredTable.current = catalog.names[selectedTable]?.id;
            setView({
              kind: "ready",
              catalog,
              selected: selectedTable,
              table: data.table,
              reloadingCatalog: false,
            });
            opened();
            break;
          case "table":
            if (readingTable !== selectedTable) {
              readSelectedTable();
              break;
            }
            readingTable = undefined;
            setView((current) =>
              current.kind === "ready"
                ? { ...current, table: data.table }
                : current,
            );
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
          selectedTable = index;
          setView((current) =>
            current.kind === "ready"
              ? { ...current, selected: index, table: undefined }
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
        if (active) setView({ kind: "failed" });
      },
    );
    return () => {
      active = false;
      disconnect?.();
    };
  }, [bytes]);

  const loading =
    view.kind === "opening" ||
    (view.kind === "ready" && view.table === undefined);
  const renewing =
    readingSource || (view.kind === "ready" && view.reloadingCatalog);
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
            : tr("読み込み中…", "Loading…")}
        </output>
      )}
      {view.kind === "stopped" && (
        <output>
          {tr("読み込みを中止しました。", "Snapshot loading was cancelled.")}
        </output>
      )}
      {view.kind === "failed" && (
        <p role="alert">
          {tr(
            "スナップショットを開けませんでした。別のコピーをお試しください。",
            "Could not open the snapshot. Try a different copy.",
          )}
        </p>
      )}
      {view.kind === "timedOut" && (
        <p role="alert">
          {tr(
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
            {view.table && <TablePreview table={view.table} />}
          </>
        ))}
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
