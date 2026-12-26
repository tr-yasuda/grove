import { randomUUID } from "node:crypto";
import { resolve } from "node:path";
import { rm } from "node:fs/promises";
import type { Store } from "../../store.ts";
import { checked, sameVersion } from "../git/files.ts";
import { withWorktreeLock } from "../git/serialize.ts";
import { assertOwner } from "../git/worktrees.ts";
import {
  PRETTIER_INPUT_MAX_BYTES,
  runPrettierProcess,
  type PrettierFailure,
  type PrettierResult,
} from "./prettierProcess.ts";
import {
  installedPrettier,
  prettierConfiguration,
  PrettierMetadataLimit,
  UnsupportedPrettierVersion,
  snapshotPrettierEditorConfigs,
} from "./prettierTarget.ts";

type PreparedTarget = {
  file: Awaited<ReturnType<typeof checked>>;
  prettier: ReturnType<typeof installedPrettier>;
  configuration: ReturnType<typeof prettierConfiguration>;
};
type Approval = {
  token: string;
  path: string;
  cwd: string;
  target: PreparedTarget;
};
type RunningFormat = {
  id: string;
  token: string;
  controller: AbortController;
  completion: Promise<PrettierResult>;
};
type PrettierConfirmation = {
  token: string;
  cwd: string;
  entry: string;
  version: string;
  configPaths: string[];
  inputLimitBytes: number;
};

function endOfLine(text: string) {
  const first = /\r\n|[\r\n]/.exec(text)?.[0];
  if (
    first === "\r" ||
    (first === "\r\n" ? /\r(?!\n)|(?<!\r)\n/ : /\r/).test(text)
  )
    return;
  return first === "\r\n" ? "crlf" : "lf";
}

export class PrettierFormats {
  private readonly approvals = new Map<string, Approval>();
  private readonly running = new Map<string, RunningFormat>();
  private readonly store: Store;
  private readonly hasOtherRun: (id: string) => boolean;
  private generation = 0;
  private closing = false;

  constructor(store: Store, hasOtherRun: (id: string) => boolean) {
    this.store = store;
    this.hasOtherRun = hasOtherRun;
  }

  busy(id: string) {
    return this.running.has(resolve(this.store.get(id).cwd));
  }

  private async currentTarget(
    id: string,
    approval: Approval,
    signal: AbortSignal,
  ) {
    signal.throwIfAborted();
    const session = this.store.get(id);
    if (session.archived || resolve(session.cwd) !== approval.cwd) return false;
    const { cwd, path, target } = approval;
    await assertOwner(cwd, session.repo, undefined, undefined, signal);
    const file = await checked(cwd, path);
    signal.throwIfAborted();
    const prettier = installedPrettier(cwd);
    const configuration = prettierConfiguration(cwd, file.file);
    return (
      sameVersion(file.stat, target.file.stat) &&
      prettier.entry === target.prettier.entry &&
      prettier.identity === target.prettier.identity &&
      configuration.identity === target.configuration.identity
    );
  }

