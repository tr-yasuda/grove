import { runBoundedLookup } from "./boundedLookup.ts";
import type {
  DependencyTypeRequest,
  DependencyTypeResult,
} from "./dependencyTypeContract.ts";

const LOOKUP_DEADLINE_MS = 5_000;
const workerEntry = new URL(
  import.meta.url.endsWith(".ts")
    ? "./dependencyTypeWorker.ts"
    : "./dependencyTypeWorker.js",
  import.meta.url,
);

export type DependencyTypeLookup = {
  root: string;
  path: string;
  request: DependencyTypeRequest;
};

export function lookupDependencyType(lookup: DependencyTypeLookup) {
  return runBoundedLookup<DependencyTypeResult>(
    workerEntry,
    lookup,
    LOOKUP_DEADLINE_MS,
  );
}
