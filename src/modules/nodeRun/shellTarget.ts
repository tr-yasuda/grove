import { fileTextVersion } from "../editor/location.ts";
import { checked, readCheckedBytes } from "../git/files.ts";
import { text } from "../git/validation.ts";
import type { ShellInterpreter } from "./contract.ts";
import { findScriptRuntime, inspectScriptRuntime } from "./target.ts";

export class InvalidShellSource extends Error {
  readonly kind: "shellBom" | "shellShebang";

  constructor(kind: InvalidShellSource["kind"]) {
    super(kind);
    this.kind = kind;
  }
}

type ShellDeclaration = {
  interpreter: ShellInterpreter;
  executable?: string;
};

const envShebang = /^#![ \t]*\/usr\/bin\/env[ \t]+(sh|bash)[ \t]*$/;
const directShebang = /^#![ \t]*(\/(?:[^ \t/]+\/)*(sh|bash))[ \t]*$/;

function isInterpreter(value: unknown): value is ShellInterpreter {
  return value === "sh" || value === "bash";
}

function shellDeclaration(path: string, content: string): ShellDeclaration {
  const line = content.split(/\r?\n/, 1)[0];
  if (!line?.startsWith("#!")) {
    return { interpreter: /\.bash$/i.test(path) ? "bash" : "sh" };
  }
  const direct = directShebang.exec(line);
  if (direct?.[1] && isInterpreter(direct[2]))
    return { interpreter: direct[2], executable: direct[1] };
  const env = envShebang.exec(line);
  if (isInterpreter(env?.[1])) return { interpreter: env[1] };
  throw new InvalidShellSource("shellShebang");
}

export async function verifiedShellSource(
  cwd: string,
  path: string,
  version: string,
) {
  if (!/\.(?:sh|bash)$/i.test(path))
    throw Error("シェルスクリプトを指定してください。");
  const target = await checked(cwd, path);
  const bytes = await readCheckedBytes(target);
  const content = text(bytes);
  if (content.startsWith("\uFEFF")) throw new InvalidShellSource("shellBom");
  if (fileTextVersion(content) !== version)
    throw Error("確認したファイルの版が変わりました。");
  return { ...target, bytes, ...shellDeclaration(path, content) };
}

export function shellRuntime(source: ShellDeclaration) {
  if (process.platform === "win32") return;
  return source.executable
    ? inspectScriptRuntime(source.executable)
    : findScriptRuntime(source.interpreter);
}
