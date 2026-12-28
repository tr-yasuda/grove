import { Worker } from "node:worker_threads";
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

export async function lookupDependencyType(
  lookup: DependencyTypeLookup,
): Promise<DependencyTypeResult> {
  try {
    const worker = new Worker(workerEntry, { workerData: lookup });
    return await new Promise((done) => {
      const deadline = setTimeout(() => {
        done({ status: "timeout" });
        void worker.terminate().catch(() => {});
      }, LOOKUP_DEADLINE_MS);
      function finish(result: DependencyTypeResult) {
        clearTimeout(deadline);
        done(result);
      }
      worker.once("message", finish);
      worker.once("error", () => finish({ status: "unreadable" }));
      worker.once("exit", () => finish({ status: "unreadable" }));
    });
  } catch {
    return { status: "unreadable" };
  }
}
