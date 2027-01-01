import { useCallback, useMemo, useRef, useState } from "react";
import { tr } from "../../shared/ja.ts";
import { Modal } from "../../shared/Modal.tsx";
import { editorError } from "./editorStyles.ts";
import { language } from "./monaco.ts";
import { ReadOnlyDiff } from "./ReadOnlyDiff.tsx";

const filePairs = [
  [0, 1],
  [0, 2],
  [1, 2],
] as const;

type Snapshot = { path: string; text: string };

function differentLineEndings(before: string, after: string) {
  const left = /\r\n?|\n/gu;
  const right = /\r\n?|\n/gu;
  while (left.test(before) && right.test(after)) {
    const a = left.lastIndex - 1;
    const b = right.lastIndex - 1;
    if (
      before[a] !== after[b] ||
      (before[a] === "\n" &&
        (before[a - 1] === "\r") !== (after[b - 1] === "\r"))
    )
      return true;
  }
  return false;
}

function compareFileFormats(before: string, after: string) {
  if (before === after)
    return tr(
      "ファイルの内容は同じです。",
      "The files have identical contents.",
    );

  const bomChanged = before.startsWith("\uFEFF") !== after.startsWith("\uFEFF");
  const endingsChanged = differentLineEndings(before, after);
  if (!bomChanged && !endingsChanged) return;
  if (!endingsChanged)
    return tr("UTF-8 BOM が異なります。", "The files differ in UTF-8 BOM.");
  if (!bomChanged)
    return tr("改行コードが異なります。", "The files differ in line endings.");
  return tr(
    "UTF-8 BOM と改行コードが異なります。",
    "The files differ in UTF-8 BOM and line endings.",
  );
}

export function CommandLineComparison({
  files,
  onClose,
}: {
  files: readonly Snapshot[];
  onClose: () => void;
}) {
  const title = tr("ファイルを比較", "Compare files");
  const [selection, setSelection] = useState({ pair: 0, swapped: false });
  const [first, second] = filePairs[selection.pair];
  const before = files[selection.swapped ? second : first];
  const after = files[selection.swapped ? first : second];
  return (
    <Modal title={title} close={onClose}>
      <section className="relative flex h-[min(700px,78vh)] w-[min(1200px,94vw)] min-w-0 flex-col gap-2 overflow-auto rounded border border-grove-line bg-grove-panel p-3 text-sm">
        <header className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="m-0 text-sm font-semibold">{title}</h2>
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              onClick={() =>
                setSelection((current) => ({
                  ...current,
                  swapped: !current.swapped,
                }))
              }
            >
              {tr("左右を入れ替え", "Swap sides")}
            </button>
            <button type="button" onClick={onClose}>
              {tr("比較を閉じる", "Close comparison")}
            </button>
          </div>
        </header>
        {files.length === 3 && (
          <label className="flex min-w-0 flex-wrap items-center gap-2 text-xs">
            <span className="text-grove-dim">
              {tr("比較するファイルの組み合わせ", "File pair")}
            </span>
            <select
              className="w-full min-w-0 flex-1 basis-56 rounded border border-grove-line bg-grove-dark px-2 py-1"
              value={selection.pair}
              onChange={(event) =>
                setSelection({
                  pair: event.currentTarget.selectedIndex,
                  swapped: false,
                })
              }
            >
              {filePairs.map(([left, right], index) => (
                <option key={index} value={index}>
                  {left + 1} ↔ {right + 1} · {files[left].path} ↔{" "}
                  {files[right].path}
                </option>
              ))}
            </select>
          </label>
        )}
        <FilePairDiff
          key={`${selection.pair}:${selection.swapped}`}
          before={before}
          after={after}
        />
      </section>
    </Modal>
  );
}

function FilePairDiff({
  before,
  after,
}: {
  before: Snapshot;
  after: Snapshot;
}) {
  const [incomplete, setIncomplete] = useState(false);
  const result = useRef<HTMLElement>(null);
  const onIncomplete = useCallback(() => {
    if (result.current?.contains(document.activeElement))
      result.current.focus();
    setIncomplete(true);
  }, []);
  const formatStatus = useMemo(
    () => compareFileFormats(before.text, after.text),
    [before.text, after.text],
  );

  return (
    <section
      ref={result}
      aria-label={tr("差分", "Diff")}
      tabIndex={-1}
      className="flex min-h-36 min-w-0 flex-1 flex-col gap-2"
    >
      {formatStatus && (
        <output className="text-xs text-grove-dim">{formatStatus}</output>
      )}
      {incomplete ? (
        <div className="grid min-w-0 gap-2 rounded border border-grove-line p-2">
          <p role="alert" className={editorError}>
            {tr(
              "差分を最後まで計算できませんでした。",
              "Could not finish computing the diff.",
            )}
          </p>
          <div className="grid grid-cols-2 gap-2 text-xs text-grove-dim">
            <code className="wrap-anywhere">{before.path}</code>
            <code className="wrap-anywhere">{after.path}</code>
          </div>
          <button
            type="button"
            className="justify-self-start"
            onClick={() => {
              result.current?.focus();
              setIncomplete(false);
            }}
          >
            {tr("再試行", "Retry")}
          </button>
        </div>
      ) : (
        <ReadOnlyDiff
          before={before.text}
          after={after.text}
          oldPath={before.path}
          path={after.path}
          originalLanguage={language(before.path)}
          language={language(after.path)}
          originalLabel={before.path}
          modifiedLabel={after.path}
          onIncomplete={onIncomplete}
        />
      )}
    </section>
  );
}
