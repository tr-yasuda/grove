import { z } from "zod";
import { revision, validatePath } from "../git/validation.ts";

const directory = z
  .string()
  .max(1024)
  .transform((path) => {
    if (path !== ".") validatePath(path);
    return path;
  });

export const kustomizeRequest = z.strictObject({
  base: z.string().transform(revision),
  root: directory,
  overlay: directory,
});
export type KustomizeRequest = z.infer<typeof kustomizeRequest>;

export type ResourceChange = {
  apiVersion: string;
  kind: string;
  namespace: string;
  name: string;
  status: "added" | "changed" | "removed";
  fields: string[];
};

type Side = "base" | "worktree";
export type KustomizeResult =
  | { kind: "compared"; changes: ResourceChange[] }
  | { kind: "failed" | "input" | "limited"; side: Side }
  | {
      kind:
        | "missing"
        | "unavailable"
        | "cancelled"
        | "busy"
        | "comparisonLimit"
        | "comparisonTimedOut"
        | "comparisonUnavailable";
    };
