import { checkWordCharacters, checkWordLimits } from "./wordLimits.ts";
import WordWorker from "./word.worker.ts?worker";

// Document layout and ZIP compression run off the editor thread. Bound stalled conversions.
const conversionTimeoutMs = 30_000;

export async function prepareWord(content: string) {
  checkWordCharacters(content);
  checkWordLimits(content);
  const worker = new WordWorker();
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await new Promise<Blob>((resolve, reject) => {
      function fail() {
        reject(Error("Word 文書を作成できませんでした。"));
      }
      timer = setTimeout(fail, conversionTimeoutMs);
      worker.onerror = fail;
      worker.onmessageerror = fail;
      worker.onmessage = ({ data }: MessageEvent<unknown>) => {
        if (data instanceof Blob && data.size > 0) resolve(data);
        else fail();
      };
      try {
        worker.postMessage(content);
      } catch {
        fail();
      }
    });
  } finally {
    clearTimeout(timer);
    worker.terminate();
  }
}
