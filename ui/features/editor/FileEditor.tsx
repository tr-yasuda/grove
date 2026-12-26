import type { WorktreeLocation } from "../../../src/modules/editor/location.ts";
import type { TextMatch } from "../../../src/modules/workspace/searchText.ts";
import {
  changeEndings,
  originalEndings,
  modelEndings,
  restoreEditorText,
  type LineEndings,
} from "./lineEndings.ts";
import { trackCursor } from "./cursor.ts";
import { UnchangedFileError } from "./saveBuffer.ts";
import {
  editor,
  KeyCode,
  KeyMod,
  Uri,
} from "monaco-editor/editor/editor.api.js";
import { useId, useLayoutEffect, useRef, useState } from "react";
import { type Draft, getDraft, putDraft } from "./drafts.ts";
import { monitor } from "./editorTools.ts";
import { useFileSymbols } from "./FileSymbols.tsx";
import { useInspection } from "./Inspection.tsx";
import { ChevronDown, Save } from "../../shared/icons.ts";
import { tr } from "../../shared/ja.ts";
import { DraftRecovery } from "./DraftRecovery.tsx";
import { useHttpRequest } from "./HttpRequest.tsx";
import { useOpenApiOperations } from "./OpenApiOperations.tsx";
import { FileOutline } from "./FileOutline.tsx";
import { MultiCursorActions } from "./MultiCursorActions.tsx";
import { FileSnippets } from "./FileSnippets.tsx";
import { XPathPanel } from "./XPathPanel.tsx";
import {
  editorAction,
  editorError,
  editorFrame,
  editorHost,
  editorToolbar,
} from "./editorStyles.ts";
import { language, options } from "./monaco.ts";
import { registerOccurrenceActions } from "./occurrenceSelection.ts";
import "./fileEditor.css";

const DRAFT_DEBOUNCE_MS = 180;
const MAX_EDITOR_CURSORS = 10_000;
export type EditorLocation = {
  line: number;
  column?: number;
  excerpt?: Pick<TextMatch, "before" | "match" | "after">;
};

export type OpenEditorLocation = (
  location: WorktreeLocation,
  excerpt: EditorLocation["excerpt"],
  signal: AbortSignal,
) => Promise<boolean>;

