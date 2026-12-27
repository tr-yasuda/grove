import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import { worktreeEnvironment } from "../../platform/worktreeEnvironment.ts";
import type { LintConfiguration } from "./lintChecks.ts";
import {
  LINT_ISSUE_LIMIT,
  LINT_MESSAGE_LIMIT,
  runLintProcess,
  type LintDiagnostics,
  type LintFailure,
  type LintIssue,
} from "./lintProcess.ts";

export type StylelintResult =
  | LintFailure
  | { kind: "ignored" }
  | { kind: "autofixed" }
  | ({ kind: "checked" } & LintDiagnostics);

const positionedMessage = z.object({
  text: z.string(),
  line: z.int().positive().optional(),
  column: z.int().positive().optional(),
});
const warningSchema = positionedMessage.extend({
  rule: z.string(),
  severity: z.enum(["warning", "error"]),
});
const reportSchema = z.tuple([
  z.object({
    source: z.string(),
    warnings: z.custom<unknown[]>(Array.isArray),
    ignored: z.boolean().optional(),
    autofixed: z.boolean().optional(),
    parseErrors: z.custom<unknown[]>(Array.isArray).default([]),
    invalidOptionWarnings: z.custom<unknown[]>(Array.isArray).optional(),
  }),
]);

const nodeWarning = /^\(node:\d+\) (?:\[[\w:.-]+\] )?[a-z]*Warning:/iu;

function readReport(output: Buffer): unknown {
  const text = new TextDecoder("utf-8", { fatal: true }).decode(output);
  try {
    return JSON.parse(text);
  } catch (error) {
    // Node can write a module warning immediately before or after the JSON formatter.
    const match = /^[ \t]*(\[[^\r\n]*\])(?=[ \t]*(?:\(node:\d+\)|$))/mu.exec(
      text,
    );
    if (!match) throw error;
    const before = text.slice(0, match.index).trim();
    const after = text.slice(match.index + match[0].length).trim();
    if (
      (before && !nodeWarning.test(before)) ||
      (after && !nodeWarning.test(after))
    )
      throw error;
    return JSON.parse(match[1]);
  }
}

export function stylelintDiagnostics(
  output: Buffer,
  filename: string,
): StylelintResult {
  let value: unknown;
  try {
    value = readReport(output);
  } catch {
    return { kind: "invalidOutput" };
  }
  if (Array.isArray(value) && value.length === 0) return { kind: "ignored" };
  const report = reportSchema.safeParse(value);
  if (!report.success || report.data[0].source !== filename)
    return { kind: "invalidOutput" };
  const { warnings, ignored, invalidOptionWarnings, parseErrors, autofixed } =
    report.data[0];
  if (autofixed) return { kind: "autofixed" };
  if (invalidOptionWarnings?.length) return { kind: "configuration" };
  if (ignored) return { kind: "ignored" };
  const issues: LintIssue[] = [];
  for (const error of parseErrors.slice(0, LINT_ISSUE_LIMIT)) {
    const parsed = positionedMessage.safeParse(error);
    if (!parsed.success) return { kind: "invalidOutput" };
    const { line, column, text } = parsed.data;
    issues.push({
      severity: 2,
      ruleId: null,
      line,
      column,
      message: text.slice(0, LINT_MESSAGE_LIMIT),
    });
  }
  for (const warning of warnings.slice(0, LINT_ISSUE_LIMIT - issues.length)) {
    const parsed = warningSchema.safeParse(warning);
    if (!parsed.success) return { kind: "invalidOutput" };
    const { severity, rule, line, column, text } = parsed.data;
    const ruleSuffix = ` (${rule})`;
    const message = text.endsWith(ruleSuffix)
      ? text.slice(0, -ruleSuffix.length)
      : text;
    issues.push({
      severity: severity === "error" ? 2 : 1,
      ruleId: rule.slice(0, LINT_MESSAGE_LIMIT),
      message: message.slice(0, LINT_MESSAGE_LIMIT),
      line,
      column,
    });
  }
  return {
    kind: "checked",
    total: warnings.length + parseErrors.length,
    issues,
  };
}

export async function runStylelintProcess(
  config: LintConfiguration,
  executable: string,
  filename: string,
  text: string,
  signal: AbortSignal,
): Promise<StylelintResult> {
  const codeConfig = /\.[cm]?[jt]s$/u.test(config.file);
  const guard = fileURLToPath(
    new URL(
      import.meta.url.endsWith(".ts")
        ? "./stylelintConfigGuard.mts"
        : "./stylelintConfigGuard.mjs",
      import.meta.url,
    ),
  );
  const result = await runLintProcess(
    executable,
    [
      "--stdin",
      "--stdin-filename",
      filename,
      "--formatter",
      "json",
      "--config",
      codeConfig ? guard : config.file,
      ...(codeConfig ? ["--config-basedir", dirname(config.file)] : []),
      ...(config.ignore ? ["--ignore-path", config.ignore.file] : []),
    ],
    config.directory,
    {
      ...worktreeEnvironment(config.directory),
      NO_COLOR: "1",
      ...(codeConfig && { GROVE_STYLELINT_CONFIG_FILE: config.file }),
    },
    text,
    signal,
    "stderr",
  );
  if (result.kind !== "exited") return result;
  if (result.code === 78) return { kind: "configuration" };
  if (result.code !== 0 && result.code !== 2) return { kind: "failed" };
  const report = stylelintDiagnostics(result.output, filename);
  if (
    result.code === 2 &&
    (report.kind === "ignored" ||
      (report.kind === "checked" && report.total === 0))
  )
    return { kind: "invalidOutput" };
  return report;
}
