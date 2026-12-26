import { settleTogether } from "./settle.ts";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { utf8 } from "./validation.ts";

const exec = promisify(execFile);
// Large listings and diffs can exceed the editor's single-file bound.
const MAX_GIT_OUTPUT_BYTES = 128 * 1024 * 1024;
const GIT_TIMEOUT_MS = 120_000;
export async function git(
  cwd: string,
  args: string[],
  index?: string,
  input?: string | Buffer,
) {
  const env = Object.fromEntries(
    Object.entries(process.env).filter(([k]) => !/^GIT_/i.test(k)),
  );
  env.GIT_TERMINAL_PROMPT = "0";
  env.GIT_OPTIONAL_LOCKS = "0";
  if (index) env.GIT_INDEX_FILE = index;
  const request = exec("git", ["--literal-pathspecs", ...args], {
    cwd,
    env,
    encoding: "buffer",
    maxBuffer: MAX_GIT_OUTPUT_BYTES,
    timeout: GIT_TIMEOUT_MS,
  });
  if (input !== undefined && request.child.stdin) {
    const [result] = await settleTogether([
      request,
      pipeline(Readable.from([input]), request.child.stdin),
    ]);
    return result.stdout;
  }
  return (await request).stdout;
}
export async function gitText(cwd: string, args: string[], index?: string) {
  return utf8(await git(cwd, args, index)).replace(/\n$/, "");
}
export function nulFields(data: Buffer) {
  return utf8(data).split("\0").filter(Boolean);
}
