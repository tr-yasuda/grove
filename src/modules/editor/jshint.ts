import {
  closeSync,
  constants,
  fstatSync,
  lstatSync,
  openSync,
  readSync,
  realpathSync,
} from "node:fs";
import { dirname, join, resolve, sep } from "node:path";
import { stripComments } from "jsonc-parser";
import { z } from "zod";
import type { Store } from "../../store.ts";
import {
  EditorLintChecks,
  fileVersion,
  UnsupportedLintVersion,
  verifiedLintExecutable,
  type LintConfiguration,
} from "./lintChecks.ts";
import { runJshintProcess, type JshintResult } from "./jshintProcess.ts";

const METADATA_MAX_BYTES = 1024n * 1024n;
const manifestSchema = z.object({
  name: z.literal("jshint"),
  version: z.string(),
  bin: z.object({ jshint: z.string().min(1) }),
});
const optionsSchema = z.record(z.string(), z.unknown());

type Metadata = { file: string; version: string; text: string };
export type UnsupportedJshintOption = "extends" | "prereq";
export type JshintConfiguration = LintConfiguration & {
  ignore?: Metadata;
  options: { json: string } | { error: "invalid" | UnsupportedJshintOption };
};

function readMetadata(
  file: string,
  allowHardlinks = false,
): Metadata | undefined {
  const entry = lstatSync(file, { bigint: true, throwIfNoEntry: false });
  if (!entry) return;
  if (
    !entry.isFile() ||
    (!allowHardlinks && entry.nlink !== 1n) ||
    entry.size > METADATA_MAX_BYTES ||
    realpathSync(file) !== file
  )
    throw Error("JSHint の設定または package.json を読み込めません。");
  const version = fileVersion(entry);
  const fd = openSync(
    file,
    constants.O_RDONLY |
      (constants.O_NOFOLLOW ?? 0) |
      (constants.O_NONBLOCK ?? 0),
  );
  try {
    if (fileVersion(fstatSync(fd, { bigint: true })) !== version)
      throw Error(
        "JSHint の設定または package.json が読み込み中に変わりました。",
      );
    const bytes = Buffer.alloc(Number(entry.size));
    let offset = 0;
    while (offset < bytes.length) {
      const count = readSync(fd, bytes, offset, bytes.length - offset, offset);
      if (!count)
        throw Error(
          "JSHint の設定または package.json が読み込み中に変わりました。",
        );
      offset += count;
    }
    if (
      fileVersion(fstatSync(fd, { bigint: true })) !== version ||
      realpathSync(file) !== file ||
      fileVersion(lstatSync(file, { bigint: true })) !== version
    )
      throw Error(
        "JSHint の設定または package.json が読み込み中に変わりました。",
      );
    return {
      file,
      version,
      text: new TextDecoder("utf-8", { fatal: true }).decode(bytes),
    };
  } finally {
    closeSync(fd);
  }
}

function findExecutable(cwd: string, filename: string) {
  for (let directory = dirname(filename); ; directory = dirname(directory)) {
    const packagePath = join(directory, "node_modules", "jshint");
    if (!lstatSync(packagePath, { throwIfNoEntry: false }) && directory !== cwd)
      continue;
    const packageRoot = realpathSync(packagePath);
    if (!packageRoot.startsWith(cwd + sep))
      throw Error("作業ツリー内の JSHint が必要です。");
    const manifest = readMetadata(join(packageRoot, "package.json"), true);
    if (!manifest) throw Error("JSHint の package.json を読み込めません。");
    const value = manifestSchema.parse(JSON.parse(manifest.text));
    if (value.version !== "2.13.6") throw new UnsupportedLintVersion();
    const target = verifiedLintExecutable(
      cwd,
      resolve(packageRoot, value.bin.jshint),
      packageRoot,
    );
    return {
      ...target,
      executableVersion: JSON.stringify([
        target.executableVersion,
        manifest.file,
        manifest.version,
      ]),
    };
  }
}

function parseOptions(value: unknown): JshintConfiguration["options"] {
  const options = optionsSchema.safeParse(value);
  if (!options.success) return { error: "invalid" };
  const { overrides } = options.data;
  const effectiveOptions = [options.data];
  if (overrides !== undefined) {
    const entries = z.record(z.string(), optionsSchema).safeParse(overrides);
    if (!entries.success) return { error: "invalid" };
    effectiveOptions.push(...Object.values(entries.data));
  }
  for (const values of effectiveOptions) {
    for (const option of ["extends", "prereq"] as const) {
      if (Object.hasOwn(values, option)) return { error: option };
    }
  }
  return { json: JSON.stringify(value) };
}

function configuration(
  metadata: Metadata,
  format: "manifest" | "rc",
): JshintConfiguration | undefined {
  let options: JshintConfiguration["options"];
  try {
    const value: unknown = JSON.parse(
      format === "rc" ? stripComments(metadata.text) : metadata.text,
    );
    if (format === "manifest") {
      const manifest = optionsSchema.parse(value);
      if (!manifest.jshintConfig) return;
      options = parseOptions(manifest.jshintConfig);
    } else {
      options = parseOptions(value);
    }
  } catch {
    options = { error: "invalid" };
  }
  return {
    file: metadata.file,
    version: metadata.version,
    directory: dirname(metadata.file),
    options,
  };
}

function findMetadata(
  cwd: string,
  start: string,
  name: string,
  signal?: AbortSignal,
) {
  for (let directory = start; ; directory = dirname(directory)) {
    signal?.throwIfAborted();
    const metadata = readMetadata(join(directory, name));
    if (metadata || directory === cwd) return metadata;
  }
}

async function findConfiguration(
  cwd: string,
  filename: string,
  signal?: AbortSignal,
): Promise<JshintConfiguration | undefined> {
  const start = dirname(filename);
  // JSHint looks only in the nearest package.json before falling back to .jshintrc.
  const manifest = findMetadata(cwd, start, "package.json", signal);
  let config = manifest && configuration(manifest, "manifest");
  if (!config) {
    const rc = findMetadata(cwd, start, ".jshintrc", signal);
    if (rc) config = configuration(rc, "rc");
  }
  if (!config) return;
  const ignore = findMetadata(cwd, config.directory, ".jshintignore", signal);
  return { ...config, ignore };
}

export class JshintChecks extends EditorLintChecks<
  undefined,
  JshintResult,
  JshintConfiguration
> {
  constructor(store: Store, isBusy: (id: string) => boolean) {
    super(store, isBusy, {
      supported: (path) => /\.[cm]?js$/i.test(path),
      executable: findExecutable,
      configuration: findConfiguration,
      run: runJshintProcess,
    });
  }

  readonly api = {
    prepareJshint: (id: string, path: string) =>
      this.prepare(id, path, undefined),
    runJshint: (id: string, path: string, token: string, text: string) =>
      this.run(id, path, token, text, undefined),
    cancelJshint: this.cancel,
  };
}
