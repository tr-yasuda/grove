import { stripVTControlCharacters } from "node:util";
import { z } from "zod";
import {
  gradleDependencyQuerySchema,
  type GradleDependencyQuery,
} from "./gradleDependencies.ts";

// Activity loads up to 150 results per page. Preserve the tree's start and the end of diagnostics.
const MAX_REPORT_UTF16 = 32768;
const MAX_DIAGNOSTICS_UTF16 = 8192;
const LINE_BOUNDARY_UTF16 = 512;

export const gradleDependencyOutputSchema = z.object({
  query: gradleDependencyQuerySchema,
  stdout: z.string().max(MAX_REPORT_UTF16),
  stdoutTruncated: z.boolean(),
  stderr: z.string().max(MAX_DIAGNOSTICS_UTF16),
  stderrTruncated: z.boolean(),
  resolutionFailed: z.boolean(),
});

export type GradleDependencyOutput = z.infer<
  typeof gradleDependencyOutputSchema
>;

export class GradleDependencyCapture {
  readonly result: GradleDependencyOutput;
  private line = "";

  constructor(query: GradleDependencyQuery) {
    this.result = {
      query,
      stdout: "",
      stdoutTruncated: false,
      stderr: "",
      stderrTruncated: false,
      resolutionFailed: false,
    };
  }

  private findResolutionFailure(text: string) {
    if (this.result.resolutionFailed) return;
    for (let offset = 0; offset < text.length;) {
      const newline = text.indexOf("\n", offset);
      const end = newline === -1 ? text.length : newline;
      this.line += text.slice(offset, end);
      if (newline === -1) {
        // Gradle identifies failed dependency rows at the start and marks them at the end.
        if (this.line.length > 2 * LINE_BOUNDARY_UTF16)
          this.line =
            this.line.slice(0, LINE_BOUNDARY_UTF16) +
            this.line.slice(-LINE_BOUNDARY_UTF16);
        return;
      }
      const dependency = /^[ |]*[+\\]--- |^[^\s:]+:[^\s:]+|^project /u.test(
        this.line,
      );
      this.result.resolutionFailed =
        dependency && / FAILED(?: \([c*]\))?\s*$/u.test(this.line);
      this.line = "";
      if (this.result.resolutionFailed) return;
      offset = end + 1;
    }
  }

  finishStdout() {
    this.findResolutionFailure("\n");
  }

  write(stream: "stdout" | "stderr", chunk: string) {
    const text = stripVTControlCharacters(chunk);
    const output = this.result;
    if (stream === "stdout") {
      this.findResolutionFailure(text);
      if (output.stdoutTruncated) return;
      output.stdout += text;
      if (output.stdout.length > MAX_REPORT_UTF16) {
        output.stdout = output.stdout
          .slice(0, MAX_REPORT_UTF16)
          .replace(/[\uD800-\uDBFF]$/u, "");
        output.stdoutTruncated = true;
      }
    } else {
      output.stderr += text;
      if (output.stderr.length > MAX_DIAGNOSTICS_UTF16) {
        output.stderr = output.stderr
          .slice(-MAX_DIAGNOSTICS_UTF16)
          .replace(/^[\uDC00-\uDFFF]/u, "");
        output.stderrTruncated = true;
      }
    }
  }
}
