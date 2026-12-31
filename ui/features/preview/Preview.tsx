import QueryWorker from "./query.worker.ts?worker";
import { MarkdownPreview } from "./MarkdownPreview.tsx";
import {
  MarkdownTextSizeSelect,
  useMarkdownTextSize,
} from "./MarkdownTextSize.tsx";
import { QueryResultTable } from "./QueryResultTable.tsx";
import type { QueryResponse } from "./queryResult.ts";
import { useEffect, useRef, useState } from "react";
import { editorPanel } from "../editor/editorStyles.ts";
import { english, tr } from "../../shared/ja.ts";

const QUERY_TIMEOUT_MS = 5_000;

export default function Preview({ text, sql }: { text: string; sql: boolean }) {
  if (!sql) return <MarkdownOutput text={text} />;
  return (
    <div
      className={`document-preview ${editorPanel} font-sans text-[14px] leading-[1.6] text-[#dbe4df] has-[[data-query-chart]]:max-h-1/2`}
    >
      <SqlPreview key={text} text={text} />
    </div>
  );
}

function MarkdownOutput({ text }: { text: string }) {
  const panel = useRef<HTMLDivElement>(null);
  const [textSize, changeTextSize] = useMarkdownTextSize(panel);
  return (
    <div className="flex min-h-0 max-h-[40%] flex-col border-0 border-t border-solid border-[#3c4d45] bg-[#141b18]">
      <div className="shrink-0 px-3">
        <MarkdownTextSizeSelect size={textSize} changeSize={changeTextSize} />
      </div>
      <div
        ref={panel}
        className="document-preview min-h-0 overflow-auto wrap-anywhere px-[14px] py-[9px] font-sans text-[14px] leading-[1.6] text-[#dbe4df]"
      >
        <MarkdownPreview key={text} text={text} textSize={textSize} />
      </div>
    </div>
  );
}

function SqlPreview({ text }: { text: string }) {
  const [result, setResult] = useState<QueryResponse>();
  useEffect(() => {
    const sqlWorker = new QueryWorker();
    let active = true;
    function stop() {
      active = false;
      clearTimeout(timer);
      sqlWorker.terminate();
    }
    function finish(response: QueryResponse) {
      if (!active) return;
      stop();
      setResult(response);
    }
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
    sqlWorker.onmessage = (event: MessageEvent<QueryResponse>) =>
      finish(event.data);
    sqlWorker.onerror = (event) => finish({ error: event.message });
    sqlWorker.postMessage({ source: text, english });
    return () => {
      if (active) stop();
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
      {(!result || "error" in result || !result.tables.length) && (
        <output className="block whitespace-pre-wrap">
          {!result
            ? tr("実行中…", "Running…")
            : "error" in result
              ? result.error
              : tr("実行完了", "Done")}
        </output>
      )}
      {result &&
        "tables" in result &&
        result.tables.map((table, index) => (
          <QueryResultTable key={index} table={table} index={index} />
        ))}
    </>
  );
}
