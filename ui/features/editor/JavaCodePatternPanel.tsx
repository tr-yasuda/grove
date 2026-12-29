import { editor, Range } from "monaco-editor/editor/editor.api.js";
import { useLayoutEffect, useRef, useState, type RefObject } from "react";
import type { JavaCodePatternReply } from "../../../src/modules/java/javaCodePatternChecks.ts";
import type {
  JavaCodePatternQuery,
  JavaCodePatternRange,
} from "../../../src/modules/java/javaCodePatternContract.ts";
import { call } from "../../shared/bridge.ts";
import { tr } from "../../shared/ja.ts";
import { isCompositionKey } from "../settings/keyboard.ts";
import { EditPreview } from "./EditPreview.tsx";
import { editorAction, editorPanel } from "./editorStyles.ts";
import { applyPreviewEdits } from "./formattingEdits.ts";

const MAX_SOURCE_BYTES = 512 * 1024;
const MAX_EXPRESSION_BYTES = 4 * 1024;
const MAX_EXCERPT_CODE_UNITS = 120;

type Snapshot = {
  model: editor.ITextModel;
  version: number;
  text: string;
};
type Results = {
  snapshot: Snapshot;
  pattern: string;
  ranges: JavaCodePatternRange[];
  limited: boolean;
};
type Preview = {
  snapshot: Snapshot;
  text: string;
};
type Message =
  | Exclude<JavaCodePatternReply["kind"], "matches" | "preview">
  | "changed"
  | "failed"
  | "unchanged"
  | "applied";

export function javaCodePatternLabel() {
  return tr("構文検索", "Code pattern search");
}

function statusText(message: Message) {
  switch (message) {
    case "source-syntax":
      return tr(
        "本文の Java 構文を修正してから検索してください。",
        "Fix the Java syntax in this file, then search again.",
      );
    case "pattern-syntax":
      return tr(
        "対応する Java の式を1つ入力してください。",
        "Enter one supported Java expression.",
      );
    case "replacement-syntax":
      return tr(
        "置換式には対応する Java の式を1つ入力してください。",
        "Enter one supported Java expression for the replacement.",
      );
    case "unbound-placeholder":
      return tr(
        "置換式には検索式で指定した名前を使ってください。",
        "Use names from the search expression in the replacement.",
      );
    case "unsafe-replacement":
      return tr(
        "置換後の式の構造を確認できません。必要な箇所を丸括弧で囲み、差分を確認し直してください。",
        "The replacement expression could not be verified. Add parentheses where needed and review the difference again.",
      );
    case "selection":
      return tr(
        "重複しない検索結果を選び直してください。",
        "Select search results that do not overlap.",
      );
    case "limit":
      return tr(
        "本文は512 KiB、各式は4 KiBまでです。",
        "The file limit is 512 KiB and each expression is limited to 4 KiB.",
      );
    case "replacement-limit":
      return tr(
        "置換後の本文が512 KiBを超えます。対象箇所を減らすか、置換式を短くしてください。",
        "The file would exceed 512 KiB. Select fewer matches or shorten the replacement.",
      );
    case "depth-limit":
      return tr(
        "式の入れ子が深く、JDK で解析できません。式を分けてからやり直してください。",
        "The expressions are too deeply nested for the JDK. Break up the expression and try again.",
      );
    case "jdk":
      return tr(
        "JDK 17 以降の java を PATH に追加してください。",
        "Add java from JDK 17 or later to PATH.",
      );
    case "busy":
      return tr(
        "実行中の Java 構文検索が終わってから再試行してください。",
        "Retry after the current Java pattern search finishes.",
      );
    case "cancelled":
      return tr("構文検索を中止しました。", "Code pattern search was stopped.");
    case "changed":
      return tr(
        "本文が変わりました。検索し直してください。",
        "The file changed. Search again.",
      );
    case "failed":
      return tr(
        "Java の構文を確認できませんでした。JDK と本文を確認してください。",
        "Could not check Java syntax. Check the JDK and file.",
      );
    case "unchanged":
      return tr(
        "選んだ置換による変更はありません。",
        "The selected replacements make no changes.",
      );
    case "applied":
      return tr(
        "置換を適用しました。エディターで元に戻せます。",
        "Replacements applied. You can undo them in the editor.",
      );
  }
}

function overlaps(left: JavaCodePatternRange, right: JavaCodePatternRange) {
  return left.start < right.end && right.start < left.end;
}

