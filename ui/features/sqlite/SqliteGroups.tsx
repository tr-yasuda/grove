import { useLayoutEffect, useRef, useState } from "react";
import { tr } from "../../shared/ja.ts";
import { Modal } from "../../shared/Modal.tsx";
import { SqliteTableRows } from "./SqliteTableRows.tsx";
import { SqliteGroupList, groupValue } from "./SqliteGroupList.tsx";
import { useSnapshotGroupsWorker } from "./useSnapshotGroupsWorker.ts";
import {
  SNAPSHOT_GROUP_PAGE_SIZE,
  SNAPSHOT_GROUP_BYTE_PAGE_SIZE,
  type SnapshotGroupBytes,
  type SnapshotGroupList,
  type SnapshotGroupRows,
} from "./snapshotGroups.ts";

export const sqliteGroupsTitle = () => tr("列を集計", "Group column");

function PageControls({
  pending,
  offset,
  pageSize = SNAPSHOT_GROUP_PAGE_SIZE,
  total,
  more,
  change,
}: {
  pending: boolean;
  offset: number;
  pageSize?: number;
  total?: number;
  more: boolean;
  change: (offset: number) => void;
}) {
  const last =
    total !== undefined && total > pageSize * 2
      ? Math.floor((total - 1) / pageSize) * pageSize
      : undefined;
  function pageButton(label: string, target: number, available: boolean) {
    return (
      <button
        type="button"
        aria-disabled={pending || !available}
        className="aria-disabled:opacity-60"
        onClick={() => {
          if (!pending && available) change(target);
        }}
      >
        {label}
      </button>
    );
  }
  return (
    <nav className="flex flex-wrap gap-2" aria-label={tr("ページ", "Pages")}>
      {last !== undefined && pageButton(tr("先頭", "First"), 0, offset > 0)}
      {pageButton(tr("前へ", "Previous"), offset - pageSize, offset > 0)}
      {pageButton(tr("次へ", "Next"), offset + pageSize, more)}
      {last !== undefined && pageButton(tr("末尾", "Last"), last, more)}
    </nav>
  );
}

