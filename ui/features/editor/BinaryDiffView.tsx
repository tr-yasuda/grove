import { useId, useLayoutEffect, useRef, useState } from "react";
import { tr } from "../../shared/ja.ts";
import { pageBytes, type BinaryIndex } from "./binaryDiff.ts";
import { editorAction } from "./editorStyles.ts";

const bytesPerRow = 8;
const navigationAction = `${editorAction} focus-visible:outline-2 focus-visible:outline-grove-green`;

function hexOffset(offset: number) {
  return "0x" + offset.toString(16).toUpperCase();
}

export function BinaryDiffView({
  left,
  right,
  index,
}: {
  left: Uint8Array;
  right: Uint8Array;
  index: BinaryIndex;
}) {
  const length = Math.max(left.length, right.length);
  const pageCount = Math.ceil(length / pageBytes);
  const [currentOffset, setCurrentOffset] = useState(
    index.firstDifference ?? 0,
  );
  const [offsetText, setOffsetText] = useState("");
  const [invalidOffset, setInvalidOffset] = useState(false);
  const offsetErrorId = useId();
  const page = Math.floor(currentOffset / pageBytes);
  const scrollArea = useRef<HTMLDivElement>(null);
  const currentRow = useRef<HTMLTableRowElement>(null);

  function revealCurrentRow() {
    const area = scrollArea.current;
    const row = currentRow.current;
    if (area && row)
      area.scrollTop +=
        row.getBoundingClientRect().top -
        area.getBoundingClientRect().top -
        (area.querySelector("thead")?.offsetHeight ?? 0);
  }
  useLayoutEffect(revealCurrentRow, [currentOffset]);
  function goToOffset(offset: number) {
    setInvalidOffset(false);
    if (offset === currentOffset) revealCurrentRow();
    else setCurrentOffset(offset);
    scrollArea.current?.scrollIntoView?.({ block: "nearest" });
  }
  const navigation = [
    {
      label: tr("前のページ", "Previous page"),
      target: page > 0 ? page - 1 : undefined,
    },
    {
      label: tr("次のページ", "Next page"),
      target: page + 1 < pageCount ? page + 1 : undefined,
    },
    {
      label: tr("前の差分ページ", "Previous changed page"),
      selectDifference: true,
      target: index.changedPages.findLast((changedPage) => changedPage < page),
    },
    {
      label: tr("次の差分ページ", "Next changed page"),
      selectDifference: true,
      target: index.changedPages.find((changedPage) => changedPage > page),
    },
  ];
  const start = page * pageBytes;
  const end = Math.min(start + pageBytes, length);
  const pageRange = `${hexOffset(start)}–${hexOffset(end - 1)}`;

  return (
    <section className="flex min-h-0 min-w-0 flex-col gap-2">
      <p className="m-0">
        {tr(
          "左右の同じオフセットにあるバイトを比較します。",
          "Bytes are compared at the same offset on both sides.",
        )}
      </p>
      <p className="m-0 font-semibold">
        {index.differentBytes === 0
          ? tr(
              "ファイルの内容は同じです。",
              "The files have identical contents.",
            )
          : tr(
              `${index.differentBytes} バイトが異なります。`,
              `${index.differentBytes} ${index.differentBytes === 1 ? "byte offset differs" : "byte offsets differ"}.`,
            )}
      </p>
      {length > 0 && (
        <>
          <fieldset
            aria-label={tr("ページ移動", "Page navigation")}
            className="m-0 flex min-w-0 flex-wrap gap-1 border-0 p-0"
          >
            {navigation.map(({ label, target, selectDifference }) => (
              <button
                key={label}
                type="button"
                className={navigationAction}
                disabled={target === undefined}
                onClick={() => {
                  if (target === undefined) return;
                  const pageStart = target * pageBytes;
                  let offset = pageStart;
                  if (selectDifference) {
                    const pageEnd = Math.min(pageStart + pageBytes, length);
                    while (offset < pageEnd && left[offset] === right[offset])
                      offset++;
                    if (offset === pageEnd) offset = pageStart;
                  }
                  goToOffset(offset);
                }}
              >
                {label}
              </button>
            ))}
          </fieldset>
          <form
            className="flex flex-wrap items-center gap-2"
            onSubmit={(event) => {
              event.preventDefault();
              const value = offsetText.trim();
              const offset = /^(?:0x[0-9a-f]+|[0-9]+)$/iu.test(value)
                ? Number(value)
                : NaN;
              if (!Number.isSafeInteger(offset) || offset >= length) {
                setInvalidOffset(true);
                return;
              }
              goToOffset(offset);
            }}
          >
            <label className="flex min-w-0 items-center gap-2">
              {tr("オフセット", "Offset")}
              <input
                type="text"
                className="w-24 min-w-0 rounded border border-grove-line bg-grove-dark px-2 py-1 font-mono focus-visible:outline-2 focus-visible:outline-grove-green"
                value={offsetText}
                placeholder="0x0"
                aria-invalid={invalidOffset}
                aria-describedby={invalidOffset ? offsetErrorId : undefined}
                onChange={(event) => {
                  setOffsetText(event.currentTarget.value);
                  setInvalidOffset(false);
                }}
                onKeyDown={(event) => {
                  if (
                    event.key === "Enter" &&
                    (event.nativeEvent.isComposing || event.keyCode === 229)
                  )
                    event.preventDefault();
                }}
              />
            </label>
            <button type="submit" className={navigationAction}>
              {tr("移動", "Go")}
            </button>
          </form>
          {invalidOffset && (
            <p className="m-0" id={offsetErrorId} role="alert">
              {tr(
                `0 から ${hexOffset(length - 1)} までのオフセットを10進数か 0x 付きの16進数で入力してください。`,
                `Enter an offset from 0 to ${hexOffset(length - 1)} in decimal or in hexadecimal with a 0x prefix.`,
              )}
            </p>
          )}
          <output className="m-0 text-grove-dim">
            {tr(
              `${pageRange}（${page + 1} / ${pageCount} ページ）`,
              `${pageRange} (page ${page + 1} of ${pageCount})`,
            )}
          </output>
          {index.differentBytes > 0 && (
            <p className="m-0 text-grove-dim">
              {tr("下線は相違を示します。", "Underlined bytes differ.")}
              {left.length !== right.length &&
                tr(" EOF はファイルの終端です。", " EOF means end of file.")}
            </p>
          )}
          <section
            ref={scrollArea}
            aria-label={tr("バイトの比較表", "Byte comparison table")}
            // oxlint-disable-next-line jsx-a11y/no-noninteractive-tabindex -- Keyboard users need a focus target for scrolling the read-only table.
            tabIndex={0}
            className="min-h-32 min-w-0 overflow-auto rounded border border-grove-line bg-grove-dark focus-visible:outline-2 focus-visible:outline-grove-green"
          >
            <table className="w-full table-fixed border-collapse text-left font-mono text-xs">
              <colgroup>
                <col className="w-[10ch] sm:w-[11ch]" />
                <col />
                <col />
              </colgroup>
              <thead className="sticky top-0 bg-grove-dark">
                <tr>
                  <th scope="col" className="px-1 py-1 sm:px-2">
                    {tr("オフセット", "Offset")}
                  </th>
                  <th
                    scope="col"
                    className="border-l border-grove-line px-1 py-1 sm:px-2"
                  >
                    {tr("左", "Left")}
                  </th>
                  <th
                    scope="col"
                    className="border-l border-grove-line px-1 py-1 sm:px-2"
                  >
                    {tr("右", "Right")}
                  </th>
                </tr>
              </thead>
              <tbody>
                {Array.from(
                  { length: Math.ceil((end - start) / bytesPerRow) },
                  (_, row) => {
                    const rowStart = start + row * bytesPerRow;
                    const rowEnd = Math.min(rowStart + bytesPerRow, end);
                    const offsets = Array.from(
                      { length: rowEnd - rowStart },
                      (_, column) => rowStart + column,
                    );
                    const current =
                      rowStart <= currentOffset && currentOffset < rowEnd;
                    return (
                      <tr
                        key={rowStart}
                        ref={current ? currentRow : undefined}
                        aria-current={current ? "location" : undefined}
                        className={
                          current
                            ? "border-t border-grove-line bg-grove-sel/35"
                            : "border-t border-grove-line"
                        }
                      >
                        <th
                          scope="row"
                          className="whitespace-nowrap px-1 py-1 align-top font-normal text-grove-dim sm:px-2"
                        >
                          {hexOffset(rowStart)}
                        </th>
                        {[left, right].map((bytes, side) => {
                          const values = offsets.map((offset) => ({
                            offset,
                            hex: bytes[offset]
                              ?.toString(16)
                              .toUpperCase()
                              .padStart(2, "0"),
                            changed: left[offset] !== right[offset],
                          }));
                          const spokenValues = values.map(
                            ({ hex, changed }) => {
                              const value =
                                hex ?? tr("ファイルの終端", "End of file");
                              return changed
                                ? tr(`差分 ${value}`, `Changed ${value}`)
                                : value;
                            },
                          );
                          return (
                            <td
                              key={side}
                              aria-label={spokenValues.join(tr("、", ", "))}
                              className="border-l border-grove-line px-1 py-1 align-top sm:px-2"
                            >
                              <div className="grid grid-cols-4 gap-x-0.5 gap-y-0.5 sm:grid-cols-8 sm:gap-x-2">
                                {values.map(({ offset, hex, changed }) => (
                                  <span
                                    key={offset}
                                    className={
                                      changed
                                        ? "rounded bg-grove-green/25 text-center font-semibold text-grove-green underline underline-offset-2"
                                        : "text-center"
                                    }
                                  >
                                    {hex ?? "EOF"}
                                  </span>
                                ))}
                              </div>
                            </td>
                          );
                        })}
                      </tr>
                    );
                  },
                )}
              </tbody>
            </table>
          </section>
        </>
      )}
    </section>
  );
}
