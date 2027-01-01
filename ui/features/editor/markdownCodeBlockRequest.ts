export type CodeBlockRequest = {
  text: string;
  start: number;
  end: number;
  language: string;
};
export type CodeBlockResult =
  | {
      kind: "edit";
      from: number;
      to: number;
      replacement: string;
      cursor: number;
    }
  | { kind: "outside" | "language" | "limit" };
