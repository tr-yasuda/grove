import type { GitRevisionContent } from "../../../src/modules/git/revisionContents.ts";
import { english, tr } from "../../shared/ja.ts";

const byteCount = new Intl.NumberFormat(english ? "en" : "ja");

export function GitRevisionSide({
  side,
  label,
  path,
}: {
  side: GitRevisionContent;
  label: string;
  path: string;
}) {
  const description = {
    absent: tr("ファイルなし", "No file"),
    file: tr("通常ファイル", "Regular file"),
    symlink: tr("シンボリックリンク", "Symbolic link"),
    submodule: tr("サブモジュール", "Submodule"),
    missing: tr(
      "オブジェクトがローカルにありません",
      "Object is missing locally",
    ),
    large: tr("8 MiB を超えています", "Larger than 8 MiB"),
  }[side.kind];
  const size =
    "bytes" in side
      ? side.bytes.length
      : "size" in side
        ? side.size
        : undefined;
  return (
    <section
      aria-label={label}
      className="min-w-0 rounded border border-grove-line px-2 py-1 text-xs text-grove-dim"
    >
      <div>{label}</div>
      {side.kind !== "absent" && (
        <code className="block whitespace-pre-wrap wrap-anywhere">
          <bdi>{path}</bdi>
        </code>
      )}
      <div className="flex flex-wrap gap-x-2">
        <span>{description}</span>
        {size !== undefined && <span>{byteCount.format(size)} B</span>}
      </div>
      {(side.kind === "missing" ||
        side.kind === "large" ||
        side.kind === "submodule") && (
        <code className="block wrap-anywhere">{side.id}</code>
      )}
    </section>
  );
}
