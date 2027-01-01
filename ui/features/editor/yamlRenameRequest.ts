export type YamlRenameRequest = {
  text: string;
  start: number;
  end: number;
  name?: string;
  maxEdits: number;
};
export type YamlRenameResult =
  | {
      kind: "target";
      name: string;
      document: number;
      definition: number;
      count: number;
    }
  | { kind: "plan"; edits: { start: number; end: number }[]; after: string }
  | {
      kind:
        | "outside"
        | "invalid"
        | "conflict"
        | "limit"
        | "unchanged"
        | "lineBreak"
        | "syntax";
    };
