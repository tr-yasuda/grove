import { useState, useEffect, useCallback } from "react";
import type {
  ComparisonMode,
  FolderRow,
  FolderDetail,
} from "../../../src/modules/folderComparison/contract.ts";
import { tr } from "../../shared/ja.ts";
import { call } from "../../shared/bridge.ts";
import { shownStatus, statusLabel } from "./folderComparisonLabels.ts";
import { ReadOnlyDiff } from "./ReadOnlyDiff.tsx";
import { language } from "./monaco.ts";
import { editorError } from "./editorStyles.ts";

const rowReasons: Record<NonNullable<FolderRow["reason"]>, string> = {
  unsupported: tr(
    "比較に対応していない項目です。",
    "This type of entry cannot be compared.",
  ),
  unreadable: tr("項目を読み取れませんでした。", "Could not read this entry."),
  limit: tr("比較の上限に達しました。", "The comparison limit was reached."),
  changed: tr(
    "比較中に項目が変わりました。比較を再読み込みしてください。",
    "The entry changed during comparison. Reload the comparison.",
  ),
  nameEncoding: tr(
    "名前が UTF-8 ではないため、バイト表記で表示しています。",
    "The name is not valid UTF-8 and is shown as escaped bytes.",
  ),
  encoding: tr(
    "UTF-8 の本文として読み取れませんでした。",
    "Could not read the entry as UTF-8 text.",
  ),
  type: tr(
    "左右の項目の種類が異なります。",
    "The left and right entries have different types.",
  ),
};

const detailErrors = {
  changed: tr(
    "比較後にファイルが変わりました。比較を再読み込みしてください。",
    "The file changed after comparison. Reload the comparison.",
  ),
  binary: tr(
    "このファイルは UTF-8 の本文として表示できません。",
    "This file cannot be displayed as UTF-8 text.",
  ),
  large: tr(
    "本文が表示の上限を超えています。",
    "The file is too large to display.",
  ),
  unavailable: tr(
    "本文を読み取れませんでした。",
    "Could not read the file contents.",
  ),
};

const fileDate = new Intl.DateTimeFormat(tr("ja-JP", "en-GB"), {
  dateStyle: "short",
  timeStyle: "medium",
});
const fileSize = new Intl.NumberFormat(tr("ja-JP", "en-GB"));

function describeFile(side: FolderRow["left"]) {
  if (!side) return tr("ファイル情報なし", "No file information");
  const time = BigInt(side.modifiedNs);
  const second = 1_000_000_000n;
  const fraction = ((time % second) + second) % second;
  const date = fileDate.format(Number((time - fraction) / 1_000_000n));
  return `${fileSize.format(side.size)} B · ${date}.${fraction.toString().padStart(9, "0")}`;
}

export function ComparisonFile({
  session,
  revision,
  row,
  mode,
  swapped,
}: {
  session: string;
  revision: string;
  row: FolderRow;
  mode: ComparisonMode;
  swapped: boolean;
}) {
  const [detail, setDetail] = useState<FolderDetail>();
  const { id, reason } = row;

  useEffect(() => {
    if (reason && reason !== "encoding") return;
    let current = true;
    void call("readFolderDifference", session, revision, id).then(
      (next) => {
        if (current) setDetail(next);
      },
      () => {
        if (current) setDetail({ status: "unavailable" });
      },
    );
    return () => {
      current = false;
    };
  }, [id, reason, revision, session]);

  return (
    <>
      <div className="flex flex-wrap justify-between gap-2 text-grove-dim">
        <span>{statusLabel(shownStatus(row.status, swapped), mode)}</span>
        <span>
          {tr("左", "Left")} · {describeFile(swapped ? row.right : row.left)}
        </span>
        <span>
          {tr("右", "Right")} · {describeFile(swapped ? row.left : row.right)}
        </span>
      </div>
      {reason && <output>{rowReasons[reason]}</output>}
      {detail ? (
        detail.status === "ready" ? (
          <FilePreview
            key={String(swapped)}
            before={swapped ? detail.right : detail.left}
            after={swapped ? detail.left : detail.right}
            row={row}
            mode={mode}
            swapped={swapped}
          />
        ) : (
          <output className="text-grove-dim">
            {detailErrors[detail.status]}
          </output>
        )
      ) : (
        !reason && (
          <output className="text-grove-dim">
            {tr("本文を読み込み中…", "Reading file contents…")}
          </output>
        )
      )}
    </>
  );
}

function comparableText(text: string) {
  return text.replace(/^\uFEFF/u, "").replace(/\r\n?/gu, "\n");
}

function FilePreview({
  before,
  after,
  row,
  mode,
  swapped,
}: {
  before: string;
  after: string;
  row: FolderRow;
  mode: ComparisonMode;
  swapped: boolean;
}) {
  const [incomplete, setIncomplete] = useState(false);
  const markIncomplete = useCallback(() => setIncomplete(true), []);
  const fileLanguage = language(row.path);
  const status = shownStatus(row.status, swapped);
  const sameLines =
    row.status === "different" &&
    mode === "bytes" &&
    comparableText(before) === comparableText(after);
  return (
    <>
      {sameLines && (
        <p className="text-grove-dim">
          {tr(
            "バイトは異なりますが、BOM と改行形式を除く本文は同じです。",
            "The bytes differ, but the text matches after ignoring BOM and line endings.",
          )}
        </p>
      )}
      {incomplete ? (
        <p role="alert" className={editorError}>
          {tr(
            "本文の差分を最後まで計算できませんでした。",
            "Could not finish computing the text diff.",
          )}
        </p>
      ) : (
        <ReadOnlyDiff
          before={before}
          after={after}
          language={fileLanguage}
          path={row.path}
          originalLabel={
            status === "right"
              ? tr("左（ファイルなし）", "Left (no file)")
              : tr("左の本文", "Left contents")
          }
          modifiedLabel={
            status === "left"
              ? tr("右（ファイルなし）", "Right (no file)")
              : tr("右の本文", "Right contents")
          }
          onIncomplete={markIncomplete}
        />
      )}
    </>
  );
}
