import { checkDocument, type Issue } from "./validate.ts";

export type ValidationRequest = { path: string; text: string; version: number };
export type ValidationResult = { version: number; issues: Issue[] };

// Avoid serializing unbounded lists for malformed inputs.
const ISSUE_TRANSFER_LIMIT = 100;

self.onmessage = ({ data: request }: MessageEvent<ValidationRequest>) => {
  const { path, text, version } = request;
  try {
    self.postMessage({
      version,
      issues: checkDocument(path, text).slice(0, ISSUE_TRANSFER_LIMIT),
    } satisfies ValidationResult);
  } catch (error) {
    self.postMessage({
      version,
      issues: [{ line: 1, column: 1, message: String(error) }],
    } satisfies ValidationResult);
  }
};
