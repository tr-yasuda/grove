import { randomUUID } from "node:crypto";
import {
  accessSync,
  constants,
  lstatSync,
  realpathSync,
  statSync,
  type BigIntStats,
} from "node:fs";
import { isAbsolute, relative, resolve, sep } from "node:path";
import type { Store } from "../../store.ts";
import { checked } from "../git/files.ts";
import { withWorktreeLock } from "../git/serialize.ts";
import { assertOwner } from "../git/worktrees.ts";
import { LINT_INPUT_MAX_BYTES, type LintFailure } from "./lintProcess.ts";

type Target = ReturnType<typeof verifiedLintExecutable>;

type VersionedLintFile = { file: string; version: string };

export type LintConfiguration = VersionedLintFile & {
  directory: string;
  ignore?: VersionedLintFile;
};

export class UnsupportedLintVersion extends Error {}

type EditorLinter<Mode, Report, Config extends LintConfiguration> = {
  supported: (path: string) => boolean;
  executable: (cwd: string, filename: string) => Target;
  configuration: (
    cwd: string,
    filename: string,
    signal?: AbortSignal,
  ) => Promise<Config | undefined>;
  run: (
    config: Config,
    executable: string,
    filename: string,
    content: string,
    signal: AbortSignal,
    mode: Mode,
  ) => Promise<Report>;
};

type Approval<Mode> = {
  path: string;
  mode: Mode;
  target: Target;
  config: LintConfiguration;
  token: string;
};

type RunningCheck<Report> = {
  sessionId: string;
  token: string;
  controller: AbortController;
  result: Promise<Report | LintFailure>;
};

export function fileVersion(stats: BigIntStats) {
  return [
    stats.dev,
    stats.ino,
    stats.mode,
    stats.size,
    stats.mtimeNs,
    stats.ctimeNs,
  ].join(":");
}

function matchesConfigFile(
  current?: VersionedLintFile,
  approved?: VersionedLintFile,
) {
  if (!current || !approved) return current === approved;
  return (
    current.file === approved.file &&
    current.version === approved.version &&
    realpathSync(current.file) === current.file &&
    fileVersion(lstatSync(current.file, { bigint: true })) === current.version
  );
}

export function verifiedLintExecutable(
  cwd: string,
  requestedPath: string,
  allowedDirectory: string,
) {
  const directory = lstatSync(cwd, { bigint: true });
  if (!directory.isDirectory() || realpathSync(cwd) !== cwd)
    throw Error("作業ツリーのルートが移動しました。");
  const executable = realpathSync(requestedPath);
  const local = relative(allowedDirectory, executable);
  if (
    !local ||
    local === ".." ||
    local.startsWith(".." + sep) ||
    isAbsolute(local)
  )
    throw Error("作業ツリー内の実行ファイルを指定してください。");
  const stats = statSync(executable, { bigint: true });
  if (!stats.isFile()) throw Error("実行ファイルを確認できません。");
  accessSync(executable, constants.X_OK);
  return {
    cwd,
    executable,
    directoryIdentity: [
      directory.dev,
      directory.ino,
      directory.birthtimeNs,
    ].join(":"),
    executableVersion: fileVersion(stats),
  };
}

export class EditorLintChecks<
  Mode,
  Report,
  Config extends LintConfiguration = LintConfiguration,
