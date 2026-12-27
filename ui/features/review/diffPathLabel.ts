import { tr } from "../../shared/ja.ts";

const fileStatuses = new Map([
  ["A", tr("追加", "Added")],
  ["D", tr("削除", "Deleted")],
  ["R", tr("改名", "Renamed")],
  ["C", tr("コピー", "Copied")],
  ["M", tr("変更", "Modified")],
  ["T", tr("種類変更", "Type changed")],
]);

export function displayDiffPath(path: string) {
  // Native option labels collapse consecutive spaces and control characters.
  // Keep the original path as the selected value and display its escapes.
  return JSON.stringify(path)
    .slice(1, -1)
    .replace(/[\p{White_Space}\p{Cc}\p{Cf}]/gu, (character) => {
      const codePoint = character.codePointAt(0)!;
      const hex = codePoint.toString(16);
      return codePoint <= 0xffff
        ? "\\u" + hex.padStart(4, "0")
        : "\\u{" + hex + "}";
    });
}

export function fileChangeLabel(change: {
  path: string;
  oldPath: string;
  status: string;
}) {
  const path = displayDiffPath(change.path);
  const name =
    change.path === change.oldPath
      ? path
      : `${displayDiffPath(change.oldPath)} → ${path}`;
  return `${fileStatuses.get(change.status) ?? change.status} · ${name}`;
}
