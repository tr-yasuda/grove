import type { editor } from "monaco-editor/editor/editor.api.js";
import { useLayoutEffect, useMemo, useRef, useState } from "react";
import { call } from "../../shared/bridge.ts";
import { tr } from "../../shared/ja.ts";
import { Modal } from "../../shared/Modal.tsx";
import { Palette } from "../search/Palette.tsx";
import { goToFile, shortcuts } from "../settings/keyboard.ts";
import { ReadOnlyDiff } from "./ReadOnlyDiff.tsx";
import { editorError } from "./editorStyles.ts";
import { language } from "./monaco.ts";

export const compareEditorFileTitle = tr(
  "別のファイルと比較",
  "Compare with another file",
);

export type EditorComparisonSource = {
  pane: editor.IStandaloneCodeEditor;
  model: editor.ITextModel;
  version: number;
  text: string;
};

function sourceMatches({ pane, model, version }: EditorComparisonSource) {
  return pane.getModel() === model && model.getVersionId() === version;
}

type ComparisonRequest = { path: string };

type Comparison = { path: string } & (
  | { kind: "loading" | "unreadable" | "unsupported" }
  | { kind: "ready"; text: string }
);

// A comparison can be closed and reopened while an issued IPC read is still
// holding the session's worktree queue.
const activeReads = new Map<string, Promise<string | undefined>>();

export function EditorFileComparison({
  session,
  path,
  source,
  files,
  close,
}: {
  session: string;
  path: string;
  source: EditorComparisonSource;
  files?: readonly string[];
  close: () => void;
}) {
  const candidates = useMemo(
    () => files?.filter((candidate) => candidate !== path),
    [files, path],
  );
  const [selection, setSelection] = useState<Comparison>();
  const pendingRequest = useRef<ComparisonRequest | undefined>(undefined);
  const reading = useRef(false);
  const [sourceChanged, setSourceChanged] = useState(false);
  useLayoutEffect(() => {
    const invalidate = () => {
      pendingRequest.current = undefined;
      setSourceChanged(true);
    };
    const edits = source.pane.onDidChangeModelContent(invalidate);
    const modelChanges = source.pane.onDidChangeModel(invalidate);
    if (!sourceMatches(source)) invalidate();
    return () => {
      pendingRequest.current = undefined;
      edits.dispose();
      modelChanges.dispose();
    };
  }, [source]);

  const comparison =
    !sourceChanged && selection?.kind === "ready" ? selection : undefined;
  const closeButton = useRef<HTMLButtonElement>(null);
  const chooseAgain = useRef<HTMLButtonElement>(null);
  const content = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    if (sourceChanged) closeButton.current?.focus();
    else if (comparison) chooseAgain.current?.focus();
    else content.current?.querySelector("input")?.focus();
  }, [comparison, sourceChanged]);

  async function compare(target: string) {
    if (pendingRequest.current?.path === target || !sourceMatches(source))
      return;
    pendingRequest.current = { path: target };
    setSelection({ path: target, kind: "loading" });
    if (reading.current) return;
    reading.current = true;

    while (pendingRequest.current !== undefined) {
      const activeRead = activeReads.get(session);
      if (activeRead) {
        await activeRead.catch(() => {});
        continue;
      }
      const request: ComparisonRequest = pendingRequest.current;
      const candidatePath = request.path;
      let result: Comparison;
      try {
        const read = call("readEditorText", session, candidatePath);
        activeReads.set(session, read);
        const text = await read;
        result =
          text === undefined
            ? { path: candidatePath, kind: "unsupported" }
            : { path: candidatePath, kind: "ready", text };
      } catch {
        result = { path: candidatePath, kind: "unreadable" };
      } finally {
        activeReads.delete(session);
      }
      if (pendingRequest.current === request) {
        pendingRequest.current = undefined;
        setSelection(result);
      }
    }
    reading.current = false;
  }

  return (
    <Modal title={compareEditorFileTitle} close={close}>
      <section
        ref={content}
        className={`relative flex max-h-[78vh] flex-col gap-2 rounded border border-grove-line bg-grove-panel p-3 ${comparison ? "h-[min(660px,78vh)] w-[min(1100px,94vw)]" : "w-[min(680px,94vw)]"}`}
      >
        <h2 className="m-0 text-sm font-semibold">{compareEditorFileTitle}</h2>
        {sourceChanged ? (
          <div role="alert" className={editorError}>
            {tr(
              "エディターの本文が変わりました。閉じて比較をやり直してください。",
              "The editor text changed. Close this window and start the comparison again.",
            )}
          </div>
        ) : comparison ? (
          <ReadOnlyDiff
            before={comparison.text}
            after={source.text}
            oldPath={comparison.path}
            path={path}
            originalLanguage={language(comparison.path)}
            language={language(path)}
            originalLabel={tr("保存済み", "Saved") + " · " + comparison.path}
            modifiedLabel={tr("編集中", "Editor") + " · " + path}
          />
        ) : (
          <Palette
            mode={goToFile}
            title={tr("比較するファイル", "File to compare")}
            className="w-full min-h-0 shadow-none"
            worktreeFiles={candidates}
            fileListFailed={!candidates}
            sessions={[]}
            bindings={shortcuts}
            select={(result) => void compare(result.label)}
          />
        )}
        {!sourceChanged && selection?.kind === "loading" && (
          <output className="max-h-[3lh] shrink-0 overflow-auto wrap-anywhere text-grove-dim">
            {selection.path} · {tr("読み込み中…", "Loading…")}
          </output>
        )}
        {!sourceChanged &&
          (selection?.kind === "unsupported" ||
            selection?.kind === "unreadable") && (
            <div
              role="alert"
              className={`${editorError} max-h-[min(25vh,7lh)] shrink-0 overflow-auto`}
            >
              <bdi dir="ltr">{selection.path}</bdi>
              {" · "}
              {selection.kind === "unsupported"
                ? tr(
                    "UTF-8 テキストを読み込めませんでした。別のファイルを選んでください。",
                    "Could not read this as UTF-8 text. Choose another file.",
                  )
                : tr(
                    "ファイルを読み込めませんでした。比較できるのは 8 MiB 以下の UTF-8 テキストです。ファイルを移動した場合は、閉じて「変更を再読み込み」を押してください。",
                    "Could not read this file. Choose a UTF-8 text file up to 8 MiB. If the file was moved, close this window and use Refresh changes.",
                  )}
            </div>
          )}
        <div className="flex flex-wrap justify-end gap-2">
          {comparison && (
            <button
              type="button"
              ref={chooseAgain}
              onClick={() => setSelection(undefined)}
            >
              {tr("比較先を選び直す", "Choose another comparison file")}
            </button>
          )}
          <button type="button" ref={closeButton} onClick={close}>
            {tr("閉じる", "Close")}
          </button>
        </div>
      </section>
    </Modal>
  );
}
