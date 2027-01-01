import BinaryDiffWorker from "./binaryDiff.worker.ts?worker";
import type { BinaryIndex } from "./binaryDiffIndex.ts";

export { indexBytes, pageBytes, type BinaryIndex } from "./binaryDiffIndex.ts";

const binaryDiffTimeoutMs = 5_000;

export async function indexInWorker(
  left: Uint8Array,
  right: Uint8Array,
  signal: AbortSignal,
): Promise<BinaryIndex> {
  signal.throwIfAborted();
  const worker = new BinaryDiffWorker();
  return new Promise((resolve, reject) => {
    let settled = false;
    const deadline = setTimeout(() => {
      finish({ error: new Error("Binary comparison timed out") });
    }, binaryDiffTimeoutMs);

    function finish(result: { index: BinaryIndex } | { error: unknown }) {
      if (settled) return;
      settled = true;
      clearTimeout(deadline);
      signal.removeEventListener("abort", abort);
      worker.terminate();
      if ("index" in result) resolve(result.index);
      else reject(result.error);
    }

    function abort() {
      finish({ error: signal.reason });
    }

    function fail() {
      finish({ error: new Error("Could not compare bytes") });
    }

    signal.addEventListener("abort", abort, { once: true });
    worker.onmessage = ({ data }: MessageEvent<BinaryIndex>) =>
      finish({ index: data });
    worker.onerror = fail;
    worker.onmessageerror = fail;
    try {
      worker.postMessage({ left, right });
    } catch {
      fail();
    }
  });
}