export type FileEditorProps = {
  session: string;
  path: string;
  after: string;
  projectFiles?: readonly string[];
  location?: EditorLocation;
  openLocation: OpenEditorLocation;
  onSave?: (text: string) => Promise<void>;
  onDirty?: (dirty: boolean) => void;
};
export function FileEditor(props: FileEditorProps) {
  const { path, after, onSave, location } = props;
  const lang = language(path);
  const [backup, recover] = useState<Draft>();
  const [endings, setEndings] = useState<LineEndings>(() =>
    originalEndings(after),
  );
  const [written, mark] = useState(false);
  const [dirty, setDirty] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [checkingDraft, setCheckingDraft] = useState(!!onSave);
  const [recoveryFailure, setRecoveryFailure] = useState("");
  const [excerptVisible, showExcerpt] = useState(false);
  const [multiCursorOpen, setMultiCursorOpen] = useState(false);
  const [cursorCount, setCursorCount] = useState(1);
  const multiCursorPanel = useId();
  const editable = !!onSave && !recoveryFailure && !backup;
  const [xpathOpen, setXPathOpen] = useState(false);
  const retryRecovery = useRef<() => void>(() => {});
  const draftSummary = useRef<HTMLElement>(null);
  const retryButton = useRef<HTMLButtonElement>(null);
  const draftStatus = useRef<HTMLSpanElement>(null);
  const host = useRef<HTMLDivElement>(null);
  const latest = useRef(props);
  const save = useRef<() => void>(() => {});
  const editing = useRef<editor.IStandaloneCodeEditor | null>(null);
  const cursor = useRef<ReturnType<typeof trackCursor> | undefined>(undefined);
  const tools = useInspection(props.session, path, editing);
  const symbols = useFileSymbols(
    props.session,
    path,
    props.projectFiles,
    editing,
    props.openLocation,
  );
  const { clear: clearSymbols } = symbols;
  const callbacks = useRef(tools);
  const http = useHttpRequest(props.session, path, editable, editing);
  const openApi = useOpenApiOperations(path, editable, editing);

  useLayoutEffect(() => {
    latest.current = props;
    callbacks.current = tools;
  });

  useLayoutEffect(() => {
    if (!host.current) return;
    const container = host.current;
    const bufferKey = JSON.stringify([latest.current.session, path]);
    const model = editor.createModel(
      latest.current.after,
      lang,
      Uri.from({ scheme: "file", path: `/${path}` }),
    );
    const pane = editor.create(host.current, {
      ...options,
      model,
      readOnly: !latest.current.onSave,
      multiCursorLimit: MAX_EDITOR_CURSORS,
    });
    editing.current = pane;
    const unregisterOccurrenceActions = registerOccurrenceActions(pane);
    function endComposition() {
      delete container.dataset.editorComposing;
    }
    // Chromium EditContext's composition events do not reach workspace shortcuts.
    const compositionStart = pane.onDidCompositionStart(() => {
      container.dataset.editorComposing = "true";
    });
    const compositionEnd = pane.onDidCompositionEnd(endComposition);
    const compositionBlur = pane.onDidBlurEditorText(endComposition);
    const selectionListener = pane.onDidChangeCursorSelection((event) => {
      const count = 1 + event.secondarySelections.length;
      if (count !== event.oldSelections?.length) setCursorCount(count);
    });
    cursor.current = trackCursor(pane, bufferKey);
    const stop = monitor(
      model,
      path,
      latest.current.session,
      callbacks.current.report,
    );
    let cleanVersion = model.getAlternativeVersionId();
    let expected = latest.current.after;
    // Remember the original buffer rather than normalizing line endings on open.
    const normalized = model.getValue(undefined, true) !== expected;
    let changed = false;
    let pendingSaveText: string | undefined;
    let uncertainSaveText: string | undefined;
    let pending: ReturnType<typeof setTimeout> | undefined;
    let sequence = 0;
    function checkpoint() {
      clearTimeout(pending);
      pending = undefined;
      const seq = ++sequence;
      const value =
        normalized && model.getAlternativeVersionId() === cleanVersion
          ? expected
          : model.getValue(undefined, true);
      // A write may already have committed when the renderer loses the
      // acknowledgement. Both versions are valid recovery bases until then.
      void putDraft(
        bufferKey,
        expected,
        value,
        pendingSaveText ?? uncertainSaveText,
      )
        .then((stored) => {
          if (seq === sequence && !model.isDisposed()) mark(stored);
        })
        .catch((err) => setError(String(err)));
    }
    function loadRecovery() {
      container.ariaBusy = "true";
      setCheckingDraft(true);
      setRecoveryFailure("");
      pane.updateOptions({ readOnly: true });
      void getDraft(bufferKey)
        .then((d) => {
          if (model.isDisposed()) return;
          container.ariaBusy = "false";
          setCheckingDraft(false);
          // Older versions backed up normalized newlines even after Undo.
          const unchangedDraft =
            normalized &&
            d?.base === expected &&
            d.pendingBase === undefined &&
            d.text === model.getValue(undefined, true);
          if (d && d.text !== expected && !unchangedDraft) recover(d);
          else {
            if (d) checkpoint();
            pane.updateOptions({ readOnly: false });
          }
        })
        .catch((e) => {
          if (model.isDisposed()) return;
          container.ariaBusy = "false";
          setCheckingDraft(false);
          // Never overwrite a recovery copy that we could not inspect.
          setRecoveryFailure(String(e));
        });
    }
    if (latest.current.onSave) {
      retryRecovery.current = loadRecovery;
      loadRecovery();
    }

    function reportDirty(next: boolean) {
      if (changed === next) return;
      changed = next;
      setDirty(next);
      latest.current.onDirty?.(next);
    }

    function update() {
      callbacks.current.closePreview();
      clearSymbols();
      showExcerpt(false);
      mark(false);
      sequence++;
      clearTimeout(pending);
      const atCleanVersion = model.getAlternativeVersionId() === cleanVersion;
      const saveUnconfirmed =
        pendingSaveText !== undefined || uncertainSaveText !== undefined;
      if (atCleanVersion && saveUnconfirmed) checkpoint();
      else pending = setTimeout(checkpoint, DRAFT_DEBOUNCE_MS);
      reportDirty(!atCleanVersion || saveUnconfirmed);
    }
    const listener = model.onDidChangeContent(() => {
      callbacks.current.clearEslint();
      callbacks.current.clearInspection();
      if (!normalized) setEndings(modelEndings(model));
      update();
    });
    async function persist() {
      const write = latest.current.onSave;
      if (!write || pendingSaveText !== undefined || !changed) return;
      if (normalized) {
        setError(
          tr(
            "改行コードが混在しているか、CR が使われています。元の改行を保つには外部エディターで保存してください。",
            "Mixed or CR line endings. Save externally to preserve them.",
          ),
        );
        return;
      }
      if (expected !== latest.current.after) {
        setError(
          tr(
            "編集中にファイルが再読み込みされました。編集内容をコピーしてから、ファイルを開き直してください。",
            "File reloaded. Copy edits before reopening.",
          ),
        );
        return;
      }
      // Keep subsequent typing out of the saved edit's undo group.
      model.pushStackElement();
      const text = model.getValue(undefined, true);
      const version = model.getAlternativeVersionId();
      pendingSaveText = text;
      setBusy(true);
      setError("");
      try {
        await write(text);
        uncertainSaveText = undefined;
        pendingSaveText = undefined;
        expected = text;
        if (model.isDisposed()) return;
        cleanVersion = version;
        update();
        checkpoint();
      } catch (err) {
        uncertainSaveText =
          err instanceof UnchangedFileError ? undefined : text;
        pendingSaveText = undefined;
        if (!model.isDisposed()) {
          // A rejected receipt cannot prove that the rename never happened.
          reportDirty(
            uncertainSaveText !== undefined ||
              model.getAlternativeVersionId() !== cleanVersion,
          );
          setError(String(err));
        }
      } finally {
        if (!model.isDisposed()) setBusy(false);
      }
    }
    save.current = persist;
    const saveAction = latest.current.onSave
      ? pane.addAction({
          id: "grove.file.save",
          label: tr("保存", "Save"),
          keybindings: [KeyMod.CtrlCmd | KeyCode.KeyS],
          run: persist,
        })
      : undefined;
    return () => {
      if (pending) checkpoint();
      stop();
      cursor.current?.dispose();
      cursor.current = undefined;
      editing.current = null;
      listener.dispose();
      selectionListener.dispose();
      unregisterOccurrenceActions();
      compositionStart.dispose();
      compositionEnd.dispose();
      compositionBlur.dispose();
      endComposition();
      saveAction?.dispose();
      pane.dispose();
      model.dispose();
    };
  }, [lang, path, clearSymbols]);
  useLayoutEffect(() => {
    const pane = editing.current;
    if (!pane || !location) return;
    clearSymbols();
    const position = {
      lineNumber: location.line,
      column: location.column ?? 1,
    };
    const renderLimit = pane.getOption(
      editor.EditorOption.stopRenderingLineAfter,
    );
    const hidden =
      !!location.excerpt &&
      renderLimit >= 0 &&
      position.column - 1 + location.excerpt.match.length > renderLimit;
    showExcerpt(hidden);
    pane.setPosition(position);
    if (host.current?.ariaBusy === "true") draftStatus.current?.focus();
    else pane.focus();
    const frame = requestAnimationFrame(() => {
      if (hidden) pane.revealLineInCenterIfOutsideViewport(location.line);
      else pane.revealPositionInCenterIfOutsideViewport(position);
    });
    const moved = hidden
      ? pane.onDidChangeCursorPosition(({ position: next }) => {
          if (
            next.lineNumber !== position.lineNumber ||
            next.column !== position.column
          )
            showExcerpt(false);
        })
      : undefined;
    return () => {
      moved?.dispose();
      cancelAnimationFrame(frame);
    };
  }, [location, clearSymbols]);
  useLayoutEffect(() => {
    const status = draftStatus.current;
    if (!status || checkingDraft) return;
    function resumeFocus() {
      if (
        document.activeElement !== status ||
        host.current?.ariaBusy === "true"
      )
        return;
      const recoveryControl = draftSummary.current ?? retryButton.current;
      if (recoveryControl) recoveryControl.focus();
      else editing.current?.focus();
    }
    // A dialog can restore focus while React is committing its removal.
    // React's synthetic focus handler does not run during that commit.
    const onReturn = () => queueMicrotask(resumeFocus);
    status.addEventListener("focus", onReturn);
    resumeFocus();
    return () => status.removeEventListener("focus", onReturn);
  }, [checkingDraft]);
  return (
    <div className={editorFrame}>
      <div
        className={`${editorToolbar} @container h-auto! flex-wrap content-center py-[4px]`}
      >
        <span
          ref={draftStatus}
          tabIndex={-1}
          data-pane-entry={checkingDraft || undefined}
        >
          {checkingDraft
            ? tr("下書きを確認中…", "Checking draft…")
            : dirty
              ? written
                ? tr("未保存・下書きあり", "Modified · backed up")
                : tr("未保存", "Modified")
              : editable
                ? tr("保存済み", "Saved")
                : tr("読み取り専用", "Read only")}
        </span>
        {editable && (
          <button
            className={editorAction}
            type="button"
            aria-expanded={multiCursorOpen}
            aria-controls={multiCursorOpen ? multiCursorPanel : undefined}
            onClick={() => setMultiCursorOpen((open) => !open)}
          >
            {tr("複数カーソル", "Multiple cursors")}
            <ChevronDown
              size={14}
              aria-hidden="true"
              className={multiCursorOpen ? "rotate-180" : undefined}
            />
          </button>
        )}
        <output hidden={!editable || cursorCount < 2}>
          {tr(
            `カーソル ${cursorCount.toLocaleString("ja")} 個`,
            `${cursorCount.toLocaleString("en")} cursors`,
          )}
          {cursorCount === MAX_EDITOR_CURSORS && tr("（上限）", " (limit)")}
        </output>
        {editable &&
          (endings === "LF" || endings === "CRLF" ? (
            <select
              aria-label={tr("改行コード", "Line endings")}
              value={endings}
              className="w-auto! text-xs"
              disabled={busy || checkingDraft}
              onChange={(event) => {
                const pane = editing.current;
                const model = pane?.getModel();
                if (
                  !pane ||
                  !model ||
                  pane.getOption(editor.EditorOption.readOnly)
                )
                  return;
                changeEndings(model, event.currentTarget.value);
                pane.focus();
              }}
            >
              <option value="LF">LF</option>
              <option value="CRLF">CRLF</option>
            </select>
          ) : (
            <span className="text-grove-dim">
              {endings === "mixed"
                ? tr("改行混在", "Mixed EOL")
                : endings === "CR"
                  ? "CR"
                  : tr("改行なし", "No line breaks")}
            </span>
          ))}
        <span className="gc-spacer flex-1" />
        <FileOutline language={lang} editorRef={editing} />
        {lang === "xml" && (
          <button
            className={editorAction}
            type="button"
            aria-expanded={xpathOpen}
            onClick={() => setXPathOpen((open) => !open)}
          >
            XPath
          </button>
        )}
        {editable && (
          <>
            {symbols.toolbar}
            {tools.toolbar}
            {!checkingDraft && <FileSnippets editorRef={editing} />}
            {http.toolbar}
            {openApi.toolbar}
          </>
        )}
        {onSave && (
          <button
            className={editorAction}
            type="button"
            disabled={!dirty || busy}
            onClick={() => save.current()}
          >
            <Save size={14} />
            {busy ? tr("保存中…", "Saving…") : tr("保存", "Save")}
          </button>
        )}
      </div>

      {editable && multiCursorOpen && (
        <MultiCursorActions
          id={multiCursorPanel}
          editorRef={editing}
          cursorCount={cursorCount}
        />
      )}
      {recoveryFailure && (
        <div role="alert" className={editorError}>
          {tr(
            "下書きの確認に失敗しました。",
            "Could not check the recovery copy.",
          )}
          {recoveryFailure}
          <button
            type="button"
            className={editorAction}
            ref={retryButton}
            onClick={() => {
              retryRecovery.current();
              draftStatus.current?.focus();
            }}
          >
            {tr("下書きを再確認", "Retry recovery")}
          </button>
        </div>
      )}
      {backup && (
        <DraftRecovery
          summaryRef={draftSummary}
          backup={backup}
          after={after}
          onRestore={() => {
            const pane = editing.current;
            const model = pane?.getModel();
            if (pane && model) {
              pane.updateOptions({ readOnly: false });
              const restored = restoreEditorText(pane, model, backup.text);
              if (!restored) {
                pane.updateOptions({ readOnly: true });
                setError(tr("復元に失敗しました。", "Restore failed."));
                return;
              }
              recover(undefined);
              cursor.current?.restore();
              pane.focus();
            }
          }}
          onDiscard={async () => {
            await putDraft(backup.key, after, after);
            editing.current?.updateOptions({ readOnly: false });
            recover(undefined);
          }}
        />
      )}
      {excerptVisible && location?.excerpt && (
        <output className="block max-h-[30%] overflow-auto border-b border-grove-line bg-[#1a211e] px-3 py-2">
          <span className="mb-1 block">
            <strong>
              {tr(
                `${location.line} 行・${location.column ?? 1} 列`,
                `Line ${location.line}, column ${location.column ?? 1}`,
              )}
            </strong>
            {" · "}
            {tr(
              "エディターの表示範囲外の一致",
              "Match beyond the editor’s rendered text",
            )}
          </span>
          <code className="wrap-anywhere whitespace-pre-wrap text-[#d7dfdb]">
            {location.excerpt.before}
            <mark className="rounded-sm bg-[#bad99d] text-[#142015]">
              {location.excerpt.match}
            </mark>
            {location.excerpt.after}
          </code>
        </output>
      )}
      <div className={`${editorHost} gc-file-host`} ref={host} />
      {tools.panel}
      {symbols.panel}
      {xpathOpen && (
        <XPathPanel
          editorRef={editing}
          close={() => {
            setXPathOpen(false);
            editing.current?.focus();
          }}
        />
      )}
      {http.panel}
      {openApi.panel}
      {error && (
        <div role="alert" className={editorError}>
          {error}
        </div>
      )}
    </div>
  );
}
