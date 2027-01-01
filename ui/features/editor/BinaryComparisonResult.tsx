import { useEffect, useState } from "react";
import { tr } from "../../shared/ja.ts";
import { editorError } from "./editorStyles.ts";
import { BinaryDiffView } from "./BinaryDiffView.tsx";
import { indexInWorker, type BinaryIndex } from "./binaryDiff.ts";

export function BinaryComparisonResult({
  left,
  right,
  swapped = false,
  errorMessage,
}: {
  left: Uint8Array;
  right: Uint8Array;
  swapped?: boolean;
  errorMessage: string;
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
        {errorMessage}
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
