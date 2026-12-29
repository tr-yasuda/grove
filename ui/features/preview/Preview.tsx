import QueryWorker from "./query.worker.ts?worker";
import { MarkdownPreview } from "./MarkdownPreview.tsx";
import { useEffect, useState } from "react";
import { editorPanel } from "../editor/editorStyles.ts";
import { english, tr } from "../../shared/ja.ts";

const QUERY_TIMEOUT_MS = 5_000;

type Query = {
  error?: string;
  tables?: { columns: string[]; rows: string[][] }[];
};
export default function Preview({ text, sql }: { text: string; sql: boolean }) {
  return (
    <div
      className={`document-preview ${editorPanel} font-sans text-[14px] leading-[1.6] text-[#dbe4df]`}
    >
      {sql ? (
        <SqlPreview text={text} />
      ) : (
        <MarkdownPreview key={text} text={text} />
      )}
    </div>
  );
}

function SqlPreview({ text }: { text: string }) {
  const [result, setResult] = useState<Query>({});
  useEffect(() => {
    const sqlWorker = new QueryWorker();
    const finish = (response: Query) => {
      setResult(response);
      clearTimeout(timer);
      sqlWorker.terminate();
    };
    const timer = setTimeout(
      () =>
        finish({
          error: tr(
            "実行時間が5秒を超えたため停止しました。",
            "Stopped after five seconds.",
          ),
        }),
      QUERY_TIMEOUT_MS,
    );
    sqlWorker.onmessage = (e) => finish(e.data);
    sqlWorker.onerror = (e) => finish({ error: e.message });
    sqlWorker.postMessage({ source: text, english });
    return () => {
      sqlWorker.terminate();
      clearTimeout(timer);
    };
  }, [text]);
  return (
    <>
      <small>
        {tr(
          "一時 SQLite ・ 実行ごとに初期化",
          "In-memory SQLite · reset on each run",
        )}
      </small>
      <pre>
        {result.error ??
          (result.tables
            ? result.tables.length
              ? ""
              : tr("実行完了", "Done")
            : tr("実行中…", "Running…"))}
      </pre>
      {result.tables?.map((table, i) => (
        <table key={JSON.stringify([i, table.columns])}>
          <thead>
            <tr>
              {table.columns.map((cell, j) => (
                <th key={JSON.stringify([cell, j])}>{cell}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {table.rows.map((row, j) => (
              <tr key={JSON.stringify([row, j])}>
                {row.map((cell, k) => (
                  <td key={JSON.stringify([cell, k])}>{cell}</td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      ))}
    </>
  );
}
