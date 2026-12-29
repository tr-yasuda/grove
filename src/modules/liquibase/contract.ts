import { z } from "zod";
import { revision, validatePath } from "../git/validation.ts";

export const liquibasePathLimit = 512;

export function hasUnsafeLiquibasePathCharacters(path: string) {
  return (
    path.includes("\\") ||
    path.includes(":") ||
    Array.from(path).some((character) => {
      const code = character.charCodeAt(0);
      return code < 32 || code === 127;
    })
  );
}

function checkoutPath(path: string) {
  validatePath(path);
  if (hasUnsafeLiquibasePathCharacters(path))
    throw Error("作業ツリー内の相対パスを指定してください。");
  return path;
}

const checkoutFile = z.string().max(liquibasePathLimit).transform(checkoutPath);
export const liquibaseRequest = z.strictObject({
  base: z.string().transform(revision),
  changelog: checkoutFile.refine((path) => /\.(xml|ya?ml)$/i.test(path)),
  searchRoot: z.union([z.literal("."), checkoutFile]),
});
export type LiquibaseRequest = z.infer<typeof liquibaseRequest>;

export type LiquibaseSide = "base" | "worktree";
export type LiquibaseLocation = { path: string; line: number; version: string };
export type LiquibaseIdentity = {
  id: string;
  author: string;
  logicalPath: string;
};
export type LiquibaseChange = LiquibaseIdentity & {
  status: "added" | "changed" | "removed" | "reordered";
  reordered?: true;
  before?: LiquibaseLocation;
  after?: LiquibaseLocation;
};
export type LiquibaseIssueCode =
  | "missingRoot"
  | "missingInclude"
  | "optionalInclude"
  | "missingSql"
  | "outsideSearchRoot"
  | "unsafePath"
  | "unreadable"
  | "syntax"
  | "unsupported"
  | "includeAll"
  | "variable"
  | "duplicate"
  | "cycle"
  | "limit";
export type LiquibaseIssue = {
  kind: LiquibaseIssueCode;
  side: LiquibaseSide;
  path: string;
  line?: number;
  referenced?: string;
  identity?: LiquibaseIdentity;
};
export type LiquibaseResult =
  | {
      kind: "compared";
      complete: boolean;
      preconditionsChanged: boolean;
      changes: LiquibaseChange[];
      issues: LiquibaseIssue[];
    }
  | {
      kind:
        | "inputChanged"
        | "invalidBaseline"
        | "unavailable"
        | "busy"
        | "cancelled";
    };
