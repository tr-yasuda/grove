import { tr } from "../../shared/ja.ts";
import type { SnapshotSide } from "../../../src/modules/preview/sqliteSnapshot.ts";

export const changeLabel = {
  added: tr("追加", "Added"),
  changed: tr("変更", "Changed"),
  removed: tr("削除", "Removed"),
};

export const changeColor = {
  added: "text-[#a9e0ba]",
  changed: "text-[#f3d592]",
  removed: "text-[#f4b2a7]",
};

export function describeComparisonSide(
  side: SnapshotSide | "both",
  message: string,
) {
  const label = {
    before: tr("比較元", "Before"),
    after: tr("比較先", "After"),
    both: tr("比較元と比較先", "Before and after"),
  }[side];
  return `${label} — ${message}`;
}

export function snapshotFileIssue(
  kind: "unsafe" | "changed" | "fileLimit" | "unreadable",
  side: SnapshotSide | "both",
) {
  const message = {
    unsafe: tr(
      "WAL またはジャーナルが不要な静止コピーを選び直してください。",
      "Choose a standalone snapshot without WAL or journal files.",
    ),
    changed: tr(
      "読み取り中にファイルまたは保存先が変わりました。コピーの作成が完了してから比較し直してください。",
      "The file or its directory changed while reading. Compare again once the copy is complete.",
    ),
    fileLimit: tr(
      "ファイルが 8 MiB の上限を超えています。",
      "The snapshot exceeds the 8 MiB file limit.",
    ),
    unreadable: tr(
      "ファイルを開けません。作業ツリー内にある通常ファイルを選んでください。",
      "Could not open the file. Choose a regular file in this worktree.",
    ),
  }[kind];
  return describeComparisonSide(side, message);
}

export function visibleName(name: string) {
  if (name && !/[\s"\\\p{Cc}\p{Cf}]/u.test(name)) return name;
  return JSON.stringify(name).replace(
    /[\s\p{Cc}\p{Cf}]/gu,
    (character) => `\\u{${character.codePointAt(0)?.toString(16)}}`,
  );
}
