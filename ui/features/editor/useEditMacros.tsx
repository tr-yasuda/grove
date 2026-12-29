import { restoreFileActionFocus } from "./FileActionBar.tsx";
import { editor } from "monaco-editor/editor/editor.api.js";
import {
  type RefObject,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { ChevronDown, Run, Square } from "../../shared/icons.ts";
import { tr } from "../../shared/ja.ts";
import { editorAction, editorPanel } from "./editorStyles.ts";
import { playMacro, type MacroStep } from "./editMacroPlayback.ts";
import {
  MAX_MACRO_NAME_LENGTH,
  readEditMacros,
  removeEditMacro,
  saveEditMacro,
  type EditMacro,
} from "./editMacroStorage.ts";

import {
  observeMacroRecording,
  type MacroRecording,
} from "./editMacroRecording.ts";
import { isCompositionKey } from "../settings/keyboard.ts";

export function useEditMacros(
  editorRef: RefObject<editor.IStandaloneCodeEditor | null>,
  available: boolean,
) {
  const [open, setOpen] = useState(false);
  const [library, setLibrary] = useState<EditMacro[]>([]);
  const [recording, setRecording] = useState<MacroRecording>();
  const [pending, setPending] = useState<MacroStep[]>();
  const [name, setName] = useState("");
  const [deleteTarget, setDeleteTarget] = useState<EditMacro>();
  const cancelDelete = useRef<HTMLButtonElement>(null);
  const [feedback, setFeedback] = useState("");
  const nameInput = useRef<HTMLInputElement>(null);
  const composingName = useRef(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const panelId = useId();
  const recordingLabelId = useId();
  const label = tr("編集マクロ", "Edit macros");

  if (!available && (recording || pending || deleteTarget)) {
    setRecording(undefined);
    setPending(undefined);
    setName("");
    setDeleteTarget(undefined);
  }

  useLayoutEffect(() => {
    if (!available || !recording) return;
    return observeMacroRecording(recording, (reason) => {
      setRecording(undefined);
      setFeedback(
        reason === "limit"
          ? tr(
              "記録が上限に達し、破棄されました。本文の編集は残っています。",
              "The recording reached its limit and was discarded. Your edits are still in the file editor.",
            )
          : tr(
              "記録できない編集操作があり、記録を破棄しました。本文の編集は残っています。",
              "An edit could not be recorded. The recording was discarded and your edits are still in the file editor.",
            ),
      );
    });
  }, [available, recording]);

  useLayoutEffect(() => {
    if (pending && open) nameInput.current?.focus();
    else composingName.current = false;
  }, [open, pending]);

  useLayoutEffect(() => {
    if (deleteTarget) cancelDelete.current?.focus();
  }, [deleteTarget]);

  function toggle() {
    if (!open) {
      try {
        setLibrary(readEditMacros());
      } catch {
        setLibrary([]);
        setFeedback(
          tr("マクロを読み込めませんでした。", "Could not load macros."),
        );
      }
    }
    setDeleteTarget(undefined);
    setOpen(!open);
  }

  function start() {
    const pane = editorRef.current;
    const anchor = pane?.getPosition();
    const model = pane?.getModel();
    if (
      !pane ||
      !model ||
      !anchor ||
      pane.getOption(editor.EditorOption.readOnly)
    )
      return;
    if (pane.inComposition) {
      setFeedback(
        tr("IME の変換を確定してください。", "Finish IME composition."),
      );
      return;
    }
    setFeedback("");
    setRecording({ pane, model, anchor, steps: [] });
    pane.focus();
  }

  function stop() {
    if (!recording) return;
    if (recording.pane.inComposition) {
      setFeedback(
        tr("IME の変換を確定してください。", "Finish IME composition."),
      );
      return;
    }
    setRecording(undefined);
    setFeedback("");
    if (recording.steps.length) {
      setName("");
      setPending([...recording.steps]);
    } else {
      setFeedback(tr("記録する編集がありません。", "No edits were recorded."));
    }
  }

  function discard() {
    setRecording(undefined);
    setPending(undefined);
    setName("");
    setFeedback(
      tr(
        "記録を破棄しました。本文の編集は残っています。",
        "Recording discarded. Your edits are still in the file editor.",
      ),
    );
    editorRef.current?.focus();
  }

  function save() {
    if (!pending || !name.trim() || composingName.current) return;
    try {
      const saved = saveEditMacro({ name: name.trim(), steps: pending });
      if (saved === "duplicate") {
        setFeedback(
          tr("同じ名前のマクロがあります。", "A macro already uses this name."),
        );
        return;
      }
      if (saved === "full") {
        setFeedback(
          tr(
            "登録数が上限に達しました。既存のマクロを削除すると保存できます。",
            "The macro library is full. Delete a macro to save this recording.",
          ),
        );
        return;
      }
      setLibrary(saved);
      setPending(undefined);
      setFeedback(tr("マクロを保存しました。", "Macro saved."));
      restoreFileActionFocus(trigger.current);
    } catch {
      setFeedback(
        tr(
          "マクロを保存できませんでした。記録を保持しています。",
          "Could not save the macro. The recording is still available.",
        ),
      );
    }
  }

  function remove() {
    if (!deleteTarget) return;
    try {
      const result = removeEditMacro(deleteTarget);
      setLibrary(result.entries);
      setDeleteTarget(undefined);
      setFeedback(
        result.removed
          ? tr("マクロを削除しました。", "Macro deleted.")
          : tr(
              "登録内容が変わりました。一覧を確認してください。",
              "The macro changed. Check the list.",
            ),
      );
      if (pending) nameInput.current?.focus();
      else restoreFileActionFocus(trigger.current);
    } catch {
      setFeedback(
        tr("マクロを削除できませんでした。", "Could not delete the macro."),
      );
    }
  }

  function play(macro: EditMacro) {
    const pane = editorRef.current;
    const selections = pane?.getSelections();
    if (
      pane?.inComposition ||
      selections?.length !== 1 ||
      !selections[0]?.isEmpty()
    ) {
      setFeedback(
        tr(
          "変換を確定し、カーソルを一つ置いてください。",
          "Finish composition and place a single cursor.",
        ),
      );
      return;
    }
    if (!pane || !playMacro(pane, macro.steps)) {
      setFeedback(
        tr(
          "カーソル位置から全手順を再生できません。本文は変わっていません。",
          "The macro does not fit at this cursor position. The editor text is unchanged.",
        ),
      );
      return;
    }
    setFeedback(tr("マクロを再生しました。", "Macro played."));
  }

  return {
    indicator: available && recording && (
      <output id={recordingLabelId} className="text-amber-300">
        {tr("記録中", "Recording")}
      </output>
    ),
    toolbar: available && (
      <button
        ref={trigger}
        className={editorAction}
        type="button"
        aria-label={label}
        aria-describedby={recording ? recordingLabelId : undefined}
        aria-expanded={open}
        aria-controls={open ? panelId : undefined}
        onClick={toggle}
      >
        {label}
        <ChevronDown size={14} aria-hidden="true" />
      </button>
    ),
    panel: available && open && (
      <section id={panelId} className={editorPanel} aria-label={label}>
        <div
          role="presentation"
          onKeyDown={(event) => {
            if (
              event.key === "Escape" &&
              !isCompositionKey(event.nativeEvent)
            ) {
              event.preventDefault();
              event.stopPropagation();
              setOpen(false);
              setDeleteTarget(undefined);
              editorRef.current?.focus();
            }
          }}
        >
          {recording ? (
            <div className="flex flex-wrap items-center gap-2">
              <button className={editorAction} type="button" onClick={stop}>
                <Square size={14} aria-hidden="true" />
                {tr("記録を停止", "Stop recording")}
              </button>
              <button className={editorAction} type="button" onClick={discard}>
                {tr("記録を破棄", "Discard recording")}
              </button>
            </div>
          ) : pending ? (
            <form
              onSubmit={(event) => {
                event.preventDefault();
                save();
              }}
              className="flex flex-wrap items-center gap-2"
            >
              <label className="flex items-center gap-2">
                {tr("マクロ名", "Macro name")}
                <input
                  className="min-w-0 rounded border border-grove-line bg-[#121514] px-2 py-1"
                  ref={nameInput}
                  value={name}
                  maxLength={MAX_MACRO_NAME_LENGTH}
                  spellCheck={false}
                  onKeyDown={(event) => {
                    if (
                      event.key === "Enter" &&
                      isCompositionKey(event.nativeEvent)
                    )
                      event.preventDefault();
                  }}
                  onCompositionStart={() => {
                    composingName.current = true;
                  }}
                  onCompositionEnd={() => {
                    composingName.current = false;
                  }}
                  onChange={(event) => setName(event.target.value)}
                />
              </label>
              <button
                className={editorAction}
                type="submit"
                disabled={!name.trim() || !!deleteTarget}
              >
                {tr("マクロを保存", "Save macro")}
              </button>
              <button
                className={editorAction}
                type="button"
                onClick={discard}
                disabled={!!deleteTarget}
              >
                {tr("記録を破棄", "Discard recording")}
              </button>
            </form>
          ) : (
            <button
              className={editorAction}
              type="button"
              onClick={start}
              disabled={!!deleteTarget}
            >
              {tr("記録を開始", "Start recording")}
            </button>
          )}
          {!recording && (
            <p className="my-1 text-xs text-grove-dim">
              {tr(
                "入力後に消した文字も、保存したマクロには平文で残ります。認証情報などを入力した場合は記録を破棄してください。",
                "Saved macros store inserted text in plain text, including input you later erase. Discard the recording if you entered sensitive information.",
              )}
            </p>
          )}
          <output className={feedback ? "block" : "sr-only"}>
            {feedback ||
              (recording
                ? tr("記録を開始しました。", "Recording started.")
                : "")}
          </output>
          {deleteTarget && (
            <div className="flex flex-wrap items-center gap-2">
              <span>
                {tr(
                  `「${deleteTarget.name}」を削除しますか？`,
                  `Delete “${deleteTarget.name}”?`,
                )}
              </span>
              <button
                ref={cancelDelete}
                className={editorAction}
                type="button"
                onClick={() => {
                  setDeleteTarget(undefined);
                  restoreFileActionFocus(trigger.current);
                }}
              >
                {tr("キャンセル", "Cancel")}
              </button>
              <button className={editorAction} type="button" onClick={remove}>
                {tr("マクロを削除", "Delete macro")}
              </button>
            </div>
          )}
          <ul className="m-0 grid list-none gap-1 p-0">
            {library.map((macro) => (
              <li
                key={macro.name}
                className="flex flex-wrap items-center gap-x-2"
              >
                <span className="min-w-0 flex-1 wrap-anywhere">
                  {macro.name}
                </span>
                <button
                  className={editorAction}
                  type="button"
                  disabled={!!recording || !!pending || !!deleteTarget}
                  aria-label={tr(`${macro.name} を再生`, `Play ${macro.name}`)}
                  onClick={() => play(macro)}
                >
                  <Run size={14} aria-hidden="true" />
                  {tr("再生", "Play")}
                </button>
                <button
                  className={editorAction}
                  type="button"
                  disabled={!!recording || !!deleteTarget}
                  aria-label={tr(
                    `${macro.name} を削除`,
                    `Delete ${macro.name}`,
                  )}
                  onClick={() => {
                    setFeedback("");
                    setDeleteTarget(macro);
                  }}
                >
                  {tr("削除", "Delete")}
                </button>
              </li>
            ))}
          </ul>
        </div>
      </section>
    ),
  };
}
