import type { editor } from "monaco-editor/editor/editor.api.js";

export type MarkdownEditSource = {
  path: string;
  session: string;
  model: editor.ITextModel;
  line: number;
  version: number;
  text: string;
};
