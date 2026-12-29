import {
  closeSync,
  constants,
  fstatSync,
  lstatSync,
  openSync,
  readSync,
  realpathSync,
  type BigIntStats,
} from "node:fs";
import { access, lstat, realpath } from "node:fs/promises";
import { dirname, join, resolve, sep } from "node:path";
import { parse as parseYaml } from "yaml";
import type { Store } from "../../store.ts";
import {
  EditorLintChecks,
  fileVersion,
  verifiedLintExecutable,
  UnsupportedLintVersion,
  type LintConfiguration,
} from "./lintChecks.ts";
import {
  runStylelintProcess,
  type StylelintResult,
} from "./stylelintProcess.ts";

const CONFIG_METADATA_MAX_BYTES = 1024n * 1024n;
const RC_SUFFIXES = [
  "",
  ".json",
  ".yaml",
  ".yml",
  ".js",
  ".ts",
  ".cjs",
  ".mjs",
];
const CONFIG_NAMES = [
  "package.json",
  ...RC_SUFFIXES.map((suffix) => `.stylelintrc${suffix}`),
  ...RC_SUFFIXES.map((suffix) => `.config/stylelintrc${suffix}`),
  "stylelint.config.js",
  "stylelint.config.ts",
  "stylelint.config.cjs",
  "stylelint.config.mjs",
];

async function regularConfig(file: string) {
  const stats = await lstat(file, { bigint: true }).catch(
    (error: NodeJS.ErrnoException) => {
      if (error.code !== "ENOENT" && error.code !== "ENOTDIR") throw error;
    },
  );
  if (!stats) return;
  if (!stats.isFile() || stats.nlink !== 1n || (await realpath(file)) !== file)
    throw Error(
      "Stylelint の設定には作業ツリー内の通常ファイルを使用してください。",
    );
  await access(file, constants.R_OK);
  return stats;
}

function readConfigMetadata(file: string, expectedVersion?: string) {
  const fd = openSync(
    file,
    constants.O_RDONLY |
      (constants.O_NOFOLLOW ?? 0) |
      (constants.O_NONBLOCK ?? 0),
  );
  try {
    const stats = fstatSync(fd, { bigint: true });
    if (!stats.isFile() || stats.size > CONFIG_METADATA_MAX_BYTES)
      throw Error("Stylelint の設定を確認するファイルを読み込めません。");
    const version = fileVersion(stats);
    if (expectedVersion !== undefined && version !== expectedVersion)
      throw Error(
        "Stylelint の設定を確認するファイルが読み込み中に変わりました。",
      );
    const bytes = Buffer.alloc(Number(stats.size));
    let offset = 0;
    while (offset < bytes.length) {
      const count = readSync(fd, bytes, offset, bytes.length - offset, offset);
      if (!count)
        throw Error(
          "Stylelint の設定を確認するファイルが読み込み中に変わりました。",
        );
      offset += count;
    }
    if (
      fileVersion(fstatSync(fd, { bigint: true })) !== version ||
      fileVersion(lstatSync(file, { bigint: true })) !== version
    )
      throw Error(
        "Stylelint の設定を確認するファイルが読み込み中に変わりました。",
      );

    return { text: bytes.toString("utf8").replace(/^\uFEFF/, ""), version };
  } finally {
    closeSync(fd);
  }
}

function manifestHasStylelint(file: string, stats: BigIntStats) {
  const { text } = readConfigMetadata(file, fileVersion(stats));
  const value: unknown = JSON.parse(text);
  return (
    value !== null &&
    typeof value === "object" &&
    "stylelint" in value &&
    value.stylelint !== null
  );
}

function fallsBackToConfigSearch(file: string, stats: BigIntStats) {
  if (!/(?:\.json|\.yaml|\.yml|stylelintrc)$/u.test(file)) return false;
  const { text } = readConfigMetadata(file, fileVersion(stats));
  if (text.trim() === "") return false;
  try {
    const value: unknown = file.endsWith(".json")
      ? JSON.parse(text)
      : parseYaml(text);
    // Stylelint retries discovery if loading --config returns null.
    return value === null;
  } catch {
    return false;
  }
}

async function findConfiguration(
  cwd: string,
  filename: string,
  signal?: AbortSignal,
): Promise<LintConfiguration | undefined> {
  for (let directory = dirname(filename); ; directory = dirname(directory)) {
    signal?.throwIfAborted();
    for (const name of CONFIG_NAMES) {
      const file = join(directory, name);
      const stats = await regularConfig(file);
      if (!stats) continue;
      if (name === "package.json") {
        if (!manifestHasStylelint(file, stats)) continue;
      } else if (fallsBackToConfigSearch(file, stats)) return;
      const ignoreFile = join(directory, ".stylelintignore");
      const ignoreStats = await regularConfig(ignoreFile);
      return {
        directory,
        file,
        version: fileVersion(stats),
        ...(ignoreStats && {
          ignore: { file: ignoreFile, version: fileVersion(ignoreStats) },
        }),
      };
    }
    if (directory === cwd) return;
  }
}

function installedStylelint(cwd: string, directory: string) {
  const packageRoot = realpathSync(
    join(directory, "node_modules", "stylelint"),
  );
  const manifest = join(packageRoot, "package.json");
  if (!packageRoot.startsWith(cwd + sep) || realpathSync(manifest) !== manifest)
    throw Error("作業ツリー内の Stylelint が必要です。");
  const { text, version } = readConfigMetadata(manifest);
  const value: unknown = JSON.parse(text);
  if (
    !value ||
    typeof value !== "object" ||
    !("name" in value) ||
    value.name !== "stylelint" ||
    !("version" in value) ||
    typeof value.version !== "string"
  )
    throw Error("Stylelint の package.json を確認できません。");
  // Before 18.1, a config file can enable stdin autofix without an autofixed flag.
  if (!/^18\.[1-9]\d*\.\d+$/.test(value.version))
    throw new UnsupportedLintVersion();
  if (
    !("bin" in value) ||
    !value.bin ||
    typeof value.bin !== "object" ||
    !("stylelint" in value.bin) ||
    typeof value.bin.stylelint !== "string"
  )
    throw Error(
      "Stylelint の実行ファイルが package.json に指定されていません。",
    );
  const target = verifiedLintExecutable(
    cwd,
    resolve(packageRoot, value.bin.stylelint),
    packageRoot,
  );
  return {
    ...target,
    executableVersion: JSON.stringify([
      target.executableVersion,
      manifest,
      version,
    ]),
  };
}

function findExecutable(cwd: string, filename: string) {
  for (let directory = dirname(filename); ; directory = dirname(directory)) {
    const packagePath = join(directory, "node_modules", "stylelint");
    if (lstatSync(packagePath, { throwIfNoEntry: false }) || directory === cwd)
      return installedStylelint(cwd, directory);
  }
}

export class StylelintChecks extends EditorLintChecks<
  undefined,
  StylelintResult
> {
  constructor(store: Store, isBusy: (id: string) => boolean) {
    super(store, isBusy, {
      supported: (path) => /\.(?:css|pcss|postcss)$/i.test(path),
      executable: findExecutable,
      configuration: findConfiguration,
      run: runStylelintProcess,
    });
  }

  readonly api = {
    prepareStylelint: (id: string, path: string) =>
      this.prepare(id, path, undefined),
    runStylelint: (id: string, path: string, token: string, text: string) =>
      this.run(id, path, token, text, undefined),
    cancelStylelint: this.cancel,
  };
}
