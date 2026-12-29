import { constants } from "node:fs";
import { access, realpath, stat } from "node:fs/promises";
import {
  delimiter,
  dirname,
  extname,
  isAbsolute,
  join,
  relative,
  sep,
} from "node:path";
import type { Store } from "../../store.ts";
import { checked } from "../git/files.ts";
import { withWorktreeLock } from "../git/serialize.ts";
import { assertOwner } from "../git/worktrees.ts";
import { LINT_INPUT_MAX_BYTES, runLintProcess } from "./lintProcess.ts";
import {
  decodeShellCheckOutput,
  type ShellDiagnostic,
} from "./shellCheckDiagnostics.ts";

type CheckFailure =
  | "changed"
  | "unavailable"
  | "failed"
  | "timeout"
  | "outputLimit"
  | "cancelled"
  | "inputLimit"
  | "invalidOutput";
export type ShellCheckResult =
  | { kind: "checked"; diagnostics: ShellDiagnostic[]; total: number }
  | { kind: CheckFailure };

function inside(directory: string, path: string) {
  const child = relative(directory, path);
  return !isAbsolute(child) && child !== ".." && !child.startsWith(`..${sep}`);
}

async function findShellCheck(worktree: string, repository: string) {
  const excluded = [worktree, repository];
  for (const directory of process.env.PATH?.split(delimiter) ?? []) {
    if (!isAbsolute(directory)) continue;
    const candidate = join(directory, "shellcheck");
    if (excluded.some((checkout) => inside(checkout, candidate))) continue;
    try {
      const resolvedDirectory = await realpath(directory);
      if (excluded.some((checkout) => inside(checkout, resolvedDirectory)))
        continue;
      const executable = await realpath(join(resolvedDirectory, "shellcheck"));
      if (excluded.some((checkout) => inside(checkout, executable))) continue;
      if (!(await stat(executable)).isFile()) continue;
      await access(executable, constants.X_OK);
      return executable;
    } catch {
      continue;
    }
  }
  return undefined;
}

const extensionDialects = new Map([
  [".bash", "bash"],
  [".bats", "bats"],
  [".dash", "dash"],
  [".ksh", "ksh"],
]);

// An explicit --shell overrides the shebang and file-wide shell directives.
function filenameDialect(path: string, text: string) {
  const dialect = extensionDialects.get(extname(path).toLowerCase());
  if (!dialect) return undefined;
  for (const line of text.split(/\r?\n/u)) {
    const header = line.trimStart();
    if (!header) continue;
    if (/^(?:#\s*!|!#|!\/|#\/)/u.test(header)) return undefined;
    if (!header.startsWith("#")) break;
    const annotation = /^#[ \t]*shellcheck[ \t]+(.+)/u.exec(header)?.[1];
    if (annotation) {
      const directives = annotation
        .replace(/"[^"]*"|'[^']*'/gu, '""')
        .split(/(?:^|[ \t])#/u, 1)[0];
      if (directives && /(?:^|[ \t])shell=/u.test(directives)) return undefined;
    }
  }
  return dialect;
}

type Check = {
  requestId: string;
  controller: AbortController;
  result: Promise<ShellCheckResult>;
};

export class ShellChecks {
  private readonly running = new Map<string, Check>();
  private closing = false;

  private readonly store: Store;

  constructor(store: Store) {
    this.store = store;
  }

  readonly api = {
    checkShell: (
      id: string,
      path: string,
      requestId: string,
      text: string,
    ): Promise<ShellCheckResult> => {
      if (this.closing) return Promise.resolve({ kind: "changed" });
      if (Buffer.byteLength(text, "utf8") > LINT_INPUT_MAX_BYTES)
        return Promise.resolve({ kind: "inputLimit" });
      const { cwd, repo, archived } = this.store.get(id);
      if (archived) return Promise.resolve({ kind: "changed" });
      const previous = this.running.get(id);
      previous?.controller.abort();
      const controller = new AbortController();
      const { signal } = controller;
      const result = (async (): Promise<ShellCheckResult> => {
        await previous?.result;
        try {
          const allowed = await withWorktreeLock(cwd, async () => {
            signal.throwIfAborted();
            await assertOwner(cwd, repo, id.slice(0, 8), "session", signal);
            await checked(cwd, path);
            return !this.store.get(id).archived;
          });
          if (!allowed) return { kind: "changed" };
        } catch {
          return { kind: signal.aborted ? "cancelled" : "changed" };
        }
        try {
          const executable = await findShellCheck(cwd, await realpath(repo));
          if (signal.aborted) return { kind: "cancelled" };
          if (!executable) return { kind: "unavailable" };
          const dialect = filenameDialect(path, text);
          const execution = await runLintProcess(
            executable,
            [
              "--norc",
              "--format=json1",
              ...(dialect ? [`--shell=${dialect}`] : []),
              "--",
              "-",
            ],
            dirname(executable),
            { LC_ALL: "C.UTF-8" },
            text,
            signal,
            "stdout",
          );
          if (execution.kind !== "exited") return execution;
          if (execution.code !== 0 && execution.code !== 1)
            return { kind: "failed" };
          const report = decodeShellCheckOutput(
            execution.output,
            text,
            execution.code === 1,
          );
          return report
            ? { kind: "checked", ...report }
            : { kind: "invalidOutput" };
        } catch {
          return { kind: signal.aborted ? "cancelled" : "failed" };
        }
      })().finally(() => {
        if (this.running.get(id)?.controller === controller)
          this.running.delete(id);
      });
      this.running.set(id, { requestId, controller, result });
      return result;
    },
    cancelShellCheck: (id: string, requestId: string) => {
      const check = this.running.get(id);
      if (check?.requestId === requestId) check.controller.abort();
    },
  };

  cancelAll() {
    for (const check of this.running.values()) check.controller.abort();
  }

  async shutdown() {
    this.closing = true;
    this.cancelAll();
    await Promise.allSettled(
      [...this.running.values()].map(({ result }) => result),
    );
  }
}
