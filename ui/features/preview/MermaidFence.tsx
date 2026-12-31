import { useEffect, useRef, useState } from "react";
import { tr } from "../../shared/ja.ts";
import { editorAction } from "../editor/editorStyles.ts";
import MermaidWorker from "./mermaid.worker.ts?worker";
import type { MermaidWorkerReply } from "./mermaid.worker.ts";

const MERMAID_TIMEOUT_MS = 5_000;

type Result =
  | { kind: "loading" }
  | { kind: "failed" | "timedOut" | "tooLarge" }
  | { kind: "image"; url: string; width: number };

function message(kind: Exclude<Result["kind"], "image">) {
  switch (kind) {
    case "loading":
      return tr("図を描画中…", "Rendering diagram…");
    case "timedOut":
      return tr(
        "図の描画が5秒を超えたため停止しました。",
        "Diagram rendering stopped after five seconds.",
      );
    case "tooLarge":
      return tr(
        "図が大きすぎます。ソースを確認してください。",
        "The diagram is too large. Check its source.",
      );
    case "failed":
      return tr(
        "Mermaid の図を描画できませんでした。",
        "Could not render Mermaid diagram.",
      );
  }
}

const diagramAction = `${editorAction} h-auto! min-h-[25px] max-w-full whitespace-normal! wrap-anywhere text-[14px]`;

export function MermaidFence({
  source,
  open,
  toggle,
}: {
  source: string;
  open: boolean;
  toggle: () => void;
}) {
  const [result, setResult] = useState<Result>({ kind: "loading" });
  const [attempt, setAttempt] = useState(0);
  const toggleButton = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!open) return;
    let worker: Worker | undefined;
    let imageUrl: string | undefined;
    let pending = true;
    const timer = setTimeout(
      () => finish({ kind: "timedOut" }),
      MERMAID_TIMEOUT_MS,
    );
    function stop() {
      pending = false;
      clearTimeout(timer);
      worker?.terminate();
      worker = undefined;
    }
    function finish(next: Result) {
      stop();
      setResult(next);
    }
    try {
      worker = new MermaidWorker();
      worker.onmessage = ({
        data,
      }: MessageEvent<MermaidWorkerReply | null>) => {
        if (!pending) return;
        if (
          data?.kind !== "svg" ||
          typeof data.svg !== "string" ||
          !Number.isFinite(data.width)
        ) {
          finish({ kind: data?.kind === "tooLarge" ? "tooLarge" : "failed" });
          return;
        }
        // The browser disables scripts, links, and external resources in SVG image mode.
        try {
          imageUrl = URL.createObjectURL(
            new Blob([data.svg], { type: "image/svg+xml" }),
          );
          finish({ kind: "image", url: imageUrl, width: data.width });
        } catch {
          finish({ kind: "failed" });
        }
      };
      const fail = () => {
        if (pending) finish({ kind: "failed" });
      };
      worker.onerror = fail;
      worker.onmessageerror = fail;
      worker.postMessage(source);
    } catch {
      finish({ kind: "failed" });
    }
    return () => {
      stop();
      if (imageUrl) URL.revokeObjectURL(imageUrl);
    };
  }, [open, source, attempt]);

  const retry = open && result.kind !== "loading" && result.kind !== "image";
  return (
    <section className="my-[8px] rounded-[4px] border border-solid border-grove-line p-[6px]">
      <button
        ref={toggleButton}
        type="button"
        aria-expanded={open}
        className={diagramAction}
        onClick={() => {
          setResult({ kind: "loading" });
          toggle();
        }}
      >
        {open
          ? tr("Mermaid の図を閉じる", "Close Mermaid diagram")
          : tr("Mermaid の図を表示", "Show Mermaid diagram")}
      </button>
      {retry && (
        <button
          type="button"
          className={diagramAction}
          onClick={() => {
            toggleButton.current?.focus();
            setResult({ kind: "loading" });
            setAttempt(attempt + 1);
          }}
        >
          {tr("Mermaid の図を再試行", "Retry Mermaid diagram")}
        </button>
      )}
      {open &&
        (result.kind === "image" ? (
          <div className="my-1 overflow-x-auto">
            <img
              className="block max-w-none"
              width={result.width}
              src={result.url}
              alt={tr("Mermaid の図", "Mermaid diagram")}
              onError={() => setResult({ kind: "failed" })}
            />
          </div>
        ) : (
          <output className="my-2 block">{message(result.kind)}</output>
        ))}
      <details className="px-[5px]" open={!open || result.kind !== "image"}>
        <summary className="cursor-pointer text-[14px]">
          {tr("Mermaid のソース", "Mermaid source")}
        </summary>
        <pre className="overflow-auto">
          <code>{source}</code>
        </pre>
      </details>
    </section>
  );
}
