import { z } from "zod";
import type { ModulithAnnotation } from "../java/springModulithParser.ts";
import { revision, validatePath } from "../git/validation.ts";

export const PACKAGE_INFO_MAX_BYTES = 64 * 1024;
export const PACKAGE_INFO_MAX_PATH_LENGTH = 1024;
const gitRevision = z.string().transform(revision);

export function isPackageInfo(path: string) {
  return path === "package-info.java" || path.endsWith("/package-info.java");
}

export const springModulithComparison = z.strictObject({
  base: gitRevision,
  target: gitRevision,
});

export const springModulithSelection = z
  .strictObject({
    revision: gitRevision,
    path: z
      .string()
      .max(PACKAGE_INFO_MAX_PATH_LENGTH)
      .refine(isPackageInfo)
      .transform((path) => {
        validatePath(path);
        return path;
      }),
    start: z.int().min(0).max(PACKAGE_INFO_MAX_BYTES),
    end: z.int().positive().max(PACKAGE_INFO_MAX_BYTES),
    version: z.string().regex(/^[0-9a-f]{64}$/),
    worktree: z.boolean(),
  })
  .refine(({ start, end }) => start < end);

export type SpringModulithComparison = z.infer<typeof springModulithComparison>;
export type SpringModulithSelection = z.infer<typeof springModulithSelection>;

export type Declaration = {
  annotation: ModulithAnnotation;
  packageName: string;
  line: number;
  start: number;
  end: number;
  version: string;
};

export type DeclarationChange = {
  path: string;
  kind: ModulithAnnotation["kind"];
  before: Declaration | null;
  after: Declaration | null;
};

export type ReviewIssue = {
  path: string;
  side: "base" | "target";
  escapedPath?: true;
  reason: "syntax" | "unresolved" | "limit" | "input";
};

export type SpringModulithResult =
  | { kind: "compared"; changes: DeclarationChange[]; issues: ReviewIssue[] }
  | {
      kind:
        | "jdk"
        | "unavailable"
        | "busy"
        | "cancelled"
        | "limit"
        | "replacements";
    };

export type SpringModulithSource =
  | { kind: "source"; line: number; declaration: string }
  | { kind: "stale" | "unavailable" | "replacements" };
