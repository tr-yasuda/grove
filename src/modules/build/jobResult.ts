import { fileURLToPath } from "node:url";
import { stripVTControlCharacters } from "node:util";
import { z } from "zod";
import { validatePath } from "../git/validation.ts";

// One event per job. Limit both stored diagnostics and work on untrusted output.
const MAX_LOCATIONS = 12;
const MAX_PATH_CHARS = 512;
const MAX_DIAGNOSTIC_CHARS = 2048;
const MAX_SUMMARY_CHARS = 200;
const pathSchema = z
  .string()
  .min(1)
  .max(MAX_PATH_CHARS)
  .refine((path) => {
    if (/[\\:\p{Cc}]/u.test(path)) return false;
    try {
      validatePath(path);
      return true;
    } catch {
      return false;
    }
  });
const locationSchema = z.object({ path: pathSchema, line: z.int().positive() });
export const QUINT_OUTPUT_CHARS = 8192; // Keep the end of traces beside their run result.
const quintResult = z.object({
  path: pathSchema,
  mode: z.enum(["typecheck", "test", "run"]),
  output: z.string().max(QUINT_OUTPUT_CHARS),
});
const resultSchema = z.object({
  state: z.enum(["completed", "failed", "interrupted"]),
  command: z.string().min(1),
  quint: quintResult.optional(),
  revision: z.string().regex(/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/),
  summary: z.string().max(MAX_SUMMARY_CHARS).optional(),
  locations: z.array(locationSchema).max(MAX_LOCATIONS),
});
export type JobResult = z.infer<typeof resultSchema>;
export type JobEvidence = Omit<JobResult, "state">;
export function decodeJobResult(text: string) {
  try {
    return resultSchema.safeParse(JSON.parse(text)).data;
  } catch {
    return undefined;
  }
}

// Parse each pipe independently. Never stitch a stdout path to a stderr line.
export class JobDiagnostics {
  private readonly cwd: string;
  private readonly locations = new Map<
    string,
    JobResult["locations"][number]
  >();
  private summary?: string;
  constructor(cwd: string) {
    this.cwd = cwd;
  }
  stream() {
    let partial = "";
    let overlong = false;
    return (chunk: string) => {
      let offset = 0;
      while (offset < chunk.length) {
        const newline = chunk.indexOf("\n", offset);
        const end = newline === -1 ? chunk.length : newline;
        if (partial.length + end - offset > MAX_DIAGNOSTIC_CHARS)
          overlong = true;
        if (!overlong) partial += chunk.slice(offset, end);
        if (newline === -1) break;
        if (!overlong) this.consume(partial);
        partial = "";
        overlong = false;
        offset = end + 1;
      }
    };
  }
  private consume(raw: string) {
    const message = stripVTControlCharacters(raw).trim();
    if (
      message.length <= MAX_SUMMARY_CHARS &&
      /^(?:Tests\s*:?\s+\d+\s+(?:passed|failed|skipped|todo)|test result: (?:ok|FAILED)\.|=+ \d+ (?:passed|failed|skipped))/.test(
        message,
      )
    ) {
      // A successful doc-test pass must not hide an earlier failing suite.
      if (!this.summary || !/FAILED\.|\b[1-9]\d*\s+failed\b/.test(this.summary))
        this.summary = message;
      return;
    }
    if (this.locations.size >= MAX_LOCATIONS) return;
    // Vitest, Jest/V8, Rust, Go, pytest and TypeScript diagnostics.
    const point = message
      .replace(/^thread '.+'(?: \(\d+\))? panicked at /, "")
      .replace(/^at\s+[^():]+ \((.+)\)$/, "$1")
      .replace(/^(?:❯|-->|at)\s+/u, "");
    const match =
      /^([^:]+\.[\w-]+)(?::(\d+)(?::\d+)?(?=[:\s]|$)|\((\d+),\d+\):)/.exec(
        point.replace(/^file:\/\//, ""),
      );
    if (!match) return;
    let file = match[1];
    if (point.startsWith("file://")) {
      try {
        file = fileURLToPath("file://" + file);
      } catch {
        return;
      }
    }
    // Go test reports package-local filenames even for recursive runs.
    // A root file with that basename can be unrelated to the failing test.
    if (/^(?:\.\/)?[^/]+\.go$/.test(file)) return;
    const path = file.startsWith(this.cwd + "/")
      ? file.slice(this.cwd.length + 1)
      : file.replace(/^\.\//, "");
    const location = locationSchema.safeParse({
      path,
      line: Number(match[2] ?? match[3]),
    });
    if (location.success)
      this.locations.set(JSON.stringify(location.data), location.data);
  }
  evidence(command: string, revision: string): JobEvidence {
    return {
      command,
      revision,
      summary: this.summary,
      locations: [...this.locations.values()],
    };
  }
}
