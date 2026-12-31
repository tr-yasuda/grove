import WordImportWorker from "./wordImport.worker.ts?worker";

// Bound the compressed input before structured cloning. The worker also limits expanded XML.
const maxFileBytes = 8 * 1024 * 1024;
const conversionTimeoutMs = 30_000;
type Failure = "hidden" | "invalid" | "complex" | "empty";
type Result = { markdown: string; warnings: boolean };

export class WordImportError extends Error {
  readonly code: Failure | "size" | "timeout";
  constructor(code: WordImportError["code"]) {
    super("Word import failed");
    this.code = code;
  }
}
export async function importWord(file: File, signal: AbortSignal) {
  signal.throwIfAborted();
  if (file.size > maxFileBytes) throw new WordImportError("size");
  const worker = new WordImportWorker();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let abort: (() => void) | undefined;
  try {
    return await new Promise<Result>((resolve, reject) => {
      abort = () => reject(signal.reason);
      signal.addEventListener("abort", abort, { once: true });
      timer = setTimeout(
        () => reject(new WordImportError("timeout")),
        conversionTimeoutMs,
      );
      worker.onerror = worker.onmessageerror = () =>
        reject(new WordImportError("invalid"));
      worker.onmessage = ({
        data,
      }: MessageEvent<Result | { code: Failure }>) => {
        if ("code" in data) reject(new WordImportError(data.code));
        else resolve(data);
      };
      worker.postMessage(file);
    });
  } finally {
    clearTimeout(timer);
    if (abort) signal.removeEventListener("abort", abort);
    worker.terminate();
  }
}
