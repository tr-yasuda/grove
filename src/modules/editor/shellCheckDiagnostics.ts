import { z } from "zod";
import { LINT_ISSUE_LIMIT, LINT_MESSAGE_LIMIT } from "./lintProcess.ts";

const SHELL_SELECTION_DIAGNOSTIC_CODES = new Set([1008, 1071, 2148]);
const position = z.int().positive();
const report = z.object({
  comments: z.array(
    z.object({
      file: z.literal("-"),
      line: position,
      column: position,
      endLine: position,
      endColumn: position,
      level: z.enum(["error", "warning", "info", "style"]),
      code: position,
      message: z.string().min(1),
    }),
  ),
});

type ShellCheckComment = z.infer<typeof report>["comments"][number];
export type ShellDiagnostic = Omit<ShellCheckComment, "file">;

function editorColumn(line: string, column: number, hiddenBom: boolean) {
  let offset = 0;
  let remaining = column - 1;
  for (const character of line) {
    if (remaining === 0) break;
    offset += character.length;
    remaining--;
  }
  if (remaining !== 0) return undefined;
  // ShellCheck can include the CR in a range on a CRLF line. Monaco ends the line before the CR.
  const displayLength = line.length - Number(line.endsWith("\r"));
  return Math.max(1, Math.min(offset, displayLength) + 1 - Number(hiddenBom));
}

export function decodeShellCheckOutput(
  output: Buffer,
  text: string,
  hasIssues: boolean,
) {
  let decoded: unknown;
  try {
    decoded = JSON.parse(output.toString("utf8"));
  } catch {
    return undefined;
  }
  const parsed = report.safeParse(decoded);
  if (!parsed.success || parsed.data.comments.length > 0 !== hasIssues)
    return undefined;
  const lines = text.split("\n");
  const commandStartIndex = lines.findIndex(
    (line) => !/^\s*(?:#|$)/u.test(line),
  );
  // An invalid shell directive affects dialect selection only before the first command.
  const shellUnknown = parsed.data.comments.some(
    ({ code, line }) =>
      SHELL_SELECTION_DIAGNOSTIC_CODES.has(code) ||
      (code === 1103 &&
        (commandStartIndex === -1 || line <= commandStartIndex)),
  );
  const comments = shellUnknown
    ? parsed.data.comments.filter(
        ({ code }) =>
          SHELL_SELECTION_DIAGNOSTIC_CODES.has(code) ||
          code === 1103 ||
          code === 1082,
      )
    : parsed.data.comments;

  // json1 counts tabs as one character and uses code points. Monaco uses UTF-16 and hides the BOM.
  const hasBom = text.startsWith("\uFEFF");
  const diagnostics: ShellDiagnostic[] = [];
  for (const comment of comments.slice(0, LINT_ISSUE_LIMIT)) {
    const start = lines[comment.line - 1];
    const end = lines[comment.endLine - 1];
    if (start === undefined || end === undefined) return undefined;
    const column = editorColumn(
      start,
      comment.column,
      hasBom && comment.line === 1,
    );
    const endColumn = editorColumn(
      end,
      comment.endColumn,
      hasBom && comment.endLine === 1,
    );
    if (
      column === undefined ||
      endColumn === undefined ||
      comment.line > comment.endLine ||
      (comment.line === comment.endLine && comment.column > comment.endColumn)
    )
      return undefined;
    diagnostics.push({
      line: comment.line,
      column,
      endLine: comment.endLine,
      endColumn,
      level: comment.level,
      code: comment.code,
      message: comment.message.slice(0, LINT_MESSAGE_LIMIT),
    });
  }
  return { diagnostics, total: comments.length };
}
