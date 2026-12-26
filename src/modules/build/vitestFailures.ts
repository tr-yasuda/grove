import { z } from "zod";
import { jobLocationSchema, locationInCheckout } from "./jobLocation.ts";

// JSON includes errors and coverage that the history does not need to persist.
const MAX_REPORT_UTF16 = 512 * 1024;
const MAX_FAILURES = 32;
const REPORT_PREFIX = '{"numTotalTestSuites":';
const MAX_NAME_UTF16 = 240;
const NAME_EDGE_UTF16 = MAX_NAME_UTF16 / 2;
const failureEvidence = z.object({
  name: z.string().min(1).max(MAX_NAME_UTF16),
  nameEnding: z.string().min(1).max(NAME_EDGE_UTF16).optional(),
  location: jobLocationSchema.optional(),
});
export const testFailuresSchema = z.object({
  total: z.int().nonnegative().optional(),
  incomplete: z.literal(true).optional(),
  entries: z.array(failureEvidence).max(MAX_FAILURES),
});
export type TestFailures = z.infer<typeof testFailuresSchema>;

const vitestReport = z.object({
  success: z.boolean(),
  numTotalTests: z.int().nonnegative(),
  numFailedTests: z.int().nonnegative(),
  testResults: z.array(
    z.object({
      name: z.string(),
      assertionResults: z.array(
        z.object({
          status: z.enum(["failed", "passed", "pending", "skipped", "todo"]),
          fullName: z.string(),
          location: z.object({ line: z.unknown() }).optional().catch(undefined),
        }),
      ),
    }),
  ),
});

function parseReport(
  line: string,
  cwd: string,
): TestFailures | "log" | undefined {
  let decoded: unknown;
  try {
    decoded = JSON.parse(line);
  } catch {
    return;
  }
  if (
    decoded &&
    typeof decoded === "object" &&
    !("testResults" in decoded) &&
    !("numTotalTests" in decoded)
  )
    return "log";
  const report = vitestReport.safeParse(decoded).data;
  if (!report || (report.success && report.numFailedTests > 0)) return;
  const entries: TestFailures["entries"] = [];
  let tests = 0;
  let failures = 0;
  let pending = false;
  for (const file of report.testResults) {
    for (const assertion of file.assertionResults) {
      tests++;
      pending ||= assertion.status === "pending";
      if (assertion.status !== "failed") continue;
      failures++;
      if (entries.length === MAX_FAILURES) continue;
      const name = assertion.fullName.trim();
      if (!name) continue;
      const nameEvidence =
        name.length <= MAX_NAME_UTF16
          ? { name }
          : {
              name: name
                .slice(0, NAME_EDGE_UTF16)
                .replace(/[\uD800-\uDBFF]$/, ""),
              nameEnding: name
                .slice(-NAME_EDGE_UTF16)
                .replace(/^[\uDC00-\uDFFF]/, ""),
            };
      // includeTaskLocation points to the test declaration. The stack may
      // point into setup hooks, dependencies, or files modified during the run.
      const location = locationInCheckout(
        cwd,
        file.name,
        assertion.location?.line,
      );
      entries.push(location ? { ...nameEvidence, location } : nameEvidence);
    }
  }
  if (tests !== report.numTotalTests || failures !== report.numFailedTests)
    return;
  return pending ? { incomplete: true, entries } : { total: failures, entries };
}

export class VitestFailures {
  private readingReport = false;
  private lineHasOutput = false;
  private pending: string | undefined = "";
  private result?: TestFailures;
  private readonly cwd: string;

  constructor(cwd: string) {
    this.cwd = cwd;
  }

  // A global setup can write before the JSON without ending its line. Keep
  // that output, but keep the report itself out of the bounded log buffer.
  write(chunk: string): string {
    let output = "";
    let offset = 0;
    while (offset < chunk.length) {
      const newline = chunk.indexOf("\n", offset);
      const end = newline < 0 ? chunk.length : newline;
      let part = chunk.slice(offset, end);
      if (!this.readingReport) {
        const text = (this.pending ?? "") + part;
        const reportStart = text.indexOf(REPORT_PREFIX);
        if (reportStart >= 0) {
          output += text.slice(0, reportStart);
          this.lineHasOutput ||= reportStart > 0;
          this.readingReport = true;
          this.pending = "";
          part = text.slice(reportStart);
        } else {
          const brace = text.lastIndexOf("{");
          const possiblePrefix = brace < 0 ? "" : text.slice(brace);
          this.pending = REPORT_PREFIX.startsWith(possiblePrefix)
            ? possiblePrefix
            : "";
          const ordinary = text.slice(0, text.length - this.pending.length);
          output += ordinary;
          this.lineHasOutput ||= ordinary.length > 0;
        }
      }
      if (this.readingReport && this.pending !== undefined) {
        if (this.pending.length + part.length > MAX_REPORT_UTF16) {
          this.remember();
          this.pending = undefined;
        } else this.pending += part;
      }
      if (newline < 0) break;
      if (this.readingReport) {
        if (this.pending !== undefined) {
          const parsed = parseReport(this.pending, this.cwd);
          if (parsed === "log") {
            output += this.pending;
            this.lineHasOutput = true;
          } else this.remember(parsed);
        }
        if (this.lineHasOutput) output += "\n";
      } else output += (this.pending ?? "") + "\n";
      this.readingReport = false;
      this.lineHasOutput = false;
      this.pending = "";
      offset = end + 1;
    }
    return output;
  }

  finish(): string {
    const trailingOutput = this.readingReport ? "" : (this.pending ?? "");
    if (this.readingReport && this.pending !== undefined) this.remember();
    this.readingReport = false;
    this.lineHasOutput = false;
    this.pending = "";
    return trailingOutput;
  }

  private remember(report?: TestFailures) {
    if (this.result) {
      this.result = { incomplete: true, entries: this.result.entries };
      return;
    }
    this.result = report ?? {
      incomplete: true,
      entries: [],
    };
  }

  evidence(): TestFailures | undefined {
    return this.result;
  }
}
