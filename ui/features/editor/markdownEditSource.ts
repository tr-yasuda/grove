import type { editor, Selection } from "monaco-editor/editor/editor.api.js";

export type MarkdownEditSource = {
  path: string;
  session: string;
  model: editor.ITextModel;
  line: number;
  listSelection?: Selection | "multiple";
  version: number;
  text: string;
};
