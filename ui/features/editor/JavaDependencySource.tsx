import { useLayoutEffect, useRef } from "react";
import type {
  JavaDefinition,
  JavaSourceResult,
} from "../../../src/modules/lsp/contracts.ts";
import { tr } from "../../shared/ja.ts";
import { editorAction } from "./editorStyles.ts";

export function JavaDependencySource({
  target,
  result,
  close,
}: {
  target: JavaDefinition;
  result: JavaSourceResult | undefined;
  close: () => void;
}) {
  const section = useRef<HTMLElement>(null);
  useLayoutEffect(() => section.current?.focus(), [target]);
  useLayoutEffect(() => {
    const preview = section.current;
    if (!preview) return;
    function dismiss(event: KeyboardEvent) {
      if (event.key !== "Escape" || event.isComposing) return;
      event.stopPropagation();
      close();
    }
    preview.addEventListener("keydown", dismiss);
    return () => preview.removeEventListener("keydown", dismiss);
  }, [close]);

  return (
    <section
      aria-label={tr("依存クラスの内容", "Dependency class contents")}
      className="my-2 min-w-0 rounded border border-grove-line bg-[#121514] p-2"
      ref={section}
      tabIndex={-1}
    >
      <header className="flex flex-wrap items-center gap-2">
        <span className="min-w-0 flex-1 font-mono wrap-anywhere">
          {target.label}
        </span>
        <span className="text-[#a5b2ad]">
          {tr("読み取り専用", "Read-only")}
        </span>
        <button type="button" className={editorAction} onClick={close}>
          {tr("閉じる", "Close")}
        </button>
      </header>
      {result?.kind === "source" ? (
        <Source text={result.text} line={result.range?.start.line} />
      ) : result ? (
        <p role="alert" className="my-1 text-[#ffaaa2]">
          {result.kind === "limit"
            ? tr(
                "クラスの内容が 1 MiB を超えています。",
                "The class contents exceed 1 MiB.",
              )
            : result.kind === "stale"
              ? tr(
                  "定義をもう一度検索してください。",
                  "Find the definition again.",
                )
              : tr(
                  "クラスの内容を取得できませんでした。依存の設定を確認し、候補をもう一度選んでください。",
                  "Could not load the class contents. Check the dependency configuration and select the result again.",
                )}
        </p>
      ) : (
        <output className="block">
          {tr("クラスの内容を取得しています…", "Loading class contents…")}
        </output>
      )}
    </section>
  );
}

function Source({ text, line }: { text: string; line?: number }) {
  const source = useRef<HTMLElement>(null);
  const declaration = useRef<HTMLElement>(null);
  const lines = text.split(/\r\n|\n|\r/);
  useLayoutEffect(() => {
    const pre = source.current;
    const row = declaration.current;
    if (pre && row) {
      pre.scrollTop = row.offsetTop - pre.clientHeight / 2;
      row.scrollIntoView?.({ block: "nearest", inline: "nearest" });
    }
  }, [line, text]);

  return (
    <section
      ref={source}
      aria-label={tr("Java の本文", "Java source")}
      className="relative mt-2 mb-0 max-h-[min(20rem,45vh)] min-w-0 overflow-auto rounded border border-grove-line p-2"
    >
      <pre className="m-0">
        <code>
          {line === undefined ? (
            text
          ) : (
            <>
              {lines
                .slice(0, line)
                .map((row) => row + "\n")
                .join("")}
              <mark ref={declaration} className="bg-[#285244] text-[#eef7f2]">
                {lines[line]}
              </mark>
              {lines
                .slice(line + 1)
                .map((row) => "\n" + row)
                .join("")}
            </>
          )}
        </code>
      </pre>
    </section>
  );
}
