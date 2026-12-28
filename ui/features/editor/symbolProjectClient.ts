import type { SymbolConfigVersion } from "../../../src/modules/editor/symbolConfigFiles.ts";
import { call } from "../../shared/bridge.ts";
import SymbolProjectWorker from "./symbolProject.worker.ts?worker";
import {
  CONFIG_PROBE_LIMIT,
  type SymbolProjectRequest,
  type SymbolProjectResult,
  type SymbolReadReply,
  type SymbolWorkerJob,
  type SymbolWorkerMessage,
} from "./symbolProjectProtocol.ts";
import { parentDirectories } from "./symbolSourcePath.ts";

export function untilAbort<T>(operation: Promise<T>, signal: AbortSignal) {
  return new Promise<T>((resolve, reject) => {
    const abort = () => reject(signal.reason);
    if (signal.aborted) abort();
    else signal.addEventListener("abort", abort, { once: true });
    void operation.then(
      (value) => {
        signal.removeEventListener("abort", abort);
        resolve(value);
      },
      (error) => {
        signal.removeEventListener("abort", abort);
        reject(error);
      },
    );
  });
}

export function createSymbolProjectRunner() {
  let worker: Worker | undefined;
  let scope:
    | { session: string; path: string; files: readonly string[] }
    | undefined;
  function reset() {
    worker?.terminate();
    worker = undefined;
    scope = undefined;
  }

  async function analyze(
    session: string,
    request: SymbolProjectRequest,
    signal: AbortSignal,
    readSource: (path: string) => Promise<SymbolReadReply>,
  ): Promise<SymbolProjectResult> {
    if (
      scope &&
      (scope.session !== session ||
        scope.path !== request.path ||
        scope.files !== request.files ||
        request.lookup !== "diagnostics")
    )
      reset();
    const reuse = Boolean(worker);
    const configs = new Map<string, SymbolReadReply>();
    // The JSX worker checks the cursor's syntax before probing the worktree.
    if (!worker && request.lookup !== "jsxAttributes") {
      const parents = [...parentDirectories(request.path).reverse(), ""];
      for (const parent of parents) {
        signal.throwIfAborted();
        const path = parent + "tsconfig.json";
        if (configs.size >= CONFIG_PROBE_LIMIT)
          return { status: "invalidConfig", path };
        const config = await untilAbort(
          call("readSymbolConfig", session, path),
          signal,
        );
        configs.set(path, config);
        if (config.status === "unreadable")
          return { status: "invalidConfig", path };
        if (config.status === "file") break;
      }
      if (
        (request.lookup !== "rename" || !request.configPaths.length) &&
        [...configs.values()].every(({ status }) => status === "missing")
      )
        return {
          status: "unconfigured",
          versions: [...configs.keys()].map((path) => ({
            path,
            version: null,
          })),
        };
    }

    const activeWorker = (worker ??= new SymbolProjectWorker());
    const { port1, port2 } = new MessageChannel();
    try {
      const result = new Promise<SymbolProjectResult>((resolve, reject) => {
        activeWorker.onerror = (event) => reject(new Error(event.message));
        port1.onmessage = async ({
          data,
        }: MessageEvent<SymbolWorkerMessage>) => {
          if (data.kind === "result") {
            resolve(data.result);
            return;
          }
          try {
            signal.throwIfAborted();
            let reply: SymbolReadReply;
            if (data.kind === "source") reply = await readSource(data.path);
            else {
              reply =
                configs.get(data.path) ??
                (await call("readSymbolConfig", session, data.path));
              configs.set(data.path, reply);
            }
            if (!signal.aborted) port1.postMessage(reply);
          } catch (error) {
            reject(error);
          }
        };
      });
      const job: SymbolWorkerJob = reuse
        ? { text: request.text, port: port2 }
        : { request, port: port2 };
      activeWorker.postMessage(job, [port2]);
      const completed = await untilAbort(result, signal);
      if (completed.status === "diagnostics") {
        scope = { session, path: request.path, files: request.files };
        return completed;
      }
      reset();
      if (
        completed.status === "complete" ||
        completed.status === "jsxAttributes" ||
        completed.status === "rename" ||
        completed.status === "unconfigured"
      )
        return completed;
      const versions = [...configs].flatMap<SymbolConfigVersion>(
        ([path, file]) =>
          file.status === "missing"
            ? [{ path, version: null }]
            : file.status === "file" && file.version
              ? [{ path, version: file.version }]
              : [],
      );
      return {
        ...completed,
        versions:
          completed.versions ??
          (versions.length === configs.size && versions.length > 0
            ? versions
            : undefined),
      };
    } catch (error) {
      reset();
      throw error;
    } finally {
      port1.close();
    }
  }
  return { analyze, reset };
}

export async function analyzeConfiguredProject(
  session: string,
  request: SymbolProjectRequest,
  signal: AbortSignal,
  readSource: (path: string) => Promise<SymbolReadReply>,
) {
  const run = createSymbolProjectRunner();
  try {
    return await run.analyze(session, request, signal, readSource);
  } finally {
    run.reset();
  }
}
