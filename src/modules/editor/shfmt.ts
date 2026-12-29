import { randomUUID } from "node:crypto";
import { rm } from "node:fs/promises";
import { resolve } from "node:path";
import type { Store } from "../../store.ts";
import { checked, sameVersion } from "../git/files.ts";
import { withWorktreeLock } from "../git/serialize.ts";
import { assertOwner } from "../git/worktrees.ts";
import { LINT_INPUT_MAX_BYTES, runLintProcess } from "./lintProcess.ts";
import {
  findShfmt,
  ShfmtConfigLimit,
  shfmtConfigs,
  snapshotShfmtConfigs,
} from "./shfmtTarget.ts";

type ShfmtFailure = {
  kind:
    | "busy"
    | "changed"
    | "unavailable"
    | "configuration"
    | "metadataLimit"
    | "lineEndings"
    | "inputLimit"
    | "outputLimit"
    | "timeout"
    | "failed"
    | "cancelled"
    | "unsupportedVersion"
    | "syntax";
};
type ShfmtResult =
  | ShfmtFailure
  | { kind: "ignored" }
  | { kind: "formatted"; text: string };
type CheckedFile = Awaited<ReturnType<typeof checked>>;
type Executable = NonNullable<Awaited<ReturnType<typeof findShfmt>>>;
type Configs = Awaited<ReturnType<typeof shfmtConfigs>>;
type ShfmtConfirmation = {
  token: string;
  cwd: string;
  entry: string;
  configPaths: string[];
  inputLimitBytes: number;
};
type Approval = {
  token: string;
  path: string;
  cwd: string;
  file: CheckedFile;
  tool: Executable;
  configs: Configs;
};
type Running = {
  token: string;
  id: string;
  controller: AbortController;
  result: Promise<ShfmtResult>;
};

type ConfigSnapshot = Awaited<ReturnType<typeof snapshotShfmtConfigs>>;
const processEnvironment = { LC_ALL: "C.UTF-8" };

async function format(
  executable: string,
  snapshot: ConfigSnapshot,
  source: string,
  signal: AbortSignal,
  recheckBeforeFormat: () => Promise<boolean>,
): Promise<ShfmtResult> {
  const version = await runLintProcess(
    executable,
    ["--version"],
    snapshot.worktreeCopy,
    processEnvironment,
    "",
    signal,
    "stdout",
  );
  if (version.kind !== "exited") return version;
  if (version.code !== 0) return { kind: "failed" };
  const release = /^v?3\.(\d+)\.(\d+)$/u.exec(
    version.output.toString("utf8").trim(),
  );
  if (
    !release ||
    Number(release[1]) < 14 ||
    (Number(release[1]) === 14 && Number(release[2]) < 1)
  )
    return { kind: "unsupportedVersion" };
  if (!(await recheckBeforeFormat()))
    return { kind: signal.aborted ? "cancelled" : "changed" };
  const bom = source.startsWith("\uFEFF") ? "\uFEFF" : "";
  const crlf = source.includes("\r\n");
  const result = await runLintProcess(
    executable,
    ["--apply-ignore", "--filename", snapshot.filename, "-"],
    snapshot.worktreeCopy,
    processEnvironment,
    source.slice(bom.length).replaceAll("\r\n", "\n"),
    signal,
    "stdout",
  );
  if (result.kind !== "exited") return result;
  if (result.code === 1) return { kind: "syntax" };
  if (result.code !== 0) return { kind: "failed" };
  if (result.output.length === 0) return { kind: "ignored" };
  try {
    const text = new TextDecoder("utf-8", {
      fatal: true,
      ignoreBOM: true,
    }).decode(result.output);
    if (text.includes("\0") || text.includes("\r") || text.startsWith("\uFEFF"))
      return { kind: "failed" };
    return {
      kind: "formatted",
      text: bom + (crlf ? text.replaceAll("\n", "\r\n") : text),
    };
  } catch {
    return { kind: "failed" };
  }
}

export class ShfmtFormats {
  private readonly approvals = new Map<string, Approval>();
  private readonly running = new Map<string, Running>();
  private readonly preparing = new Map<string, symbol>();
  private closing = false;
  private readonly store: Store;
  private readonly hasOtherRun: (id: string) => boolean;

  constructor(store: Store, hasOtherRun: (id: string) => boolean) {
    this.store = store;
    this.hasOtherRun = hasOtherRun;
  }

  busy(id: string) {
    return this.running.has(resolve(this.store.get(id).cwd));
  }

  private async current(id: string, approval: Approval, signal: AbortSignal) {
    signal.throwIfAborted();
    const session = this.store.get(id);
    const { cwd, path, tool, file, configs } = approval;
    if (session.archived || resolve(session.cwd) !== cwd) return false;
    await assertOwner(cwd, session.repo, id.slice(0, 8), "session", signal);
    const currentFile = await checked(cwd, path);
    const currentTool = await findShfmt(cwd, session.repo);
    const currentConfigs = await shfmtConfigs(cwd, path);
    signal.throwIfAborted();
    return (
      sameVersion(currentFile.stat, file.stat) &&
      currentTool?.executable === tool.executable &&
      currentTool.identity === tool.identity &&
      currentConfigs.length === configs.length &&
      currentConfigs.every((config, index) => {
        const expected = configs[index];
        return (
          expected?.file === config.file &&
          sameVersion(config.stat, expected.stat)
        );
      })
    );
  }