export function JavaCodePatternPanel({
  id,
  path,
  editorRef,
  canReplace,
  close,
}: {
  id: string;
  path: string;
  editorRef: RefObject<editor.IStandaloneCodeEditor | null>;
  canReplace: boolean;
  close: () => void;
}) {
  const patternInput = useRef<HTMLTextAreaElement>(null);
  const active = useRef<string>(undefined);
  const inspected = useRef<Snapshot>(undefined);
  const [pattern, setPattern] = useState("");
  const [replacement, setReplacement] = useState("");
  const [results, setResults] = useState<Results>();
  const [selected, setSelected] = useState<JavaCodePatternRange[]>([]);
  const [preview, setPreview] = useState<Preview>();
  const [pending, setPending] = useState<"search" | "preview">();
  const [message, setMessage] = useState<Message>();

  useLayoutEffect(() => {
    patternInput.current?.focus();
    const pane = editorRef.current;
    function invalidate() {
      if (!inspected.current) return;
      inspected.current = undefined;
      stopRequest();
      setPending(undefined);
      setResults(undefined);
      setSelected([]);
      setPreview(undefined);
      setMessage("changed");
    }
    const content = pane?.onDidChangeModelContent(invalidate);
    const model = pane?.onDidChangeModel(invalidate);
    return () => {
      content?.dispose();
      model?.dispose();
      stopRequest();
    };
  }, [editorRef]);

  function current(snapshot: Snapshot) {
    const model = editorRef.current?.getModel();
    return (
      model === snapshot.model && model.getVersionId() === snapshot.version
    );
  }

  async function inspect(snapshot: Snapshot, query: JavaCodePatternQuery) {
    const encoder = new TextEncoder();
    if (
      encoder.encode(query.text).byteLength > MAX_SOURCE_BYTES ||
      encoder.encode(query.pattern).byteLength > MAX_EXPRESSION_BYTES ||
      (query.replace &&
        encoder.encode(query.replace.expression).byteLength >
          MAX_EXPRESSION_BYTES)
    ) {
      setMessage("limit");
      return;
    }
    const id = crypto.randomUUID();
    active.current = id;
    inspected.current = snapshot;
    setMessage(undefined);
    setPending(query.replace ? "preview" : "search");
    const reply = await call(
      "javaCodePattern",
      id,
      path.split("/").at(-1) ?? path,
      query,
    ).catch((): { kind: "failed" } => ({ kind: "failed" }));
    if (active.current !== id) return;
    active.current = undefined;
    setPending(undefined);
    if (!current(snapshot)) {
      setMessage("changed");
      return;
    }
    if (reply.kind === "matches") {
      setResults({
        snapshot,
        pattern: query.pattern,
        ranges: reply.matches,
        limited: reply.limited,
      });
      return;
    }
    if (reply.kind === "preview") {
      const parts: string[] = [];
      let previous = 0;
      for (const edit of reply.edits) {
        parts.push(snapshot.text.slice(previous, edit.start), edit.text);
        previous = edit.end;
      }
      parts.push(snapshot.text.slice(previous));
      const text = parts.join("");
      if (text === snapshot.text) setMessage("unchanged");
      else setPreview({ snapshot, text });
      return;
    }
    setMessage(reply.kind);
  }

  function stopRequest() {
    const id = active.current;
    active.current = undefined;
    if (id) void call("cancelJavaCodePattern", id).catch(() => {});
  }

  function search() {
    const model = editorRef.current?.getModel();
    if (!model || active.current || !pattern.trim()) return;
    const text = model.getValue();
    setResults(undefined);
    setSelected([]);
    void inspect(
      { model, text, version: model.getVersionId() },
      { text, pattern },
    );
  }

  function compare() {
    if (
      !results ||
      !current(results.snapshot) ||
      !canReplace ||
      !selected.length ||
      active.current
    )
      return;
    const { snapshot, pattern } = results;
    void inspect(snapshot, {
      text: snapshot.text,
      pattern,
      replace: {
        expression: replacement
          .trim()
          .replace(/\r\n?|\n/g, snapshot.model.getEOL()),
        ranges: selected,
      },
    });
  }

  function apply(edits: editor.IIdentifiedSingleEditOperation[]) {
    const pane = editorRef.current;
    if (
      !preview ||
      !pane ||
      !current(preview.snapshot) ||
      !canReplace ||
      pane.getOption(editor.EditorOption.readOnly)
    ) {
      setPreview(undefined);
      setMessage("changed");
      return;
    }
    const applied = applyPreviewEdits(
      editorRef,
      "grove.javaCodePattern",
      edits,
      preview.text,
    );
    setPreview(undefined);
    setMessage(applied ? "applied" : "failed");
  }

  const name = javaCodePatternLabel();
  return (
    <section id={id} aria-label={name} className={editorPanel}>
      <div className="sticky top-0 z-10 flex flex-wrap items-center gap-2 bg-[#141b18]">
        <h2 className="m-0 mr-auto text-xs font-semibold leading-5">{name}</h2>
        <button type="button" className={editorAction} onClick={close}>
          {tr("閉じる", "Close")}
        </button>
      </div>
      <form
        onSubmit={(event) => {
          event.preventDefault();
          search();
        }}
      >
        <label className="block">
          {tr("検索式", "Search expression")}
          <textarea
            ref={patternInput}
            className="mt-1 block min-h-10 w-full resize-y font-mono"
            rows={1}
            spellCheck={false}
            placeholder="legacyLog($value$)"
            value={pattern}
            disabled={!!pending}
            onChange={(event) => {
              setPattern(event.currentTarget.value);
              setResults(undefined);
              setSelected([]);
              setMessage(undefined);
            }}
            onKeyDown={(event) => {
              if (
                event.key === "Enter" &&
                (event.ctrlKey || event.metaKey) &&
                !isCompositionKey(event.nativeEvent)
              ) {
                event.preventDefault();
                search();
              }
            }}
          />
        </label>
        <div className="mt-2 flex flex-wrap items-center gap-2">
          <button
            type="submit"
            className="primary"
            disabled={!!pending || !pattern.trim()}
          >
            {tr("検索", "Search")}
          </button>
          {pending && (
            <button
              type="button"
              className={editorAction}
              onClick={() => {
                stopRequest();
                setPending(undefined);
                setMessage("cancelled");
              }}
            >
              {tr("中止", "Stop")}
            </button>
          )}
          {pending && (
            <output>
              {pending === "search"
                ? tr("検索中…", "Searching…")
                : tr("置換を確認中…", "Checking replacements…")}
            </output>
          )}
          {message && <output>{statusText(message)}</output>}
        </div>
      </form>
      {results && (
        <>
          <p className="mt-2">
            {results.limited
              ? tr(
                  "先頭100件を表示しています。",
                  "Showing the first 100 matches.",
                )
              : tr(
                  `${results.ranges.length} 件`,
                  `${results.ranges.length} matches`,
                )}
          </p>
          <ul className="m-0 max-h-36 list-none overflow-auto p-0">
            {results.ranges.map((range) => {
              const { lineNumber, column } =
                results.snapshot.model.getPositionAt(range.start);
              const excerpt = results.snapshot.text.slice(
                range.start,
                Math.min(range.end, range.start + MAX_EXCERPT_CODE_UNITS),
              );
              const chosen = selected.includes(range);
              return (
                <li
                  key={`${range.start}-${range.end}`}
                  className="flex items-start gap-2"
                >
                  {canReplace && (
                    <input
                      type="checkbox"
                      aria-label={`${lineNumber}:${column} ${excerpt}`}
                      checked={chosen}
                      disabled={
                        !!pending ||
                        (!chosen &&
                          selected.some((other) => overlaps(other, range)))
                      }
                      onChange={() =>
                        setSelected((previous) =>
                          chosen
                            ? previous.filter((item) => item !== range)
                            : [...previous, range],
                        )
                      }
                    />
                  )}
                  <button
                    type="button"
                    className="min-w-0 text-left"
                    onClick={() => {
                      const pane = editorRef.current;
                      if (!pane || !current(results.snapshot)) return;
                      const model = results.snapshot.model;
                      const selection = Range.fromPositions(
                        model.getPositionAt(range.start),
                        model.getPositionAt(range.end),
                      );
                      pane.setSelection(selection);
                      pane.revealRangeInCenter(selection);
                      pane.focus();
                    }}
                  >
                    <span className="text-grove-dim">
                      {lineNumber}:{column}
                    </span>{" "}
                    <code className="wrap-anywhere">{excerpt}</code>
                  </button>
                </li>
              );
            })}
          </ul>
          {canReplace && results.ranges.length > 0 && (
            <div className="mt-2 flex flex-wrap items-end gap-2">
              <label className="min-w-40 flex-1">
                {tr("置換式", "Replacement expression")}
                <textarea
                  className="mt-1 block min-h-10 w-full resize-y font-mono"
                  rows={1}
                  spellCheck={false}
                  placeholder="logger.info($value$)"
                  value={replacement}
                  disabled={!!pending}
                  onChange={(event) =>
                    setReplacement(event.currentTarget.value)
                  }
                />
              </label>
              <button
                type="button"
                className="primary"
                disabled={!!pending || !selected.length || !replacement.trim()}
                onClick={compare}
              >
                {tr("差分を確認", "Review changes")}
              </button>
            </div>
          )}
        </>
      )}
      {preview && canReplace && (
        <EditPreview
          title={tr("置換の差分", "Replacement preview")}
          beforeLabel={tr("置換前", "Before replacement")}
          afterLabel={tr("置換後", "After replacement")}
          path={path}
          language="java"
          editableSource={preview.snapshot.text}
          editableReplacement={preview.text}
          close={() => setPreview(undefined)}
          apply={apply}
        />
      )}
    </section>
  );
}
