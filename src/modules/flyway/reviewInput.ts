import { basename } from "node:path";
import { text } from "../git/validation.ts";
import type { FlywayReviewProblem, FlywaySource } from "./reviewContract.ts";

export class FlywayReviewInputError extends Error {
  readonly kind: FlywayReviewProblem;
  readonly path?: string;

  constructor(kind: FlywayReviewProblem, path?: string) {
    super("Flyway review input is unavailable");
    this.kind = kind;
    this.path = path;
  }
}

// Reading both revisions shares the working-copy queue with saves. Bound the
// walk and the captured bytes independently so large trees cannot starve it.
export const MAX_REVIEW_ENTRIES = 10_000;
const MAX_REVIEW_FILES = 500;
const MAX_REVIEW_BYTES = 8 * 1024 * 1024;

export function captureBudget() {
  let files = 0;
  let bytes = 0;
  return (size: number, path: string) => {
    files++;
    bytes += size;
    if (files > MAX_REVIEW_FILES || bytes > MAX_REVIEW_BYTES)
      throw new FlywayReviewInputError("limited", path);
  };
}

export function isFlywaySource(path: string) {
  const name = basename(path);
  if (/\.sql(?:\.conf)?$/i.test(name)) {
    if (/\.sql$/i.test(name) || name.endsWith(".conf")) return true;
    throw new FlywayReviewInputError("unsupported", path);
  }
  if (
    /^flyway.*\.(?:conf|toml)$/i.test(name) ||
    /^[VBRU](?:[0-9]|__).*\.(?:java|class|ddl)$/i.test(name)
  )
    throw new FlywayReviewInputError("unsupported", path);
  return false;
}

export function addFlywaySource(
  sources: Map<string, FlywaySource>,
  path: string,
  bytes: Buffer,
) {
  try {
    sources.set(path, { path, text: text(bytes) });
  } catch {
    throw new FlywayReviewInputError("unsupported", path);
  }
}

export function pathInSqlRoot(path: string, root: string) {
  return path === root || root === "." || path.startsWith(`${root}/`);
}
