import { editor, type IPosition } from "monaco-editor/editor/editor.api.js";

export type LineEndings = "LF" | "CRLF" | "none" | "mixed" | "CR";

export function originalEndings(text: string): LineEndings {
  const crlf = text.includes("\r\n");
  const lf = /(?:^|[^\r])\n/.test(text);
  const cr = /\r(?!\n)/.test(text);
  if ((crlf && (lf || cr)) || (lf && cr)) return "mixed";
  if (cr) return "CR";
  if (crlf) return "CRLF";
  return lf ? "LF" : "none";
}

export function modelEndings(model: editor.ITextModel) {
  if (model.getLineCount() === 1) return "none";
  return model.getEOL() === "\r\n" ? "CRLF" : "LF";
}

export function changeEndings(model: editor.ITextModel, value: string) {
  if (value !== "LF" && value !== "CRLF") return;
  if (model.getLineCount() === 1 || value === modelEndings(model)) return;
  model.pushStackElement();
  model.pushEOL(editor.EndOfLineSequence[value]);
  model.pushStackElement();
}

// Monaco retains the original BOM outside the editable range and converts inserted
// newlines to the model's EOL. A recovery copy contains both in its saved text.
export function restoreEditorText(
  pane: editor.IStandaloneCodeEditor,
  model: editor.ITextModel,
  text: string,
) {
  const bom = model.getValueLength(undefined, true) !== model.getValueLength();
  const content = bom && text.startsWith("\uFEFF") ? text.slice(1) : text;
  // Monaco 0.58 uses offsets from the old EOL when undoing a replacement.
  // Combining it with pushEOL can leave trailing text in a supposedly clean buffer.
  if (content.replace(/\r\n?|\n/g, model.getEOL()) !== model.getValue()) {
    model.pushStackElement();
    const restored = pane.executeEdits("recover", [
      { range: model.getFullModelRange(), text: content },
    ]);
    if (!restored) return false;
    model.pushStackElement();
  }
  changeEndings(model, originalEndings(content));
  return true;
}

// Monaco strips the BOM and normalizes line endings when it reads saved text.
export function savedModelOffset(
  source: string,
  model: editor.ITextModel,
  cursor: IPosition,
) {
  const bomLength = source.startsWith("\ufeff") ? 1 : 0;
  if (
    source.slice(bomLength).replace(/\r\n?|\n/gu, model.getEOL()) !==
    model.getValue()
  )
    return undefined;
  let offset = bomLength;
  let line = 1;
  for (const newline of source.matchAll(/\r\n?|\n/gu)) {
    if (line++ === cursor.lineNumber) break;
    offset = newline.index + newline[0].length;
  }
  return offset + cursor.column - 1;
}
