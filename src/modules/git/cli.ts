import { settleTogether } from "./settle.ts";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { execFile, spawn } from "node:child_process";
import { devNull } from "node:os";
import { promisify } from "node:util";
import { utf8 } from "./validation.ts";
import { runCommitProcess } from "./commitProcess.ts";

const exec = promisify(execFile);
// Large listings and diffs can exceed the editor's single-file bound.
const MAX_GIT_OUTPUT_BYTES = 128 * 1024 * 1024;
const GIT_TIMEOUT_MS = 120_000;
const GIT_ABORT_GRACE_MS = 100;
function gitEnvironment(index?: string, localOnly = false) {
  const env = Object.fromEntries(
    Object.entries(process.env).filter(([k]) => !/^GIT_/i.test(k)),
  );
  env.GIT_TERMINAL_PROMPT = "0";
  env.GIT_OPTIONAL_LOCKS = "0";
  if (index) env.GIT_INDEX_FILE = index;
  if (localOnly) {
    env.GIT_NO_LAZY_FETCH = "1";
    // Older Git versions may ignore GIT_NO_LAZY_FETCH.
    env.GIT_ALLOW_PROTOCOL = "";
  }
  return env;
}

export async function git(
  cwd: string,
  args: string[],
  index?: string,
  input?: string | Buffer,
  signal?: AbortSignal,
  localOnly = false,
  launcher?: string,
  ignoreGrafts = false,
) {
  signal?.throwIfAborted();
  const gitArguments = ["--literal-pathspecs", ...args];
  if (launcher)
    return runCommitProcess(
      launcher,
      gitArguments,
      cwd,
      gitEnvironment(index, localOnly),
      input,
      GIT_TIMEOUT_MS,
    );
  const env = gitEnvironment(index, localOnly);
  if (ignoreGrafts) env.GIT_GRAFT_FILE = devNull;
  const request = exec("git", gitArguments, {
    cwd,
    env,
    encoding: "buffer",
    maxBuffer: MAX_GIT_OUTPUT_BYTES,
    timeout: GIT_TIMEOUT_MS,
    signal,
  });
  const child = request.child;
  const closed =
    signal &&
    new Promise<void>((resolve) => {
      child.once("close", () => resolve());
    });
  let forceExit: ReturnType<typeof setTimeout> | undefined;
  function onAbort() {
    forceExit = setTimeout(() => {
      if (child.exitCode === null && child.signalCode === null)
        child.kill("SIGKILL");
    }, GIT_ABORT_GRACE_MS);
    forceExit.unref();
  }
  signal?.addEventListener("abort", onAbort, { once: true });
  try {
    if (input !== undefined && child.stdin) {
      const [result] = await settleTogether([
        request,
        pipeline(Readable.from([input]), child.stdin),
      ]);
      return result.stdout;
    }
    return (await request).stdout;
  } finally {
    // execFile can reject on abort while the child is still running.
    if (signal?.aborted) await closed;
    clearTimeout(forceExit);
    signal?.removeEventListener("abort", onAbort);
  }
}
export async function gitText(
  cwd: string,
  args: string[],
  index?: string,
  signal?: AbortSignal,
) {
  return outputText(await git(cwd, args, index, undefined, signal));
}

function outputText(stdout: Buffer) {
  return utf8(stdout).replace(/\n$/, "");
}

type LocalGitRead = {
  input?: string;
  signal?: AbortSignal;
  ignoreGrafts?: boolean;
};

export function gitReadLocal(
  cwd: string,
  args: string[],
  { input, signal, ignoreGrafts }: LocalGitRead = {},
) {
  return git(
    cwd,
    ["--no-replace-objects", ...args],
    undefined,
    input,
    signal,
    true,
    undefined,
    ignoreGrafts,
  );
}

export async function gitReadLocalText(
  cwd: string,
  args: string[],
  options?: LocalGitRead,
) {
  return outputText(await gitReadLocal(cwd, args, options));
}

