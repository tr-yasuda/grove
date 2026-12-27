import { editor } from "monaco-editor/editor/editor.api.js";
import type { RefObject } from "react";
import { tr } from "../../shared/ja.ts";
import { editorAction } from "./editorStyles.ts";
import { allOccurrences, nextOccurrence } from "./occurrenceSelection.ts";

export function MultiCursorActions({
  id,
  editorRef,
  cursorCount,
}: {
  id: string;
  editorRef: RefObject<editor.IStandaloneCodeEditor | null>;
  cursorCount: number;
}) {
  const mac = navigator.userAgent.includes("Macintosh");
  const primary = mac ? "Cmd" : "Ctrl";
  const vertical = mac ? "Cmd+Option" : "Alt+Shift";
  const actions = [
    {
      command: nextOccurrence,
      label: tr("次の一致を追加", "Add next match"),
      shortcut: `${primary}+D`,
    },
    {
      command: allOccurrences,
      label: tr("すべての一致を選択", "Select all matches"),
      shortcut: `${primary}+Shift+L`,
      title: tr("現在のファイル全体から選択", "Select from the entire file"),
    },
    {
      command: "editor.action.insertCursorAbove",
      label: tr("上の行に追加", "Add cursor above"),
      shortcut: `${vertical}+↑`,
    },
    {
      command: "editor.action.insertCursorBelow",
      label: tr("下の行に追加", "Add cursor below"),
      shortcut: `${vertical}+↓`,
    },
    {
      command: "removeSecondaryCursors",
      label: tr("追加カーソルを解除", "Remove extra cursors"),
      shortcut: "Esc",
      disabled: cursorCount < 2,
    },
  ];
  return (
    <fieldset
      id={id}
      className="m-0 min-w-0 border-0 border-b border-grove-line px-2 py-1"
    >
      <legend className="sr-only">
        {tr("複数カーソルの操作", "Multiple cursor actions")}
      </legend>
      <div className="flex flex-wrap items-center gap-1">
        {actions.map(({ command, label, shortcut, title, disabled }) => (
          <button
            key={command}
            type="button"
            className={editorAction}
            disabled={disabled}
            title={title}
            onClick={() => {
              const pane = editorRef.current;
              if (!pane || pane.getOption(editor.EditorOption.readOnly)) return;
              pane.focus();
              pane.trigger("toolbar", command, null);
            }}
          >
            {label}
            <kbd aria-hidden="true" className="text-[11px] text-[#a8b6ae]">
              {shortcut}
            </kbd>
          </button>
        ))}
      </div>
    </fieldset>
  );
}
