import { postfixEdit } from "./postfixTemplate.ts";

export type PostfixRequest = {
  path: string;
  text: string;
  offset: number;
  indentUnit: string;
  eol: string;
};

self.onmessage = ({ data }: MessageEvent<PostfixRequest>) => {
  const { path, text, offset, indentUnit, eol } = data;
  self.postMessage(postfixEdit(path, text, offset, indentUnit, eol) ?? null);
};
