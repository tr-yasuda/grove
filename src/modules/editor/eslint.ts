import { randomUUID } from "node:crypto";
import {
  accessSync,
  constants,
  lstatSync,
  realpathSync,
  statSync,
  type BigIntStats,
} from "node:fs";
import { access, lstat, realpath } from "node:fs/promises";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import type { Store } from "../../store.ts";
import { checked } from "../git/files.ts";
import { withWorktreeLock } from "../git/serialize.ts";
import { assertOwner } from "../git/worktrees.ts";
import {
  ESLINT_INPUT_MAX_BYTES,
  runEslintProcess,
  type EslintFailure,
  type EslintMode,
  type EslintResult,
} from "./eslintProcess.ts";

type Target = ReturnType<typeof findExecutable>;
type Configuration = { file: string; directory: string; version: string };

const FLAT_CONFIG_NAMES = [
  "eslint.config.js",
  "eslint.config.mjs",
  "eslint.config.cjs",
  "eslint.config.ts",
  "eslint.config.mts",
  "eslint.config.cts",
];
type Approval = {
  path: string;
  mode: EslintMode;
  target: Target;
  config: Configuration;
  token: string;
};
type RunningCheck = {
  sessionId: string;
  token: string;
  controller: AbortController;
  result: Promise<EslintResult>;
};

function fileVersion(stats: BigIntStats) {
  return [
    stats.dev,
    stats.ino,
    stats.mode,
    stats.size,
    stats.mtimeNs,
    stats.ctimeNs,
  ].join(":");
}

async function findConfiguration(
  cwd: string,
  filename: string,
  signal?: AbortSignal,
) {
  for (let directory = dirname(filename); ; directory = dirname(directory)) {
    signal?.throwIfAborted();
    for (const name of FLAT_CONFIG_NAMES) {
      const file = join(directory, name);
      const stats = await lstat(file, { bigint: true }).catch(
        (error: NodeJS.ErrnoException) => {
          if (error.code !== "ENOENT") throw error;
        },
      );
      if (stats?.isSymbolicLink()) return;
      if (!stats?.isFile()) continue;
      if ((await realpath(file)) !== file) return;
      await access(file, constants.R_OK);
      return { file, directory, version: fileVersion(stats) };
    }
    if (directory === cwd) return;
  }
}

function findExecutable(cwd: string) {
  const directory = lstatSync(cwd, { bigint: true });
  if (!directory.isDirectory() || realpathSync(cwd) !== cwd)
    throw Error("作業ツリーのルートが移動しました。");
  const modules = join(cwd, "node_modules");
  const executable = realpathSync(join(modules, ".bin", "eslint"));
  const local = relative(modules, executable);
  if (
    !local ||
    local === ".." ||
    local.startsWith(".." + sep) ||
    isAbsolute(local)
  )
    throw Error("作業ツリー内の ESLint を指定してください。");
  const stats = statSync(executable, { bigint: true });
  if (!stats.isFile()) throw Error("ESLint の実行ファイルを確認できません。");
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

export class EslintChecks {
  private readonly approvals = new Map<string, Approval>();
  private readonly running = new Map<string, RunningCheck>();
  private closing = false;

  private readonly store: Store;
  private readonly hasTurn: (id: string) => boolean;
  private rendererGeneration = 0;

  constructor(store: Store, hasTurn: (id: string) => boolean) {
    this.store = store;
    this.hasTurn = hasTurn;
  }

  busy(id: string) {
    return this.running.has(resolve(this.store.get(id).cwd));
  }

  readonly api = {
    prepareEslint: async (
      id: string,
      path: string,
      mode: EslintMode = "check",
    ): Promise<
      | {
          cwd: string;
          executable: string;
          config: string;
          executionDirectory: string;
          token: string;
          inputLimitBytes: number;
        }
      | EslintFailure
    > => {
      const session = this.store.get(id);
      const cwd = resolve(session.cwd);
      if (this.closing || session.archived) return { kind: "changed" };
      if (this.hasTurn(id) || this.running.has(cwd)) return { kind: "busy" };
      this.approvals.delete(id);
      const rendererGeneration = this.rendererGeneration;
      return withWorktreeLock(cwd, async () => {
        let filename: string;
        try {
          await assertOwner(cwd, session.repo);
          if (!/\.(?:[cm]?[jt]s|[jt]sx)$/i.test(path))
            return { kind: "changed" };
          filename = (await checked(cwd, path)).file;
        } catch {
          return { kind: "changed" };
        }
        let target: Target;
        try {
          target = findExecutable(cwd);
        } catch {
          return { kind: "unavailable" };
        }
        const config = await findConfiguration(cwd, filename).catch(
          () => undefined,
        );
        if (
          this.closing ||
          rendererGeneration !== this.rendererGeneration ||
          this.store.get(id).archived
        )
          return { kind: "changed" };
        if (this.hasTurn(id) || this.running.has(cwd)) return { kind: "busy" };
        if (!config) return { kind: "noConfig" };
        const token = randomUUID();
        this.approvals.set(id, { path, mode, target, config, token });
        return {
          cwd,
          executable: target.executable,
          config: config.file,
          executionDirectory: config.directory,
          token,
          inputLimitBytes: ESLINT_INPUT_MAX_BYTES,
        };
      });
    },
    runEslint: (
      id: string,
      path: string,
      token: string,
      text: string,
      mode: EslintMode = "check",
    ): Promise<EslintResult> => {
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
      if (this.hasTurn(id) || this.running.has(cwd))
        return Promise.resolve({ kind: "busy" });
      if (Buffer.byteLength(text, "utf8") > ESLINT_INPUT_MAX_BYTES)
        return Promise.resolve({ kind: "inputLimit" });

      const controller = new AbortController();
      const { signal } = controller;
      const result = withWorktreeLock(
        cwd,
        async (): Promise<
          EslintFailure | { completion: Promise<EslintResult> }
        > => {
          try {
            signal.throwIfAborted();
            await assertOwner(cwd, session.repo, undefined, undefined, signal);
            const { file } = await checked(cwd, path);
            const config = await findConfiguration(cwd, file, signal);
            signal.throwIfAborted();
            if (
              !config ||
              config.file !== approval.config.file ||
              config.version !== approval.config.version ||
              realpathSync(config.file) !== config.file ||
              fileVersion(lstatSync(config.file, { bigint: true })) !==
                config.version
            )
              return { kind: "changed" };
            const target = findExecutable(cwd);
            const before = approval.target;
            if (
              target.directoryIdentity !== before.directoryIdentity ||
              target.executable !== before.executable ||
              target.executableVersion !== before.executableVersion ||
              this.store.get(id).archived
            )
              return { kind: "changed" };
            if (this.hasTurn(id)) return { kind: "busy" };
            // Awaiting process exit under this lock would block later editor saves.
            return {
              completion: runEslintProcess(
                config.directory,
                target.executable,
                file,
                config.file,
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
    },
    cancelEslint: (id: string, token: string) => {
      if (this.approvals.get(id)?.token === token) this.approvals.delete(id);
      const check = this.running.get(resolve(this.store.get(id).cwd));
      if (check?.sessionId === id && check.token === token)
        check.controller.abort();
    },
  };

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