  readonly api = {
    preparePrettier: async (
      id: string,
      path: string,
    ): Promise<PrettierConfirmation | PrettierFailure> => {
      const session = this.store.get(id);
      const cwd = resolve(session.cwd);
      if (this.closing || session.archived) return { kind: "changed" };
      if (this.hasOtherRun(id) || this.running.has(cwd))
        return { kind: "busy" };
      this.approvals.delete(id);
      const generation = this.generation;
      return withWorktreeLock(cwd, async () => {
        let file: PreparedTarget["file"];
        try {
          await assertOwner(cwd, session.repo);
          file = await checked(cwd, path);
        } catch {
          return { kind: "changed" };
        }
        let prettier: PreparedTarget["prettier"];
        try {
          prettier = installedPrettier(cwd);
        } catch (error) {
          if (error instanceof PrettierMetadataLimit)
            return { kind: "metadataLimit" };
          if (error instanceof UnsupportedPrettierVersion)
            return { kind: "unsupportedVersion" };
          return { kind: "unavailable" };
        }
        let configuration: PreparedTarget["configuration"];
        try {
          configuration = prettierConfiguration(cwd, file.file);
        } catch (error) {
          return {
            kind:
              error instanceof PrettierMetadataLimit
                ? "metadataLimit"
                : "configuration",
          };
        }
        if (generation !== this.generation || this.store.get(id).archived)
          return { kind: "changed" };
        if (this.hasOtherRun(id) || this.running.has(cwd))
          return { kind: "busy" };
        const token = randomUUID();
        this.approvals.set(id, {
          token,
          path,
          cwd,
          target: { file, prettier, configuration },
        });
        return {
          token,
          cwd,
          entry: prettier.entry,
          version: prettier.version,
          configPaths: configuration.configPaths,
          inputLimitBytes: PRETTIER_INPUT_MAX_BYTES,
        };
      });
    },
    runPrettier: (
      id: string,
      path: string,
      token: string,
      source: string,
    ): Promise<PrettierResult> => {
      const approval = this.approvals.get(id);
      if (this.closing || approval?.token !== token || approval.path !== path)
        return Promise.resolve({ kind: "changed" });
      this.approvals.delete(id);
      const { cwd, target } = approval;
      if (this.hasOtherRun(id) || this.running.has(cwd))
        return Promise.resolve({ kind: "busy" });
      if (Buffer.byteLength(source, "utf8") > PRETTIER_INPUT_MAX_BYTES)
        return Promise.resolve({ kind: "inputLimit" });
      const endings = endOfLine(source);
      if (!endings) return Promise.resolve({ kind: "lineEndings" });
      const controller = new AbortController();
      const { signal } = controller;
      let editorConfigs: Awaited<
        ReturnType<typeof snapshotPrettierEditorConfigs>
      >;
      const completion = withWorktreeLock(
        cwd,
        async (): Promise<
          PrettierFailure | { process: Promise<PrettierResult> }
        > => {
          try {
            signal.throwIfAborted();
            editorConfigs = await snapshotPrettierEditorConfigs(
              cwd,
              path,
              target.configuration.editorConfigPaths,
            );
            if (!(await this.currentTarget(id, approval, signal)))
              return { kind: "changed" };
            if (this.hasOtherRun(id)) return { kind: "busy" };
            return {
              process: runPrettierProcess(
                cwd,
                {
                  entry: target.prettier.entry,
                  version: target.prettier.version,
                  filename: target.file.file,
                  configPaths: target.configuration.configPaths,
                  ignorePaths: target.configuration.ignorePaths,
                  editorConfig: editorConfigs,
                  source,
                  endOfLine: endings,
                },
                signal,
              ),
            };
          } catch {
            return { kind: signal.aborted ? "cancelled" : "changed" };
          }
        },
      )
        .then(async (started): Promise<PrettierResult> => {
          if (!("process" in started)) return started;
          const result = await started.process;
          if (signal.aborted) return { kind: "cancelled" };
          if (result.kind !== "formatted" && result.kind !== "ignored")
            return result;
          if (await this.currentTarget(id, approval, signal).catch(() => false))
            return result;
          return { kind: signal.aborted ? "cancelled" : "changed" };
        })
        .finally(async () => {
          try {
            if (editorConfigs)
              await rm(editorConfigs.root, { force: true, recursive: true });
          } finally {
            this.running.delete(cwd);
          }
        });
      this.running.set(cwd, { id, token, controller, completion });
      return completion;
    },
    cancelPrettier: (id: string, token: string) => {
      if (this.approvals.get(id)?.token === token) this.approvals.delete(id);
      const running = this.running.get(resolve(this.store.get(id).cwd));
      if (running?.id === id && running.token === token)
        running.controller.abort();
    },
  };

  cancelAll() {
    this.generation++;
    this.approvals.clear();
    for (const { controller } of this.running.values()) controller.abort();
  }

  async shutdown() {
    this.closing = true;
    this.cancelAll();
    await Promise.allSettled(
      [...this.running.values()].map(({ completion }) => completion),
    );
  }
}
