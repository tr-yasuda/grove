import { tr } from "../../shared/ja.ts";
import type { Preview } from "./types.ts";

type IndexChange = Pick<Preview, "before" | "after" | "diff">;

export function IndexDiff({
  preview,
  afterLabel,
}: {
  preview: IndexChange;
  afterLabel: string;
}) {
  const heading = tr("インデックスの変更", "Index change");
  return (
    <>
      <dl className="m-0 grid grid-cols-2 gap-2 max-[420px]:grid-cols-1">
        <IndexEntry
          label={tr("操作前のインデックス", "Index before")}
          entry={preview.before}
        />
        <IndexEntry label={afterLabel} entry={preview.after} />
      </dl>
      <section aria-label={heading} className="grid min-w-0 gap-1">
        <h4 className="m-0 text-xs text-[#b8c6be]">{heading}</h4>
        <pre className="m-0 max-h-[28dvh] overflow-auto rounded border border-[#39483f] bg-[#0d110f] p-3 text-xs leading-5">
          {preview.diff ||
            tr("本文の差分はありません。", "No content difference.")}
        </pre>
      </section>
    </>
  );
}

function IndexEntry({
  label,
  entry,
}: {
  label: string;
  entry: IndexChange["before"];
}) {
  return (
    <div className="min-w-0 rounded border border-[#39483f] px-2 py-1.5">
      <dt className="text-xs text-[#b8c6be]">{label}</dt>
      <dd className="m-0 break-all font-mono text-xs leading-5">
        {entry ? (
          <>
            <span className="text-[#b8c6be]">{entry.mode}</span> {entry.oid}
          </>
        ) : (
          tr("ファイルなし", "No file")
        )}
      </dd>
    </div>
  );
}
