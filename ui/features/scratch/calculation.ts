import { runIsolatedTextWorker } from "../../shared/isolatedTextWorker.ts";
import { tr } from "../../shared/ja.ts";
import {
  readScratchNote,
  readScratchSummary,
  type ScratchSummary,
} from "./storage.ts";

export const scratchLoadError = tr(
  "スクラッチを読み込めませんでした。",
  "Couldn't load scratch notes.",
);

export function isCalculationScratch(scratch: ScratchSummary) {
  return !scratch.archived && scratch.language === "javascript";
}

function matchesCalculationVersion(
  expected: ScratchSummary,
  actual: ScratchSummary,
) {
  return actual.revision === expected.revision && isCalculationScratch(actual);
}

function changedCalculationError() {
  return Error(
    tr(
      "スクラッチの保存版が変わりました。計算画面と開いているスクラッチを閉じ、一覧から選び直してください。",
      "The saved scratch note changed. Close this dialog and any open scratch note, then select it again from the list.",
    ),
  );
}

export async function readCalculationSource(expected: ScratchSummary) {
  const note = await readScratchNote(expected.id).catch(() => {
    throw Error(scratchLoadError);
  });
  if (!note || !matchesCalculationVersion(expected, note.summary))
    throw changedCalculationError();
  return note.body;
}

export async function verifyCalculationVersion(expected: ScratchSummary) {
  const summary = await readScratchSummary(expected.id).catch(() => {
    throw Error(scratchLoadError);
  });
  if (!summary || !matchesCalculationVersion(expected, summary))
    throw changedCalculationError();
}

export function calculateScratch(
  body: string,
  value: string,
  signal: AbortSignal,
) {
  // The worker console is collected by developer tools and would otherwise log the input.
  const source = `
    Object.defineProperty(globalThis, "console", {
      value: new Proxy(Object.create(null), { get: () => () => {} }),
      writable: false,
      configurable: false,
    });
    addEventListener("unhandledrejection", (event) => event.preventDefault());
    function activate(input) {
      const calculateValue = (() => {
        ${body}
        ;return calculate;
      })();
      return calculateValue(input.value);
    }
  `;
  return runIsolatedTextWorker(
    { source, validate: false, input: { value } },
    signal,
    (failure) =>
      ({
        failed: tr(
          "計算できませんでした。JavaScript の構文を確認し、calculate(value) から文字列を返してください。",
          "Calculation failed. Check the JavaScript syntax and return a string from calculate(value).",
        ),
        timeout: tr(
          "計算が制限時間を超えました。",
          "The calculation timed out.",
        ),
        limit: tr(
          "計算結果が上限を超えました。",
          "The calculation result exceeded the limit.",
        ),
      })[failure],
  );
}
