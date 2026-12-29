import { Worker } from "node:worker_threads";
import type { HelmReviewResult, HelmReviewSide } from "./contract.ts";

const COMPARISON_TIMEOUT_MS = 8_000;
const MAX_COMPARISON_HEAP_MIB = 128;
const workerEntry = new URL(
  import.meta.url.endsWith(".ts")
    ? "./manifestWorker.ts"
    : "./manifestWorker.js",
  import.meta.url,
);

export type HelmRenderings = Record<HelmReviewSide, Uint8Array[]>;

export type HelmManifestComparison = {
  manifests: HelmRenderings;
  matchingInputs: boolean;
};

export function compareHelmManifests(
  renderings: HelmRenderings,
  matchingInputs: boolean,
  signal: AbortSignal,
): Promise<HelmReviewResult> {
  if (signal.aborted) return Promise.resolve({ kind: "cancelled" });
  try {
    const base = renderings.base.map((bytes) => Uint8Array.from(bytes));
    const workspace = renderings.workspace.map((bytes) =>
      Uint8Array.from(bytes),
    );
    const worker = new Worker(workerEntry, {
      workerData: {
        manifests: { base, workspace },
        matchingInputs,
      } satisfies HelmManifestComparison,
      transferList: [...base, ...workspace].map(({ buffer }) => buffer),
      resourceLimits: { maxOldGenerationSizeMb: MAX_COMPARISON_HEAP_MIB },
    });
    return new Promise((resolve) => {
      let result: HelmReviewResult | undefined;
      function stop(kind: "cancelled" | "limited") {
        result = { kind };
        void worker.terminate().catch(() => {});
      }
      const cancel = () => stop("cancelled");
      const timer = setTimeout(() => stop("limited"), COMPARISON_TIMEOUT_MS);
      timer.unref();
      signal.addEventListener("abort", cancel, { once: true });
      worker.once("message", (reply: HelmReviewResult) => {
        result ??= reply;
      });
      worker.once("error", (error) => {
        result ??= {
          kind:
            error instanceof Error &&
            "code" in error &&
            error.code === "ERR_WORKER_OUT_OF_MEMORY"
              ? "limited"
              : "unavailable",
        };
      });
      worker.once("exit", () => {
        signal.removeEventListener("abort", cancel);
        clearTimeout(timer);
        resolve(result ?? { kind: "unavailable" });
      });
    });
  } catch {
    return Promise.resolve({ kind: "unavailable" });
  }
}
