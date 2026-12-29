import { mkdtempSync, writeFileSync } from "node:fs";
import { rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import { worktreeEnvironment } from "../../platform/worktreeEnvironment.ts";
import type { JshintConfiguration, UnsupportedJshintOption } from "./jshint.ts";
import {
  LINT_ISSUE_LIMIT,
  LINT_MESSAGE_LIMIT,
  runLintProcess,
  type LintDiagnostics,
  type LintFailure,
} from "./lintProcess.ts";

export type JshintResult =
  | LintFailure
  | { kind: "ignored" }
  | { kind: "unsupportedConfiguration"; option: UnsupportedJshintOption }
  | ({ kind: "checked" } & LintDiagnostics);

const reportSchema = z.object({
  files: z.array(z.string()),
  issues: z.array(
    z.object({
      file: z.string(),
      code: z.string().regex(/^[EWI]\d{3}$/),
      reason: z.string(),
      line: z.int().nonnegative().optional(),
      character: z.int().nonnegative().optional(),
      scope: z.string(),
    }),
  ),
});

function ignorePatterns(
  ignore: JshintConfiguration["ignore"],
  scratch: string,
) {
  if (!ignore) return "";
  const directory = dirname(ignore.file);
  // The CLI resolves ignore patterns from its ignore file, which is a private copy.
  return ignore.text
    .split("\n")
    .filter((line) => line.trim())
    .map((line) =>
      line.startsWith("!")
        ? "!" + resolve(directory, line.slice(1).trim())
        : relative(scratch, join(directory, line.trim())),
    )
    .join("\n");
}

function readDiagnostics(
  output: Buffer,
  exitCode: number | null,
  filename: string,
  text: string,
  hasIgnoreFile: boolean,
): JshintResult {
  if (exitCode !== 0 && exitCode !== 2) return { kind: "failed" };
  let value: unknown;
  try {
    value = JSON.parse(
      new TextDecoder("utf-8", { fatal: true }).decode(output),
    );
  } catch {
    return { kind: "invalidOutput" };
  }
  const report = reportSchema.safeParse(value);
  if (!report.success) return { kind: "invalidOutput" };
  const { files, issues } = report.data;
  if ((exitCode === 0) !== (issues.length === 0))
    return { kind: "invalidOutput" };
  if (files.length === 0 && issues.length === 0 && hasIgnoreFile)
    return { kind: "ignored" };
  if (
    files.length !== 1 ||
    files[0] !== filename ||
    issues.some((issue) => issue.file !== filename)
  )
    return { kind: "invalidOutput" };
  if (
    issues.some(
      ({ line, code }) => line === 0 && (code === "E001" || code === "E059"),
    )
  )
    return { kind: "configuration" };
  const lines = text.replace(/^\uFEFF/, "").split(/\r\n|[\r\n]/);
  return {
    kind: "checked",
    total: issues.length,
    issues: issues
      .slice(0, LINT_ISSUE_LIMIT)
      .map(({ code, reason, line, character, scope }) => {
        const source = line && scope === "(main)" ? lines[line - 1] : undefined;
        // JSHint reports columns after expanding tabs using its indent option.
        const column =
          source !== undefined &&
          !source.includes("\t") &&
          character &&
          character <= source.length + 1
            ? character
            : undefined;
        return {
          ruleId: code,
          message: reason.slice(0, LINT_MESSAGE_LIMIT),
          severity: code.startsWith("E") ? 2 : 1,
          line: source === undefined ? undefined : line,
          column,
        };
      }),
  };
}

export async function runJshintProcess(
  config: JshintConfiguration,
  executable: string,
  filename: string,
  text: string,
  signal: AbortSignal,
): Promise<JshintResult> {
  if ("error" in config.options) {
    const option = config.options.error;
    return option === "invalid"
      ? { kind: "configuration" }
      : { kind: "unsupportedConfiguration", option };
  }
  const reporter = fileURLToPath(
    new URL(
      import.meta.url.endsWith(".ts")
        ? "./jshintReporter.cts"
        : "./jshintReporter.cjs",
      import.meta.url,
    ),
  );
  const { directory } = config;
  // JSHint matches overrides against this argument, so project-relative patterns need a relative filename.
  const relativeFile = relative(directory, filename);
  const cliFilename = relativeFile.startsWith("-")
    ? `.${sep}${relativeFile}`
    : relativeFile;
  const scratch = mkdtempSync(join(tmpdir(), "grove-jshint-"));
  try {
    const configFile = join(scratch, "config.json");
    const ignoreFile = join(scratch, "ignore");
    writeFileSync(configFile, config.options.json);
    writeFileSync(ignoreFile, ignorePatterns(config.ignore, scratch));
    const result = await runLintProcess(
      executable,
      [
        "--config",
        configFile,
        "--exclude-path",
        relative(directory, ignoreFile),
        "--filename",
        cliFilename,
        "--reporter",
        reporter,
        "-",
      ],
      directory,
      worktreeEnvironment(directory),
      text,
      signal,
      "stdout",
    );
    if (result.kind !== "exited") return result;
    return readDiagnostics(
      result.output,
      result.code,
      cliFilename,
      text,
      Boolean(config.ignore),
    );
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
}