export function SqliteGroups({
  bytes,
  tableIndex,
  tableId,
  tableLabel,
  close,
}: {
  bytes: ArrayBuffer;
  tableIndex: number;
  tableId: string;
  tableLabel: string;
  close: () => void;
}) {
  const [labels, setLabels] = useState<string[]>();
  const [column, setColumn] = useState(0);
  const [groups, setGroups] = useState<SnapshotGroupList>();
  const [detail, setDetail] = useState<
    SnapshotGroupRows | SnapshotGroupBytes
  >();
  const retryButton = useRef<HTMLButtonElement>(null);
  const columnPicker = useRef<HTMLSelectElement>(null);
  const matchingRows = useRef<HTMLElement>(null);
  const groupList = useRef<HTMLDivElement>(null);
  const detailTitle = useRef<HTMLHeadingElement>(null);
  const focusOnBack =
    useRef<Pick<SnapshotGroupRows | SnapshotGroupBytes, "index" | "kind">>(
      undefined,
    );

  const { send, pending, failure, retry } = useSnapshotGroupsWorker(
    bytes,
    tableIndex,
    tableId,
    (reply) => {
      if (reply.kind === "columns") setLabels(reply.labels);
      else if (reply.kind === "groups") setGroups(reply);
      else setDetail(reply);
    },
  );

  useLayoutEffect(() => {
    if (failure) retryButton.current?.focus();
    else if (labels) columnPicker.current?.focus();
  }, [failure, labels]);

  useLayoutEffect(() => {
    if (groupList.current) groupList.current.scrollTop = 0;
  }, [groups?.offset]);
  useLayoutEffect(() => {
    if (matchingRows.current) matchingRows.current.scrollTop = 0;
  }, [detail?.offset]);

  const { index: groupIndex, kind: detailKind } = detail ?? {};
  useLayoutEffect(() => {
    if (groupIndex !== undefined) {
      detailTitle.current?.focus();
    } else if (focusOnBack.current !== undefined) {
      groupList.current
        ?.querySelector<HTMLButtonElement>(
          `[data-group-index="${focusOnBack.current.index}"][data-group-action="${focusOnBack.current.kind}"]`,
        )
        ?.focus();
      focusOnBack.current = undefined;
    }
  }, [groupIndex, detailKind]);

  const activeGroup = groups?.groups.find(({ index }) => index === groupIndex);
  const closeLabel = pending
    ? tr("中止", "Cancel")
    : tr("表に戻る", "Back to table");

  return (
    <Modal title={sqliteGroupsTitle()} close={close}>
      <section className="dialog flex w-[min(900px,94vw)] min-w-0 flex-col gap-3 p-4 text-sm">
        <header className="flex flex-wrap items-center gap-2">
          <h2 className="mr-auto text-base font-medium">
            {sqliteGroupsTitle()}
          </h2>
          {detail && !failure && (
            <button
              type="button"
              aria-disabled={pending}
              onClick={() => {
                if (pending) return;
                focusOnBack.current = detail;
                setDetail(undefined);
              }}
            >
              {tr("集計に戻る", "Back to groups")}
            </button>
          )}
          <button type="button" onClick={close}>
            {closeLabel}
          </button>
        </header>
        <p className="m-0 whitespace-pre-wrap wrap-anywhere">
          <bdi>
            {tableLabel}
            {detail && labels ? ` · ${labels[column]}` : ""}
          </bdi>
        </p>
        {failure ? (
          <>
            <p role="alert">
              {failure === "timedOut"
                ? tr(
                    "集計の読み取りが時間内に終わりませんでした。",
                    "Reading groups took too long.",
                  )
                : tr(
                    "このコピーの集計を読み取れませんでした。",
                    "Could not read groups in this snapshot.",
                  )}
            </p>
            <button
              type="button"
              ref={retryButton}
              className="self-start"
              onClick={() => {
                setLabels(undefined);
                setGroups(undefined);
                setDetail(undefined);
                retry();
              }}
            >
              {tr("再試行", "Try again")}
            </button>
          </>
        ) : (
          <>
            {!detail && (
              <>
                <p className="m-0 text-[#a4b4aa]">
                  {tr(
                    "このコピーのテーブル全体を対象に、値ごとの件数を数えます。",
                    "Count values across the whole table in this snapshot.",
                  )}
                </p>
                {labels && labels.length > 0 && (
                  <form
                    className="flex flex-wrap items-end gap-2"
                    onSubmit={(event) => {
                      event.preventDefault();
                      if (!pending)
                        send({
                          kind: "group",
                          column,
                          offset: 0,
                        });
                    }}
                  >
                    <label className="grid min-w-0 max-w-96 grow gap-1">
                      {tr("列", "Column")}
                      <select
                        ref={columnPicker}
                        className="w-full min-w-0 max-w-full rounded border border-grove-line bg-[#17231c] p-1.5"
                        value={column}
                        disabled={pending}
                        onChange={(event) => {
                          setColumn(Number(event.currentTarget.value));
                          setGroups(undefined);
                        }}
                      >
                        {labels.map((label, index) => (
                          <option key={index} value={index}>
                            {label}
                          </option>
                        ))}
                      </select>
                    </label>
                    <button type="submit" aria-disabled={pending}>
                      {tr("集計する", "Group values")}
                    </button>
                  </form>
                )}
                {labels?.length === 0 && (
                  <output>
                    {tr(
                      "集計できる列がありません。",
                      "No columns available to group.",
                    )}
                  </output>
                )}
              </>
            )}
            {pending && (
              <output className="text-[#a4b4aa]">
                {tr("コピーを読み取り中…", "Reading snapshot…")}
              </output>
            )}
            {groups && !detail && (
              <>
                <output className="text-[#a4b4aa]">
                  {tr(
                    `全${groups.totalRows}行 · NULL ${groups.nullRows}行`,
                    `${groups.totalRows} total rows · ${groups.nullRows} NULL`,
                  )}
                </output>
                {groups.groups.length > 0 && (
                  <>
                    <SqliteGroupList
                      groups={groups.groups}
                      pending={pending}
                      scrollContainer={groupList}
                      open={(kind, index) =>
                        send({ kind, column, index, offset: 0 })
                      }
                    />
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <output>
                        {tr(
                          `${groups.offset + 1}–${groups.offset + groups.groups.length}件目の値`,
                          `Values ${groups.offset + 1}–${groups.offset + groups.groups.length}`,
                        )}
                      </output>
                      <PageControls
                        pending={pending}
                        offset={groups.offset}
                        more={groups.more}
                        change={(offset) =>
                          send({
                            kind: "group",
                            column,
                            offset,
                          })
                        }
                      />
                    </div>
                  </>
                )}
              </>
            )}
            {detail?.kind === "valueBytes" &&
              activeGroup &&
              activeGroup.byteLength !== null && (
                <>
                  <h3 ref={detailTitle} tabIndex={-1} className="m-0">
                    {tr("値のバイト列（16進数）", "Value bytes (hex)")} #
                    {activeGroup.index + 1}
                  </h3>
                  <output className="text-[#a4b4aa]">
                    {tr(
                      `${detail.offset + 1}–${detail.offset + detail.hex.length / 2}バイト目 / ${activeGroup.byteLength}バイト`,
                      `Bytes ${detail.offset + 1}–${detail.offset + detail.hex.length / 2} of ${activeGroup.byteLength}`,
                    )}
                  </output>
                  <pre className="m-0 min-h-12 overflow-auto whitespace-pre-wrap break-words rounded border border-grove-line p-2 select-text">
                    {detail.hex.match(/.{2}/gu)?.join(" ")}
                  </pre>
                  <PageControls
                    pending={pending}
                    offset={detail.offset}
                    pageSize={SNAPSHOT_GROUP_BYTE_PAGE_SIZE}
                    total={activeGroup.byteLength}
                    more={
                      detail.offset + detail.hex.length / 2 <
                      activeGroup.byteLength
                    }
                    change={(offset) =>
                      send({
                        kind: "valueBytes",
                        column,
                        index: detail.index,
                        offset,
                      })
                    }
                  />
                </>
              )}
            {detail?.kind === "rows" && activeGroup && (
              <>
                <h3
                  ref={detailTitle}
                  tabIndex={-1}
                  className="m-0 line-clamp-2 shrink-0 whitespace-pre-wrap wrap-anywhere"
                >
                  #{activeGroup.index + 1} · {activeGroup.type.toUpperCase()} ·{" "}
                  {tr(
                    `${groupValue(activeGroup)} に一致する行`,
                    `Rows matching ${groupValue(activeGroup)}`,
                  )}
                </h3>
                {detail.table.omittedColumns && (
                  <p className="m-0 text-[#a4b4aa]">
                    {tr(
                      "一部の列を省略しています。",
                      "Some columns are omitted.",
                    )}
                  </p>
                )}
                <div className="grid min-h-0 gap-2">
                  <SqliteTableRows
                    scrollContainer={matchingRows}
                    table={detail.table}
                    status={tr(
                      `${detail.offset + 1}–${detail.offset + detail.table.rows.length}行目 / ${activeGroup.matchedRows}行`,
                      `Rows ${detail.offset + 1}–${detail.offset + detail.table.rows.length} of ${activeGroup.matchedRows}`,
                    )}
                  />
                </div>
                <PageControls
                  pending={pending}
                  offset={detail.offset}
                  more={detail.table.moreRows}
                  total={activeGroup.matchedRows}
                  change={(offset) =>
                    send({
                      kind: "rows",
                      column,
                      index: detail.index,
                      offset,
                    })
                  }
                />
              </>
            )}
          </>
        )}
      </section>
    </Modal>
  );
}
