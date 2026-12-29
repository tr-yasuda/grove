import { z } from "zod";
import { revision, validatePath } from "../git/validation.ts";

const MAX_REVIEW_ROOTS = 16;
const MAX_REVIEW_PATH_LENGTH = 1024;
export type FlywayRootInputLimits = {
  roots: typeof MAX_REVIEW_ROOTS;
  pathLength: typeof MAX_REVIEW_PATH_LENGTH;
};

const sqlRoot = z
  .string()
  .max(MAX_REVIEW_PATH_LENGTH)
  .refine((path) => {
    if (path === ".") return true;
    if (/[\p{Cc}\p{Cs}]/u.test(path)) return false;
    try {
      validatePath(path);
      return true;
    } catch {
      return false;
    }
  }, "Invalid SQL root");

export const flywayReviewRequest = z.strictObject({
  base: z.string().transform(revision),
  roots: z.array(sqlRoot).min(1).max(MAX_REVIEW_ROOTS),
});
export type FlywayReviewRequest = z.infer<typeof flywayReviewRequest>;

export type FlywayMigration =
  | { kind: "versioned"; version: string }
  | { kind: "repeatable"; description: string };

export type FlywaySource = { path: string; text: string };
export type FlywayScript = {
  description: string;
  sql: FlywaySource;
  config?: FlywaySource;
};
export type FlywayChange = { migration: FlywayMigration } & (
  | { status: "added"; after: FlywayScript }
  | { status: "removed"; before: FlywayScript }
  | {
      status: "modified" | "renamed";
      before: FlywayScript;
      after: FlywayScript;
      sqlChanged: boolean;
      configChanged: boolean;
    }
);
export type FlywayCollision = {
  migration: FlywayMigration;
  before: FlywayScript[];
  after: FlywayScript[];
};
export type FlywayReviewSide = "base" | "worktree";
export type FlywayReviewProblem =
  | "input"
  | "missing"
  | "limited"
  | "unsupported"
  | "changed";
export type FlywayReviewResult =
  | { kind: "compared"; changes: FlywayChange[]; collisions: FlywayCollision[] }
  | { kind: FlywayReviewProblem; side: FlywayReviewSide; path?: string }
  | { kind: "cancelled" };