export async function gitReadLocalRecords(
  cwd: string,
  args: string[],
  fieldCount: number,
  consume: (fields: string[], bytes: number) => boolean | Promise<boolean>,
  signal: AbortSignal,
  { ignoreGrafts = false }: { ignoreGrafts?: boolean } = {},
) {
  const lifetime = AbortSignal.any([
    signal,
    AbortSignal.timeout(GIT_TIMEOUT_MS),
  ]);
  lifetime.throwIfAborted();
  const env = gitEnvironment(undefined, true);
  if (ignoreGrafts) env.GIT_GRAFT_FILE = devNull;
  const child = spawn(
    "git",
    ["--literal-pathspecs", "--no-replace-objects", ...args],
    {
      cwd,
      env,
      stdio: ["ignore", "pipe", "ignore"],
      signal: lifetime,
      killSignal: "SIGKILL",
    },
  );
  let processError: Error | undefined;
  child.once("error", (error) => {
    processError = error;
  });
  const closed = new Promise<{
    code: number | null;
    termination: NodeJS.Signals | null;
  }>((resolve) =>
    child.once("close", (code, termination) => resolve({ code, termination })),
  );
  let fields: string[] = [];
  let fieldChunks: Buffer[] = [];
  let recordBytes = 0;
  let stopped = false;
  try {
    read: for await (const chunk of child.stdout as AsyncIterable<Buffer>) {
      lifetime.throwIfAborted();
      for (let offset = 0; offset < chunk.length;) {
        const delimiter = chunk.indexOf(0, offset);
        const field = chunk.subarray(
          offset,
          delimiter === -1 ? undefined : delimiter,
        );
        recordBytes += field.length + (delimiter === -1 ? 0 : 1);
        if (recordBytes > MAX_GIT_OUTPUT_BYTES)
          throw Error("Git の履歴に大きすぎる項目があります。");
        if (delimiter === -1) {
          fieldChunks.push(field);
          break;
        }
        fields.push(
          (fieldChunks.length
            ? Buffer.concat([...fieldChunks, field])
            : field
          ).toString("utf8"),
        );
        fieldChunks = [];
        offset = delimiter + 1;
        if (fields.length < fieldCount) continue;
        const stop = consume(fields, recordBytes);
        if (typeof stop === "boolean" ? stop : await stop) {
          stopped = true;
          child.kill("SIGKILL");
          break read;
        }
        fields = [];
        recordBytes = 0;
      }
    }
    if (!stopped && recordBytes) throw Error("Git の履歴を読み取れません。");
  } finally {
    if (!child.stdout.readableEnded) child.kill("SIGKILL");
    await closed;
  }
  lifetime.throwIfAborted();
  if (processError) throw processError;
  const { code, termination } = await closed;
  if (code !== 0 && !(stopped && termination === "SIGKILL"))
    throw Error("Git の履歴を読み込めません。");
}

export function gitReadLocalPreview(
  cwd: string,
  args: string[],
  maxBytes: number,
  signal?: AbortSignal,
) {
  signal?.throwIfAborted();
  return new Promise<{ stdout: Buffer; truncated: boolean }>(
    (resolve, reject) => {
      const child = spawn(
        "git",
        ["--literal-pathspecs", "--no-replace-objects", ...args],
        {
          cwd,
          env: gitEnvironment(undefined, true),
          stdio: ["ignore", "pipe", "ignore"],
          timeout: GIT_TIMEOUT_MS,
          signal,
        },
      );
      let processError: Error | undefined;
      let forceExit: ReturnType<typeof setTimeout> | undefined;
      const onAbort = () => {
        forceExit = setTimeout(() => {
          if (child.exitCode === null && child.signalCode === null)
            child.kill("SIGKILL");
        }, GIT_ABORT_GRACE_MS);
        forceExit.unref();
      };
      signal?.addEventListener("abort", onAbort, { once: true });
      const chunks: Buffer[] = [];
      let remaining = maxBytes;
      let truncated = false;
      child.stdout.on("data", (chunk: Buffer) => {
        if (truncated) return;
        if (chunk.length <= remaining) {
          chunks.push(chunk);
          remaining -= chunk.length;
          return;
        }
        chunks.push(chunk.subarray(0, remaining));
        truncated = true;
        child.kill();
      });
      child.once("error", (error) => {
        processError = error;
      });
      child.once("close", (code) => {
        signal?.removeEventListener("abort", onAbort);
        clearTimeout(forceExit);
        if (processError) reject(processError);
        else if (code !== 0 && !truncated)
          reject(Error("Git の差分を読み込めません。"));
        else resolve({ stdout: Buffer.concat(chunks), truncated });
      });
    },
  );
}
export function nulFields(data: Buffer) {
  return utf8(data).split("\0").filter(Boolean);
}
