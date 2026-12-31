import {
  createMathMarkupBudget,
  isBoundedMathRequest,
  isMathFormula,
  MATH_RENDER_TIMEOUT_MS,
  MAX_MATH_FORMULAS,
  type MathFormula,
} from "./mathLimits.ts";

function abortError() {
  return new DOMException("Markdown math rendering aborted", "AbortError");
}

export function renderMath(
  formulas: readonly MathFormula[],
  signal: AbortSignal,
): Promise<(string | null)[]> {
  if (signal.aborted) return Promise.reject(abortError());
  if (formulas.length > MAX_MATH_FORMULAS) {
    return Promise.reject(Error("Too many Markdown formulas"));
  }
  const renderable: MathFormula[] = [];
  const positions: number[] = [];
  const mathml: (string | null)[] = Array.from(
    { length: formulas.length },
    () => null,
  );
  formulas.forEach((formula, index) => {
    if (!isMathFormula(formula)) return;
    renderable.push({ tex: formula.tex, display: formula.display });
    positions.push(index);
  });
  if (!isBoundedMathRequest(renderable)) {
    return Promise.reject(Error("Markdown formula input is too large"));
  }
  if (renderable.length === 0) return Promise.resolve(mathml);

  return new Promise((resolve, reject) => {
    let mathWorker: Worker | undefined;
    let pending = true;
    const deadline = performance.now() + MATH_RENDER_TIMEOUT_MS;
    const abort = () => fail(abortError());
    const timeOut = () =>
      fail(
        new DOMException("Markdown math rendering timed out", "TimeoutError"),
      );
    const workerFailed = () => fail(Error("Markdown math rendering failed"));
    const timer = setTimeout(timeOut, MATH_RENDER_TIMEOUT_MS);

    function stop() {
      pending = false;
      clearTimeout(timer);
      signal.removeEventListener("abort", abort);
      if (!mathWorker) return;
      mathWorker.onmessage = null;
      mathWorker.onerror = null;
      mathWorker.onmessageerror = null;
      mathWorker.terminate();
    }

    function fail(error: Error) {
      if (!pending) return;
      stop();
      reject(error);
    }

    signal.addEventListener("abort", abort, { once: true });
    try {
      mathWorker = new Worker(new URL("./math.worker.ts", import.meta.url), {
        type: "module",
      });
      mathWorker.onerror = (event) => {
        event.preventDefault();
        workerFailed();
      };
      mathWorker.onmessageerror = workerFailed;
      mathWorker.onmessage = ({ data }: MessageEvent<unknown>) => {
        if (!pending) return;
        if (performance.now() >= deadline) return timeOut();
        if (!Array.isArray(data) || data.length !== positions.length) {
          return workerFailed();
        }
        const budget = createMathMarkupBudget();
        for (const [replyIndex, position] of positions.entries()) {
          const markup: unknown = data[replyIndex];
          if (markup === null) continue;
          if (!budget.take(markup)) return workerFailed();
          mathml[position] = markup;
        }
        stop();
        resolve(mathml);
      };
      mathWorker.postMessage(renderable);
    } catch {
      workerFailed();
    }
  });
}
