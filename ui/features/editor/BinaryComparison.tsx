import { selectedBinaryVersion } from "../../shared/bridge.ts";
import { useEffect, useId, useState } from "react";
import { ja, tr } from "../../shared/ja.ts";
import { Modal } from "../../shared/Modal.tsx";
import { BinaryDiffView } from "./BinaryDiffView.tsx";
import { indexInWorker, type BinaryIndex } from "./binaryDiff.ts";
import { editorError } from "./editorStyles.ts";

// 編集用ファイルと同じ上限で、左右のスナップショットと Worker のコピーを保持する。
const maxFileBytes = 8 * 1024 * 1024;
const readTimeoutMs = 15_000;
type Input =
  | { state: "reading"; file: File }
  | { state: "ready"; file: File; bytes: Uint8Array }
  | { state: "error"; message: string };
type Side = "left" | "right";

function useFileInput() {
  const [input, setInput] = useState<Input>();
  useEffect(() => {
    if (input?.state !== "reading") return;
    const file = input.file;
    const reader = new FileReader();
    let current = true;
    const fail = () => {
      if (!current) return;
      current = false;
      reader.abort();
      setInput({
        state: "error",
        message: tr(
          "読み取れませんでした。リンクではない通常ファイルを選び直してください。",
          "Could not read this file. Choose a regular file that is not a link.",
        ),
      });
    };
    let version: string | undefined;
    reader.onload = () => {
      const result = reader.result;
      if (!(result instanceof ArrayBuffer) || result.byteLength !== file.size) {
        fail();
        return;
      }
      void selectedBinaryVersion(file)
        .then((latest) => {
          if (!current) return;
          if (!latest || latest !== version) {
            fail();
            return;
          }
          current = false;
          setInput({ state: "ready", file, bytes: new Uint8Array(result) });
        })
        .catch(fail);
    };
    reader.onerror = fail;
    const deadline = setTimeout(fail, readTimeoutMs);
    void selectedBinaryVersion(file)
      .then((allowed) => {
        if (!current) return;
        if (!allowed) {
          fail();
          return;
        }
        version = allowed;
        reader.readAsArrayBuffer(file.slice(0, maxFileBytes + 1));
      })
      .catch(fail);
    return () => {
      current = false;
      clearTimeout(deadline);
      reader.onload = null;
      reader.onerror = null;
      reader.abort();
    };
  }, [input]);
  function select(files: FileList) {
    const file = files[0];
    if (!file || files.length !== 1)
      setInput({
        state: "error",
        message: tr("ファイルを1件だけ指定してください。", "Choose one file."),
      });
    else if (file.size > maxFileBytes)
      setInput({
        state: "error",
        message: tr(
          "8 MiB 以下のファイルを選んでください。",
          "Choose a file of 8 MiB or less.",
        ),
      });
    else setInput({ state: "reading", file });
  }
  return { input, select };
}

function ComparisonInput({
  side,
  source,
}: {
  side: Side;
  source: ReturnType<typeof useFileInput>;
}) {
  const { input, select } = source;
  const description = useId();
  const title =
    side === "left"
      ? tr("左のファイル", "Left file")
      : tr("右のファイル", "Right file");
  return (
    <label className="relative flex min-w-0 cursor-pointer flex-col gap-1 rounded border border-grove-line p-2 focus-within:outline-2 focus-within:outline-grove-green">
      <span className="flex flex-wrap justify-between gap-1">
        {title}
        <span className="rounded bg-grove-sel px-2">
          {tr("選択…", "Choose…")}
        </span>
      </span>
      <input
        onDragOver={(event) => event.preventDefault()}
        onDrop={(event) => {
          event.preventDefault();
          select(event.dataTransfer.files);
        }}
        type="file"
        aria-label={title}
        aria-describedby={description}
        data-dialog-initial-focus={side === "left" ? true : undefined}
        className="absolute inset-0 h-full w-full cursor-pointer opacity-0"
        onChange={(event) => {
          const files = event.currentTarget.files;
          if (files?.length) select(files);
          event.currentTarget.value = "";
        }}
      />
      <span id={description} aria-live="polite">
        {input?.state === "error" ? (
          <span role="alert" className={editorError}>
            {input.message}
          </span>
        ) : input ? (
          <span className="wrap-anywhere text-grove-dim">
            <bdi>{input.file.name}</bdi> · {input.file.size.toLocaleString()} B{" "}
            {input.state === "reading" && tr("読み込み中…", "Reading…")}
          </span>
        ) : (
          <span className="text-grove-dim">
            {tr("ここにドロップ", "Drop a file here")}
          </span>
        )}
      </span>
    </label>
  );
}

function IndexedPair({
  left,
  right,
  swapped,
}: {
  left: Uint8Array;
  right: Uint8Array;
  swapped: boolean;
}) {
  const [index, setIndex] = useState<BinaryIndex | "failed">();
  useEffect(() => {
    const controller = new AbortController();
    void indexInWorker(left, right, controller.signal).then(
      (value) => {
        if (!controller.signal.aborted) setIndex(value);
      },
      () => {
        if (!controller.signal.aborted) setIndex("failed");
      },
    );
    return () => controller.abort();
  }, [left, right]);
  if (!index) return <output>{tr("比較中…", "Comparing…")}</output>;
  if (index === "failed")
    return (
      <p role="alert" className={editorError}>
        {tr(
          "比較を完了できませんでした。ファイルを選び直してください。",
          "Could not finish the comparison. Choose the files again.",
        )}
      </p>
    );
  return (
    <BinaryDiffView
      left={swapped ? right : left}
      right={swapped ? left : right}
      index={index}
    />
  );
}

export function BinaryComparison({ onClose }: { onClose: () => void }) {
  const title = ja("Compare binary files");
  const left = useFileInput();
  const right = useFileInput();
  const [swapped, setSwapped] = useState(false);
  return (
    <Modal title={title} close={onClose}>
      <section
        className="relative flex max-h-[90vh] w-[min(1160px,94vw)] min-w-0 flex-col gap-3 overflow-auto rounded border border-grove-line bg-grove-panel p-3 text-sm"
        onDragOver={(event) => event.preventDefault()}
        onDrop={(event) => event.preventDefault()}
      >
        <header className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="m-0 text-sm font-semibold">{title}</h2>
          <div className="flex flex-wrap gap-2">
            <button type="button" onClick={() => setSwapped(!swapped)}>
              {tr("左右を入れ替え", "Swap sides")}
            </button>
            <button type="button" onClick={onClose}>
              {tr("比較を閉じる", "Close comparison")}
            </button>
          </div>
        </header>
        <p className="m-0 text-grove-dim">
          {tr(
            "各側に 8 MiB 以下のファイルを指定します。選択時に読み込んだ内容を比較します。",
            "Choose a file of up to 8 MiB on each side. The comparison uses the bytes read when selected.",
          )}
        </p>
        <div className="grid grid-cols-2 gap-2 max-[540px]:grid-cols-1">
          <ComparisonInput side="left" source={swapped ? right : left} />
          <ComparisonInput side="right" source={swapped ? left : right} />
        </div>
        {left.input?.state === "ready" && right.input?.state === "ready" && (
          <IndexedPair
            left={left.input.bytes}
            right={right.input.bytes}
            swapped={swapped}
          />
        )}
      </section>
    </Modal>
  );
}
