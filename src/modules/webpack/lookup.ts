import { runBoundedLookup } from "../editor/boundedLookup.ts";
import type { WebpackAliasResult, WebpackImportRequest } from "./contracts.ts";

const WEBPACK_LOOKUP_DEADLINE_MS = 5_000;
const workerEntry = new URL(
  import.meta.url.endsWith(".ts") ? "./worker.ts" : "./worker.js",
  import.meta.url,
);

export type WebpackLookup = {
  root: string;
  path: string;
  request: WebpackImportRequest | { specifier: string };
};

export function lookupWebpackImport(
  lookup: WebpackLookup,
  signal: AbortSignal,
) {
  return runBoundedLookup<WebpackAliasResult>(
    workerEntry,
    lookup,
    WEBPACK_LOOKUP_DEADLINE_MS,
    signal,
  );
}