  readonly api = {
    prepareShfmt: async (
      id: string,
      path: string,
    ): Promise<ShfmtConfirmation | ShfmtFailure> => {
      const session = this.store.get(id);
      const cwd = resolve(session.cwd);
      if (this.closing || session.archived) return { kind: "changed" };
      if (this.hasOtherRun(id) || this.running.has(cwd))
        return { kind: "busy" };
      this.approvals.delete(id);
      const request = Symbol();
      this.preparing.set(id, request);
      return withWorktreeLock(
        cwd,
        async (): Promise<ShfmtConfirmation | ShfmtFailure> => {
          if (this.preparing.get(id) !== request) return { kind: "changed" };
          let file: CheckedFile;
          try {
            await assertOwner(cwd, session.repo, id.slice(0, 8));
            file = await checked(cwd, path);
          } catch {
            return { kind: "changed" };
          }
          const tool = await findShfmt(cwd, session.repo).catch(
            () => undefined,
          );
          if (!tool) return { kind: "unavailable" };
          let configs: Configs;
          try {
            configs = await shfmtConfigs(cwd, path);
          } catch (error) {
            return {
              kind:
                error instanceof ShfmtConfigLimit
                  ? "metadataLimit"
                  : "configuration",
            };
          }
          if (this.preparing.get(id) !== request || this.store.get(id).archived)
            return { kind: "changed" };
          if (this.hasOtherRun(id) || this.running.has(cwd))
            return { kind: "busy" };
          const token = randomUUID();
          this.approvals.set(id, { token, cwd, path, file, tool, configs });
          return {
            token,
            cwd,
            entry: tool.executable,
            configPaths: configs.map(({ file }) => file),
            inputLimitBytes: LINT_INPUT_MAX_BYTES,
          };
        },
      ).finally(() => {
        if (this.preparing.get(id) === request) this.preparing.delete(id);
      });
    },
    runShfmt: (
      id: string,
      path: string,
      token: string,
      source: string,
    ): Promise<ShfmtResult> => {
      const approval = this.approvals.get(id);
      if (this.closing || approval?.token !== token || approval.path !== path)
        return Promise.resolve({ kind: "changed" });
      this.approvals.delete(id);
      const { cwd, tool, configs } = approval;
      if (this.hasOtherRun(id) || this.running.has(cwd))
        return Promise.resolve({ kind: "busy" });
      if (Buffer.byteLength(source, "utf8") > LINT_INPUT_MAX_BYTES)
        return Promise.resolve({ kind: "inputLimit" });
      if (source.includes("\0")) return Promise.resolve({ kind: "syntax" });
      if (source.includes("\r") && /\r(?!\n)|(?<!\r)\n/u.test(source))
        return Promise.resolve({ kind: "lineEndings" });
      const controller = new AbortController();
      const { signal } = controller;
      let snapshot: ConfigSnapshot | undefined;
      const recheck = () =>
        withWorktreeLock(cwd, () => this.current(id, approval, signal)).catch(
          () => false,
        );
      const result = withWorktreeLock(
        cwd,
        async (): Promise<ShfmtFailure | { pending: Promise<ShfmtResult> }> => {
          try {
            signal.throwIfAborted();
            snapshot = await snapshotShfmtConfigs(cwd, path, configs);
            if (!(await this.current(id, approval, signal)))
              return { kind: "changed" };
            if (this.hasOtherRun(id)) return { kind: "busy" };
            return {
              pending: format(
                tool.executable,
                snapshot,
                source,
                signal,
                recheck,
              ),
            };
          } catch {
            return { kind: signal.aborted ? "cancelled" : "changed" };
          }
        },
      )
        .then(async (started): Promise<ShfmtResult> => {
          if (!("pending" in started)) return started;
          const formatted = await started.pending;
          if (signal.aborted) return { kind: "cancelled" };
          if (formatted.kind !== "formatted" && formatted.kind !== "ignored")
            return formatted;
          return (await recheck())
            ? formatted
            : { kind: signal.aborted ? "cancelled" : "changed" };
        })
        .finally(async () => {
          try {
            if (snapshot)
              await rm(snapshot.root, { force: true, recursive: true });
          } finally {
            this.running.delete(cwd);
          }
        });
      this.running.set(cwd, { token, id, controller, result });
      return result;
    },
    cancelShfmt: (id: string, token: string) => {
      if (this.approvals.get(id)?.token === token) this.approvals.delete(id);
      const running = this.running.get(resolve(this.store.get(id).cwd));
      if (running?.id === id && running.token === token)
        running.controller.abort();
    },
  };

  forgetApproval(id: string) {
    this.preparing.delete(id);
    this.approvals.delete(id);
  }

  cancelAll() {
    this.preparing.clear();
    this.approvals.clear();
    for (const { controller } of this.running.values()) controller.abort();
  }

  async shutdown() {
    this.closing = true;
    this.cancelAll();
    await Promise.allSettled(
      [...this.running.values()].map(({ result }) => result),
    );
  }
}
