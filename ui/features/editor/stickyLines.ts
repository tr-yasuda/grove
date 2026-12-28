import { editor, KeyCode } from "monaco-editor/editor/editor.api.js";
import { StickyScrollController } from "monaco-editor/editor/contrib/stickyScroll/browser/stickyScrollController.js";
import { tr } from "../../shared/ja.ts";
import {
  readPreference,
  writePreference,
} from "../../shared/preferenceStorage.ts";

const PREFERENCE_KEY = "grove.editor.stickyLines";
const ENABLED_CONTEXT = "groveStickyLinesEnabled";
const FOCUSED_CONTEXT = "stickyScrollFocused";

export function readStickyLinesPreference() {
  return readPreference(PREFERENCE_KEY) === true;
}

export function registerStickyLineActions(pane: editor.IStandaloneCodeEditor) {
  const enabledContext = pane.createContextKey(
    ENABLED_CONTEXT,
    pane.getOption(editor.EditorOption.stickyScroll).enabled,
  );
  const actions = [
    pane.addAction({
      id: "grove.editor.showStickyLines",
      label: tr("固定行を表示", "Show sticky lines"),
      precondition: `!${ENABLED_CONTEXT}`,
      contextMenuGroupId: "navigation",
      run: () => setEnabled(true),
    }),
    pane.addAction({
      id: "grove.editor.hideStickyLines",
      label: tr("固定行を隠す", "Hide sticky lines"),
      precondition: ENABLED_CONTEXT,
      contextMenuGroupId: "navigation",
      run: () => setEnabled(false),
    }),
    pane.addAction({
      id: "grove.editor.focusStickyLines",
      label: tr("固定行へ移動", "Focus sticky lines"),
      precondition: "stickyScrollVisible",
      run: () => stickyScroll()?.focus(),
    }),
    pane.addAction({
      id: "grove.editor.previousStickyLine",
      label: tr("前の固定行を選ぶ", "Select previous sticky line"),
      precondition: FOCUSED_CONTEXT,
      keybindings: [KeyCode.UpArrow],
      run: () => stickyScroll()?.focusPrevious(),
    }),
    pane.addAction({
      id: "grove.editor.nextStickyLine",
      label: tr("次の固定行を選ぶ", "Select next sticky line"),
      precondition: FOCUSED_CONTEXT,
      keybindings: [KeyCode.DownArrow],
      run: () => stickyScroll()?.focusNext(),
    }),
    pane.addAction({
      id: "grove.editor.goToStickyLine",
      label: tr("選んだ固定行を開く", "Go to selected sticky line"),
      precondition: FOCUSED_CONTEXT,
      keybindings: [KeyCode.Enter],
      run: () => stickyScroll()?.goToFocused(),
    }),
    pane.addAction({
      id: "grove.editor.returnFromStickyLines",
      label: tr("本文に戻る", "Return to file"),
      precondition: FOCUSED_CONTEXT,
      keybindings: [KeyCode.Escape],
      run: () => {
        // Monaco 0.58 clears stickyScrollFocused in a deferred blur callback.
        // A command can try to focus the sticky lines again before it runs.
        stickyScroll()?._disposeFocusStickyScrollStore();
        pane.focus();
      },
    }),
  ];

  function stickyScroll() {
    return pane.getContribution<StickyScrollController>(
      StickyScrollController.ID,
    );
  }

  const container = pane.getContainerDomNode();
  container.addEventListener("mousedown", preventSharedToggle, true);
  container.addEventListener("contextmenu", preventSharedToggle, true);

  function preventSharedToggle(event: MouseEvent) {
    if (
      (event.type === "mousedown" && event.button !== 2) ||
      !(event.target instanceof Element) ||
      !event.target.closest(".sticky-widget")
    )
      return;
    // Monaco's sticky-line menu changes shared editor configuration without
    // updating this editor's options or Grove's saved preference. A right press
    // also makes the next focus request return to the editor instead of the row.
    event.preventDefault();
    event.stopPropagation();
  }

  function setEnabled(enabled: boolean) {
    pane.updateOptions({ stickyScroll: { enabled } });
    enabledContext.set(enabled);
    pane.focus();
    writePreference(PREFERENCE_KEY, enabled);
  }

  return () => {
    container.removeEventListener("mousedown", preventSharedToggle, true);
    container.removeEventListener("contextmenu", preventSharedToggle, true);
    for (const action of actions) action.dispose();
  };
}
