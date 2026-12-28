// Register language services before defineTheme initializes Monaco singletons.
import "./languages.ts";
import { editor, languages } from "monaco-editor/editor/editor.api.js";
import "monaco-editor/basic-languages/monaco.contribution.js";
import "../../../node_modules/monaco-editor/esm/vs/base/browser/ui/codicons/codicon/codicon.css";
import "monaco-editor/editor/contrib/find/browser/findController.js";
import "monaco-editor/editor/contrib/clipboard/browser/clipboard.js";
import "monaco-editor/editor/contrib/wordOperations/browser/wordOperations.js";
import "monaco-editor/editor/contrib/linesOperations/browser/linesOperations.js";
import "monaco-editor/editor/contrib/comment/browser/comment.js";
import "monaco-editor/editor/contrib/bracketMatching/browser/bracketMatching.js";
import "monaco-editor/features/stickyScroll/register.js";

editor.defineTheme("grove", {
  base: "vs-dark",
  inherit: true,
  rules: [
    { token: "comment", foreground: "7D9589" },
    { token: "keyword", foreground: "C2A6EA" },
    { token: "string", foreground: "D7BB94" },
    { token: "number", foreground: "8CCCB0" },
  ],
  colors: {
    "editor.background": "#121514",
    "editor.foreground": "#D7DFDB",
    "editorLineNumber.foreground": "#707C76",
    "editorLineNumber.activeForeground": "#C3D6CE",
    "editor.lineHighlightBackground": "#1A211E",
    "editor.selectionBackground": "#235A48",
    "editor.inactiveSelectionBackground": "#224636",
    "editorCursor.foreground": "#58C794",
    "diffEditor.insertedLineBackground": "#227C503D",
    "diffEditor.removedLineBackground": "#923F473D",
    "diffEditor.insertedTextBackground": "#379E664A",
    "diffEditor.removedTextBackground": "#D2656D47",
    focusBorder: "#307556",
    "quickInput.background": "#1a201d",
    "quickInput.foreground": "#d7dfdb",
    "quickInputList.focusBackground": "#235a48",
    "quickInputList.focusForeground": "#f1fbf6",
    "quickInputList.focusHighlightForeground": "#aaf4cd",
    "list.highlightForeground": "#7ed9a8",
    "pickerGroup.foreground": "#a8c8b8",
    "input.background": "#101412",
    "input.border": "#39453e",
    "widget.border": "#39453e",
    "widget.shadow": "#0009",
  },
});
export function language(path: string) {
  const name = path.split("/").pop()?.toLowerCase() ?? "";
  if (name.endsWith(".fxml")) return "xml";
  if (/\.jsonc?$/.test(name)) return "json";
  if (/\.(tsx|mts|cts)$/.test(name)) return "typescript";
  if (/\.(jsx|mjs|cjs)$/.test(name)) return "javascript";

  return (
    languages
      .getLanguages()
      .find(
        (l) =>
          l.filenames?.some((f) => f.toLowerCase() === name) ||
          l.extensions?.some((ext) => name.endsWith(ext)),
      )?.id ?? "plaintext"
  );
}

export const options: editor.IStandaloneEditorConstructionOptions = {
  theme: "grove",
  automaticLayout: true,
  fontFamily: '"JetBrains Mono", "SFMono-Regular", Consolas, monospace',
  fontSize: 13,
  lineHeight: 21,
  lineNumbersMinChars: 3,
  minimap: { enabled: false },
  scrollBeyondLastLine: false,
  padding: { top: 8, bottom: 8 },
  stickyScroll: { enabled: false },
  renderLineHighlight: "all",
  fixedOverflowWidgets: true,
  contextmenu: true,
  links: false,
  unicodeHighlight: { ambiguousCharacters: false },
};
