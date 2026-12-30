import { tr } from "../../shared/ja.ts";

const details = new Map([
  [
    "stale",
    tr(
      "HEAD、対象ファイル、またはインデックスが変わりました。現在の状態を確認し、差分を開き直してください。",
      "HEAD, the file, or the index changed. Check the current state and open a fresh preview.",
    ),
  ],
  [
    "attributes",
    tr(
      "ステージ済みの .gitattributes が変わっています。Git 2.43 以降に更新するか、ターミナルで差分を確認してください。",
      "Staged .gitattributes changed. Use Git 2.43 or newer, or review the changes in the terminal.",
    ),
  ],
  [
    "unsupported",
    tr(
      "ファイルの種類、インデックスの状態、または Git の変換設定が対応範囲外です。ターミナルで確認してください。",
      "The file type, index entry, or Git conversion settings are unsupported. Check the file in the terminal.",
    ),
  ],
  [
    "encoding",
    tr(
      "通常の UTF-8 テキストファイルが対象です。バイナリや別の文字コードのファイルはターミナルで確認してください。",
      "Staging here supports regular UTF-8 text files. Check binary files and other encodings in the terminal.",
    ),
  ],
  [
    "too-large",
    tr(
      "ファイルが大きいため、プレビューを表示できません。ターミナルで差分を確認してください。",
      "The file is too large to preview here. Check the diff in the terminal.",
    ),
  ],
  [
    "conflict",
    tr(
      "レビューの「Git の競合」から競合を解決して、一覧を更新してください。",
      "Resolve the file in Git conflicts from the review toolbar, then refresh the list.",
    ),
  ],
  [
    "busy",
    tr(
      "利用できるのは、実行中のターンがなくアーカイブされていないセッションです。",
      "Use an unarchived session with no turn in progress.",
    ),
  ],
  [
    "locked",
    tr(
      "別の操作がインデックスを使用しています。その操作が終わったら一覧を更新し、差分を確認してください。",
      "Another operation is using the index. Refresh the list and review the diff when it finishes.",
    ),
  ],
  [
    "unknown-outcome",
    tr(
      "中断した操作の結果はターミナルで GIT_OPTIONAL_LOCKS=0 git status を実行して確認してください。以前ステージされていた版の参照は refs/ade/file-stage/ に残っています。",
      "Run GIT_OPTIONAL_LOCKS=0 git status in the terminal to check the interrupted operation. refs/ade/file-stage/ retains references to previously staged versions.",
    ),
  ],
]);

export function describeStageFailure(error: unknown, fallback: string) {
  const message = error instanceof Error ? error.message : "";
  const tag = /(?:^|\bError: )\[file-stage:([a-z-]+)\]/u.exec(message)?.[1];
  return (tag && details.get(tag)) || fallback;
}
