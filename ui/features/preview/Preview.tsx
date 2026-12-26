import QueryWorker from "./query.worker.ts?worker";
import DOMPurify from "dompurify";
import { marked } from "marked";
import { useEffect, useRef, useState } from "react";
import { editorPanel } from "../editor/editorStyles.ts";
import { english, tr } from "../../shared/ja.ts";

const QUERY_TIMEOUT_MS = 5_000;

type Query = {
  error?: string;
  tables?: { columns: string[]; rows: string[][] }[];
};
export default function Preview({ text, sql }: { text: string; sql: boolean }) {
  const content = useRef<HTMLDivElement>(null);
  const [result, setResult] = useState<Query>({});
  useEffect(() => {
    if (!sql) {
      if (content.current) {
        try {
          const html = marked.parse(text, { async: false });
          content.current.replaceChildren(
            DOMPurify.sanitize(html, {
              RETURN_DOM_FRAGMENT: true,
              USE_PROFILES: { html: true },
              FORBID_TAGS: [
                "dialog",
                "details",
                "select",
                "textarea",
                "img",
                "form",
                "input",
                "style",
                "audio",
                "video",
                "button",
                "iframe",
                "object",
                "embed",
                "source",
                "link",
                "meta",
              ],
              FORBID_ATTR: [
                "autofocus",
                "contenteditable",
                "popover",
                "style",
                "href",
                "src",
                "id",
                "name",
                "class",
                "tabindex",
              ],
            }) ?? "",
          );
        } catch {
          content.current.textContent = tr(
            "Markdown を表示できませんでした。",
            "Could not render Markdown.",
          );
        }
      }
      return;
    }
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
  }, [text, sql]);
  return (
    <div
      className={`document-preview ${editorPanel} font-sans text-[14px] leading-[1.6] text-[#dbe4df]`}
      ref={content}
    >
      {sql && (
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
      )}
    </div>
  );
}
