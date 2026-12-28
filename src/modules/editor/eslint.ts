import { constants } from "node:fs";
import { access, lstat, realpath } from "node:fs/promises";
import { dirname, join } from "node:path";
import type { Store } from "../../store.ts";
import {
  EditorLintChecks,
  fileVersion,
  verifiedLintExecutable,
  type LintConfiguration,
} from "./lintChecks.ts";
import {
  runEslintProcess,
  type EslintMode,
  type EslintResult,
} from "./eslintProcess.ts";

const FLAT_CONFIG_NAMES = [
  "eslint.config.js",
  "eslint.config.mjs",
  "eslint.config.cjs",
  "eslint.config.ts",
  "eslint.config.mts",
  "eslint.config.cts",
];
async function findConfiguration(
  cwd: string,
  filename: string,
  signal?: AbortSignal,
): Promise<LintConfiguration | undefined> {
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

export class EslintChecks extends EditorLintChecks<EslintMode, EslintResult> {
  constructor(store: Store, isBusy: (id: string) => boolean) {
    super(store, isBusy, {
      supported: (path) => /\.(?:[cm]?[jt]s|[jt]sx)$/i.test(path),
      executable: (cwd) => {
        const modules = join(cwd, "node_modules");
        return verifiedLintExecutable(
          cwd,
          join(modules, ".bin", "eslint"),
          modules,
        );
      },
      configuration: findConfiguration,
      run: (config, executable, filename, text, signal, mode) =>
        runEslintProcess(
          config.directory,
          executable,
          filename,
          config.file,
          text,
          signal,
          mode,
        ),
    });
  }

  readonly api = {
    prepareEslint: (id: string, path: string, mode: EslintMode = "check") =>
      this.prepare(id, path, mode),
    runEslint: (
      id: string,
      path: string,
      token: string,
      text: string,
      mode: EslintMode = "check",
    ) => this.run(id, path, token, text, mode),
    cancelEslint: this.cancel,
  };
}
