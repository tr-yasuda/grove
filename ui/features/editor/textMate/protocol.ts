import type { TextMateBundleSource } from "../../../../src/modules/textMate/bundle.ts";

export type TextMateBinding = { suffix: string; scope: string };
export type TextMateSpan = {
  line: number;
  start: number;
  end: number;
  color: "comment" | "keyword" | "string" | "number";
};

export type TextMateRequest =
  | { kind: "inspect"; bundle: TextMateBundleSource }
  | {
      kind: "color";
      bundle: TextMateBundleSource;
      scope: string;
      source: string;
    };
export type TextMateResult =
  | { kind: "bindings"; bindings: TextMateBinding[] }
  | { kind: "spans"; spans: TextMateSpan[] }
  | { kind: "unavailable"; reason?: TextMateFailure };

export type TextMateFailure = "grammar" | "limit" | "timeout";

export const textMateScopeName = /^[\w+-]+(?:\.[\w+-]+)+$/;
export const textMateSuffix = /^\.[\w+-]+(?:\.[\w+-]+)*$/;

export function supportsTextMate(path: string, language: string) {
  // JSON5 gained built-in colors after user bundles could claim its extension.
  // Monaco registers OCaml's extensions under its F# tokenizer.
  return (
    language === "plaintext" ||
    (language === "json5" && /\.json5$/i.test(path)) ||
    (language === "fsharp" && /\.mli?$/i.test(path))
  );
}

export const MAX_TEXT_MATE_SOURCE_UTF16 = 256 * 1024;
export const TEXT_MATE_WORKER_TIMEOUT_MS = 2_000;
