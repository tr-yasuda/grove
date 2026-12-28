import {
  editor,
  KeyCode,
  KeyMod,
  Range,
  Selection,
} from "monaco-editor/editor/editor.api.js";
import { z } from "zod";
import { tr } from "../../shared/ja.ts";
import type { PostfixRequest } from "./postfixTemplate.worker.ts";
import PostfixWorker from "./postfixTemplate.worker.ts?worker";

const command = "grove.file.expandPostfix";
const MAX_POSTFIX_DOCUMENT_CODE_UNITS = 512 * 1024;
const POSTFIX_ANALYSIS_TIMEOUT_MS = 2_000;
const postfixEnding = /\.(?:if|ifnot)$/;
const MAX_POSTFIX_LENGTH = ".ifnot".length;
const editSchema = z.object({
  start: z.number().int().nonnegative(),
  end: z.number().int().nonnegative(),
  text: z.string(),
  caret: z.number().int().nonnegative(),
});
const invalidPosition = tr(
  "展開できません。ファイルの構文を確認し、単独の式文に続く .if または .ifnot の直後で実行してください。",
  "Couldn't expand here. Check the file syntax and place the cursor after .if or .ifnot on a standalone expression statement.",
);
const failed = tr(
  "本文を解析できませんでした。もう一度展開を実行してください。",
  "Couldn't parse the editor text. Try expanding the template again.",
);
const changed = tr(
  "編集中の本文やカーソル位置が変わりました。展開する式の直後でやり直してください。",
  "The text or cursor position changed. Try again after the expression you want to expand.",
);

export function registerPostfixExpansion(
  pane: editor.IStandaloneCodeEditor,
  model: editor.ITextModel,
  report: (message: string) => void,
) {
  let cancelPending: (() => void) | undefined;
  function invalidate() {
    const cancel = cancelPending;
    cancel?.();
    report(cancel ? changed : "");
  }
  const cursor = pane.onDidChangeCursorSelection(invalidate);
  const composition = pane.onDidCompositionStart(invalidate);
  const content = model.onDidChangeContent(invalidate);
  const action = pane.addAction({
    id: command,
    label: tr("後置テンプレートを展開", "Expand postfix template"),
    keybindings: [KeyMod.CtrlCmd | KeyMod.Alt | KeyCode.Enter],
    contextMenuGroupId: "1_modification",
    precondition: "!editorReadonly && !inSnippetMode",
    keybindingContext: "editorTextFocus && !isComposing",
    run() {
      if (pane.inComposition || cancelPending) return;
      const selections = pane.getSelections();
      if (selections?.length !== 1 || !selections[0].isEmpty()) {
        report(
          tr(
            "選択を解除し、カーソルを1つにして展開してください。",
            "Clear the selection and use a single cursor to expand the template.",
          ),
        );
        return;
      }
      const { lineNumber, column } = selections[0].getPosition();
      if (
        !postfixEnding.test(
          model.getValueInRange({
            startLineNumber: lineNumber,
            endLineNumber: lineNumber,
            startColumn: Math.max(1, column - MAX_POSTFIX_LENGTH),
            endColumn: column,
          }),
        )
      ) {
        report(invalidPosition);
        return;
      }
      const documentLength = model.getValueLength();
      if (documentLength > MAX_POSTFIX_DOCUMENT_CODE_UNITS) {
        report(
          tr(
            "本文が大きすぎて展開できません。対象の式を小さいファイルで展開するか、条件文を直接入力してください。",
            "The file is too large to expand here. Try the expression in a smaller file or enter the if statement directly.",
          ),
        );
        return;
      }

      let worker: Worker;
      try {
        worker = new PostfixWorker();
      } catch {
        report(failed);
        return;
      }
      const offset = model.getOffsetAt({ lineNumber, column });
      const version = model.getVersionId();
      return new Promise<void>((resolve) => {
        const timer = setTimeout(
          () =>
            fail(
              tr(
                "時間内に本文を解析できませんでした。もう一度展開を実行してください。",
                "The analysis timed out. Try expanding the template again.",
              ),
            ),
          POSTFIX_ANALYSIS_TIMEOUT_MS,
        );
        function cancel() {
          clearTimeout(timer);
          worker.terminate();
          cancelPending = undefined;
          resolve();
        }
        function fail(message: string) {
          if (cancelPending !== cancel) return;
          cancel();
          report(message);
        }
        cancelPending = cancel;
        worker.onmessage = ({ data }: MessageEvent<unknown>) => {
          if (cancelPending !== cancel) return;
          cancel();
          if (model.isDisposed() || pane.getModel() !== model) return;
          if (
            model.getVersionId() !== version ||
            pane.getOption(editor.EditorOption.readOnly)
          ) {
            report(changed);
            return;
          }
          if (data === null) {
            report(invalidPosition);
            return;
          }
          const checked = editSchema.safeParse(data);
          if (
            !checked.success ||
            checked.data.start > offset ||
            checked.data.end < offset ||
            checked.data.end > documentLength ||
            checked.data.caret < checked.data.start ||
            checked.data.caret > checked.data.start + checked.data.text.length
          ) {
            report(failed);
            return;
          }
          const { start, end, text, caret } = checked.data;
          pane.trigger(command, "hideSuggestWidget", undefined);
          pane.pushUndoStop();
          pane.executeEdits(
            command,
            [
              {
                range: Range.fromPositions(
                  model.getPositionAt(start),
                  model.getPositionAt(end),
                ),
                text,
              },
            ],
            () => [Selection.fromPositions(model.getPositionAt(caret))],
          );
          pane.pushUndoStop();
        };
        worker.onerror = (event) => {
          event.preventDefault();
          fail(failed);
        };
        worker.onmessageerror = () => fail(failed);
        const { insertSpaces, indentSize } = model.getOptions();
        report(
          tr(
            "後置テンプレートの対象を解析しています…",
            "Analyzing the postfix template…",
          ),
        );
        try {
          worker.postMessage({
            path: model.uri.path,
            text: model.getValue(),
            offset,
            indentUnit: insertSpaces ? " ".repeat(indentSize) : "\t",
            eol: model.getEOL(),
          } satisfies PostfixRequest);
        } catch {
          fail(failed);
        }
      });
    },
  });
  return {
    dispose() {
      cancelPending?.();
      action.dispose();
      content.dispose();
      composition.dispose();
      cursor.dispose();
    },
  };
}