> {
  private readonly approvals = new Map<string, Approval<Mode>>();
  private readonly running = new Map<string, RunningCheck<Report>>();
  private closing = false;

  private readonly store: Store;
  private readonly isWorktreeBusy: (id: string) => boolean;
  private rendererGeneration = 0;

  private readonly tool: EditorLinter<Mode, Report, Config>;

  constructor(
    store: Store,
    isWorktreeBusy: (id: string) => boolean,
    tool: EditorLinter<Mode, Report, Config>,
  ) {
    this.store = store;
    this.isWorktreeBusy = isWorktreeBusy;
    this.tool = tool;
  }

  busy(id: string) {
    return this.running.has(resolve(this.store.get(id).cwd));
  }

  prepare = async (
    id: string,
    path: string,
    mode: Mode,
  ): Promise<
    | {
        cwd: string;
        executable: string;
        config: string;
        executionDirectory: string;
        ignore?: string;
        token: string;
        inputLimitBytes: number;
      }
    | LintFailure
  > => {
    const session = this.store.get(id);
    const cwd = resolve(session.cwd);
    if (this.closing || session.archived) return { kind: "changed" };
    if (this.isWorktreeBusy(id) || this.running.has(cwd))
      return { kind: "busy" };
    this.approvals.delete(id);
    const rendererGeneration = this.rendererGeneration;
    return withWorktreeLock(cwd, async () => {
      let filename: string;
      try {
        await assertOwner(cwd, session.repo);
        if (!this.tool.supported(path)) return { kind: "changed" };
        filename = (await checked(cwd, path)).file;
      } catch {
        return { kind: "changed" };
      }
      let target: Target;
      try {
        target = this.tool.executable(cwd, filename);
      } catch (error) {
        return {
          kind:
            error instanceof UnsupportedLintVersion
              ? "unsupportedVersion"
              : "unavailable",
        };
      }
      const config = await this.tool
        .configuration(cwd, filename)
        .catch(() => undefined);
      if (
        this.closing ||
        rendererGeneration !== this.rendererGeneration ||
        this.store.get(id).archived
      )
        return { kind: "changed" };
      if (this.isWorktreeBusy(id) || this.running.has(cwd))
        return { kind: "busy" };
      if (!config) return { kind: "noConfig" };
      const token = randomUUID();
      this.approvals.set(id, { path, mode, target, config, token });
      return {
        cwd,
        executable: target.executable,
        config: config.file,
        ...(config.ignore && { ignore: config.ignore.file }),
        executionDirectory: config.directory,
        token,
        inputLimitBytes: LINT_INPUT_MAX_BYTES,
      };
    });
  };

  run = (
    id: string,
    path: string,
    token: string,
    text: string,
    mode: Mode,
  ): Promise<Report | LintFailure> => {
    const approval = this.approvals.get(id);
    const session = this.store.get(id);
    const cwd = resolve(session.cwd);
    if (
      this.closing ||
      session.archived ||
      approval?.token !== token ||
      approval.path !== path ||
      approval.mode !== mode ||
      approval.target.cwd !== cwd
    )
      return Promise.resolve({ kind: "changed" });
    this.approvals.delete(id);
    if (this.isWorktreeBusy(id) || this.running.has(cwd))
      return Promise.resolve({ kind: "busy" });
    if (Buffer.byteLength(text, "utf8") > LINT_INPUT_MAX_BYTES)
      return Promise.resolve({ kind: "inputLimit" });

    const controller = new AbortController();
    const { signal } = controller;
    const result = withWorktreeLock(
      cwd,
      async (): Promise<
        LintFailure | { completion: Promise<Report | LintFailure> }
      > => {
        try {
          signal.throwIfAborted();
          await assertOwner(cwd, session.repo, undefined, undefined, signal);
          const { file } = await checked(cwd, path);
          const config = await this.tool.configuration(cwd, file, signal);
          signal.throwIfAborted();
          if (
            !config ||
            !matchesConfigFile(config, approval.config) ||
            !matchesConfigFile(config.ignore, approval.config.ignore)
          )
            return { kind: "changed" };
          const target = this.tool.executable(cwd, file);
          const before = approval.target;
          if (
            target.directoryIdentity !== before.directoryIdentity ||
            target.executable !== before.executable ||
            target.executableVersion !== before.executableVersion ||
            this.store.get(id).archived
          )
            return { kind: "changed" };
          if (this.isWorktreeBusy(id)) return { kind: "busy" };
          // Awaiting process exit under this lock would block later editor saves.
          return {
            completion: this.tool.run(
              config,
              target.executable,
              file,
              text,
              signal,
              mode,
            ),
          };
        } catch {
          return { kind: signal.aborted ? "cancelled" : "changed" };
        }
      },
    )
      .then((check) => ("completion" in check ? check.completion : check))
      .finally(() => this.running.delete(cwd));
    this.running.set(cwd, { sessionId: id, token, controller, result });
    return result;
  };

  cancel = (id: string, token: string) => {
    if (this.approvals.get(id)?.token === token) this.approvals.delete(id);
    const check = this.running.get(resolve(this.store.get(id).cwd));
    if (check?.sessionId === id && check.token === token)
      check.controller.abort();
  };

  forgetApproval(id: string) {
    this.approvals.delete(id);
  }

  cancelAll() {
    this.rendererGeneration++;
    this.approvals.clear();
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
