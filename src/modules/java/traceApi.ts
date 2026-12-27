import { commitFileContent } from "../git/diff.ts";
import { findJavaTraceSources } from "./traceSources.ts";

type TraceRead = {
  requestId: string;
  controller: AbortController;
  settled: Promise<void>;
};

export function javaTraceApi(
  ownedCwd: (session: string, signal?: AbortSignal) => Promise<string>,
) {
  const reads = new Map<string, TraceRead>();

  async function readLatest<Result>(
    session: string,
    requestId: string,
    read: (cwd: string, signal: AbortSignal) => Promise<Result>,
  ) {
    const previous = reads.get(session);
    previous?.controller.abort();
    const controller = new AbortController();
    const { signal } = controller;
    const result = (async () => {
      // Git waits for an aborted child to exit before settling its request.
      await previous?.settled;
      signal.throwIfAborted();
      const cwd = await ownedCwd(session, signal);
      return read(cwd, signal);
    })();
    const current = {
      requestId,
      controller,
      settled: result.then(
        () => {},
        () => {},
      ),
    };
    reads.set(session, current);
    try {
      const value = await result;
      return signal.aborted ? ({ canceled: true } as const) : value;
    } catch (error) {
      if (signal.aborted) return { canceled: true } as const;
      throw error;
    } finally {
      if (reads.get(session) === current) reads.delete(session);
    }
  }

  return {
    javaTraceSources: (
      session: string,
      requestId: string,
      commit: string | undefined,
      sourceTail: string,
      moduleName?: string,
      sourceRoot?: string,
    ) =>
      readLatest(session, requestId, (cwd, signal) =>
        findJavaTraceSources(cwd, commit, sourceTail, moduleName, {
          signal,
          sourceRoot,
        }),
      ),
    javaTraceSource: (
      session: string,
      requestId: string,
      commit: string,
      path: string,
    ) =>
      readLatest(session, requestId, (cwd, signal) =>
        commitFileContent(cwd, commit, path, { signal }),
      ),
    cancelJavaTraceRead: (session: string, requestId: string) => {
      const read = reads.get(session);
      if (read?.requestId === requestId) read.controller.abort();
    },
  };
}
