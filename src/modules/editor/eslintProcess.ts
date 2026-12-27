import { z } from "zod";
import { worktreeEnvironment } from "../../platform/worktreeEnvironment.ts";
import {
  LINT_ISSUE_LIMIT,
  LINT_MESSAGE_LIMIT,
  runLintProcess,
  type LintDiagnostics,
  type LintFailure,
  type LintIssue,
} from "./lintProcess.ts";

export type EslintMode = "check" | "fix";
export type EslintFailure = LintFailure | { kind: "fatal" };

const messageSchema = z.object({
  severity: z.union([z.literal(1), z.literal(2)]),
  ruleId: z.string().nullable(),
  message: z.string(),
  line: z.int().nonnegative().optional(),
  column: z.int().nonnegative().optional(),
  fatal: z.boolean().optional(),
});
const reportSchema = z.tuple([
  z.object({
    filePath: z.string(),
    messages: z.custom<unknown[]>(Array.isArray),
    output: z.string().optional(),
    fatalErrorCount: z.int().nonnegative().optional(),
  }),
]);
export type EslintIssue = LintIssue;

export type EslintResult =
  | EslintFailure
  | { kind: "ignored" }
  | (LintDiagnostics & ({ kind: "checked" } | { kind: "fixed"; text: string }));

function diagnostics(
  stdout: Buffer,
  filename: string,
  mode: EslintMode,
  text: string,
): EslintResult {
  let value: unknown;
  try {
    value = JSON.parse(
      new TextDecoder("utf-8", { fatal: true }).decode(stdout),
    );
  } catch {
    return { kind: "invalidOutput" };
  }
  if (Array.isArray(value) && value.length === 0) return { kind: "ignored" };
  const report = reportSchema.safeParse(value);
  if (!report.success || report.data[0].filePath !== filename)
    return { kind: "invalidOutput" };
  const { messages, output, fatalErrorCount } = report.data[0];
  const fix = mode === "fix";
  if (fix) {
    if (fatalErrorCount === undefined || /[\uD800-\uDFFF]/u.test(output ?? ""))
      return { kind: "invalidOutput" };
    if (fatalErrorCount) return { kind: "fatal" };
  }
  const issues: EslintIssue[] = [];
  const inspectionLimit = fix
    ? messages.length
    : Math.min(messages.length, LINT_ISSUE_LIMIT);
  for (let index = 0; index < inspectionLimit; index++) {
    const parsed = messageSchema.safeParse(messages[index]);
    if (!parsed.success) return { kind: "invalidOutput" };
    const { fatal, ...issue } = parsed.data;
    if (fix && fatal) return { kind: "fatal" };
    if (index < LINT_ISSUE_LIMIT)
      issues.push({
        ...issue,
        ruleId: issue.ruleId?.slice(0, LINT_MESSAGE_LIMIT) ?? null,
        message: issue.message.slice(0, LINT_MESSAGE_LIMIT),
      });
  }
  const [first] = issues;
  // ESLint reports ignored and unconfigured paths as warnings without
  // a rule or position.
  if (
    messages.length === 1 &&
    first?.severity === 1 &&
    first.ruleId === null &&
    first.line === undefined &&
    first.message.startsWith("File ignored ")
  )
    return { kind: "ignored" };
  return fix && output !== undefined && output !== text
    ? { kind: "fixed", text: output, total: messages.length, issues }
    : { kind: "checked", total: messages.length, issues };
}

export async function runEslintProcess(
  cwd: string,
  executable: string,
  filename: string,
  config: string,
  text: string,
  signal: AbortSignal,
  mode: EslintMode,
): Promise<EslintResult> {
  const result = await runLintProcess(
    executable,
    [
      "--stdin",
      "--stdin-filename",
      filename,
      "--format",
      "json",
      "--no-config-lookup",
      "--config",
      config,
      ...(mode === "fix" ? ["--fix-dry-run"] : []),
    ],
    cwd,
    {
      ...worktreeEnvironment(cwd),
      ESLINT_USE_FLAT_CONFIG: "true",
      NO_COLOR: "1",
    },
    text,
    signal,
    "stdout",
  );
  if (result.kind !== "exited") return result;
  if (result.code === 2) return { kind: "configuration" };
  if (result.code === 0 || result.code === 1)
    return diagnostics(result.output, filename, mode, text);
  return { kind: "failed" };
}
