import { lazy, Suspense } from "react";
import { english, tr } from "../../shared/ja.ts";
import { checkpointTextFormat } from "../editor/checkpointTextFormat.ts";
import type { DiffReviewProps } from "./DiffReview.tsx";

const DiffReview = lazy(async () => {
  try {
    if (!english) await import("monaco-editor/nls/lang/ja.js");
    return { default: (await import("./DiffReview.tsx")).DiffReview };
  } catch {
    return { default: UnavailableDiff };
  }
});

function UnavailableDiff() {
  return (
    <p role="alert">
      {tr(
        "差分表示を読み込めませんでした。作業を保存してから Grove を再起動してください。",
        "Could not load the diff viewer. Save your work and restart Grove.",
      )}
    </p>
  );
}

export function ReadOnlyReviewDiff({
  file,
  before,
  after,
  label,
  revisionKey,
}: {
  file: {
    path: string;
    oldPath?: string;
    status: string;
    modeChange?: DiffReviewProps["modeChange"];
  };
  before: string;
  after: string;
  label: string;
  revisionKey: string;
}) {
  return (
    <>
      {file.status !== "A" && file.status !== "D" && (
        <TextFormat before={before} after={after} />
      )}
      <section
        aria-label={label}
        className="flex h-[min(42vh,420px)] min-h-36 min-w-0 flex-col overflow-hidden rounded border border-grove-line"
      >
        <Suspense
          fallback={
            <output>{tr("差分を読み込み中…", "Loading the diff…")}</output>
          }
        >
          <DiffReview
            before={before}
            after={after}
            modeChange={file.modeChange}
            path={file.path}
            oldPath={file.oldPath}
            revisionKey={revisionKey}
            split={false}
          />
        </Suspense>
      </section>
    </>
  );
}

function formatLabel({ bom, ending }: ReturnType<typeof checkpointTextFormat>) {
  const endings =
    ending === "mixed"
      ? tr("改行が混在", "mixed endings")
      : (ending ?? tr("改行なし", "no line endings"));
  return `${endings} · ${bom ? tr("BOM あり", "BOM") : tr("BOM なし", "no BOM")}`;
}

function TextFormat({ before, after }: { before: string; after: string }) {
  const original = checkpointTextFormat(before);
  const modified = checkpointTextFormat(after);
  if (original.bom === modified.bom && original.ending === modified.ending)
    return null;

  return (
    <output
      className="flex flex-wrap gap-x-3 gap-y-1 text-xs text-grove-dim"
      aria-label={tr("本文の形式", "Text format")}
    >
      <span>
        {tr("変更前", "Before")} {formatLabel(original)}
      </span>
      <span aria-hidden="true">→</span>
      <span>
        {tr("変更後", "After")} {formatLabel(modified)}
      </span>
      <span>
        {tr(
          "件数は本文の変更箇所を示します。",
          "The count shows changed sections of text.",
        )}
      </span>
    </output>
  );
}
