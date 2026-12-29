import {
  accessSync,
  constants,
  lstatSync,
  realpathSync,
  type BigIntStats,
} from "node:fs";
import { delimiter, isAbsolute, join } from "node:path";
import { fileTextVersion } from "../editor/location.ts";
import { checked, readCheckedBytes, sameVersion } from "../git/files.ts";
import { text } from "../git/validation.ts";

import { inspectorLineSeparators, isNodeScriptPath } from "./source.ts";
export class AmbiguousNodeLines extends Error {}
export class GroovySourceBom extends Error {}

export function nodeSearchPath(inherited = process.env) {
  return (inherited.PATH ?? "").split(delimiter).filter(isAbsolute);
}

export function nodeRuntime() {
  return findScriptRuntime("node");
}

export function inspectScriptRuntime(executable: string) {
  try {
    const resolved = realpathSync(executable);
    const stats = lstatSync(resolved, { bigint: true });
    if (!stats.isFile()) return;
    accessSync(executable, constants.X_OK);
    // Version managers can dispatch by argv[0], so spawn the PATH entry.
    const entry = lstatSync(executable, { bigint: true });
    return {
      executable,
      version: [resolved, runtimeVersion(entry), runtimeVersion(stats)].join(
        ":",
      ),
    };
  } catch {
    return;
  }
}

export function findScriptRuntime(command: string) {
  if (process.platform === "win32") return;
  for (const directory of nodeSearchPath()) {
    const runtime = inspectScriptRuntime(join(directory, command));
    if (runtime) return runtime;
  }
}

function runtimeVersion(stats: BigIntStats) {
  return [
    stats.dev,
    stats.ino,
    stats.mode,
    stats.size,
    stats.mtimeNs,
    stats.ctimeNs,
  ].join(":");
}

export function worktreeIdentity(cwd: string) {
  const directory = lstatSync(cwd, { bigint: true });
  if (!directory.isDirectory() || realpathSync(cwd) !== cwd)
    throw Error("作業ツリーのルートが移動しました。");
  return [directory.dev, directory.ino, directory.birthtimeNs].join(":");
}

export async function verifiedGroovySource(
  cwd: string,
  path: string,
  version: string,
) {
  if (!/\.groovy$/i.test(path))
    throw Error("Groovy ファイルを指定してください。");
  const target = await checked(cwd, path);
  const bytes = await readCheckedBytes(target);
  const content = text(bytes);
  if (fileTextVersion(content) !== version)
    throw Error("確認したファイルの版が変わりました。");
  if (content.startsWith("\uFEFF")) throw new GroovySourceBom();
  return { ...target, bytes, interpreter: "groovy" as const };
}

export async function verifiedNodeSource(
  cwd: string,
  path: string,
  version: string,
  debug: boolean,
) {
  if (!isNodeScriptPath(path))
    throw Error("JavaScript ファイルを指定してください。");
  const target = await checked(cwd, path);
  const content = text(await readCheckedBytes(target));
  if (fileTextVersion(content) !== version)
    throw Error("確認したファイルの版が変わりました。");
  // V8 counts U+2028 and U+2029 as line breaks, while Monaco uses CR and LF.
  if (debug && inspectorLineSeparators.test(content))
    throw new AmbiguousNodeLines();
  return target;
}

export function scriptStillPresent(
  target: Awaited<ReturnType<typeof checked>>,
) {
  return (
    sameVersion(lstatSync(target.file), target.stat) &&
    realpathSync(target.file) === target.file
  );
}
