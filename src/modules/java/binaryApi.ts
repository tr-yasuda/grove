import { randomUUID } from "node:crypto";
import type { JavaBinaryRequest } from "./binaryContract.ts";
import {
  readJavaBinary,
  verifyJavaBinary,
  viewJavaBinary,
} from "./binaryView.ts";

type ReadCheckout = <T>(
  session: string,
  read: (root: string) => Promise<T>,
  signal: AbortSignal,
) => Promise<T>;

export function javaBinaryApi(readCheckout: ReadCheckout) {
  const current = new Map<
    string,
    { requestId: string; controller: AbortController }
  >();
  const pending = new Set<Promise<unknown>>();
  let closing = false;

  function cancelAll() {
    for (const { controller } of current.values()) controller.abort();
  }

  return {
    async shutdown() {
      closing = true;
      cancelAll();
      await Promise.allSettled(pending);
    },
    cancelAll,
    api: {
      async javaBinaryView(
        session: string,
        path: string,
        request: JavaBinaryRequest,
        requestId: string = randomUUID(),
      ) {
        if (closing) throw Error("Java class viewing has shut down.");
        current.get(session)?.controller.abort();
        const controller = new AbortController();
        current.set(session, { requestId, controller });
        const { signal } = controller;
        const operation = (async () => {
          const snapshot = await readCheckout(
            session,
            (root) => readJavaBinary(root, path),
            signal,
          );
          signal.throwIfAborted();
          const result = await viewJavaBinary(snapshot, request, signal);
          await readCheckout(
            session,
            (root) => verifyJavaBinary(root, path, snapshot),
            signal,
          );
          signal.throwIfAborted();
          return result;
        })();
        pending.add(operation);
        try {
          return await operation;
        } finally {
          pending.delete(operation);
          if (current.get(session)?.controller === controller)
            current.delete(session);
        }
      },
      cancelJavaBinaryView(session: string, requestId: string) {
        const view = current.get(session);
        if (view?.requestId === requestId) view.controller.abort();
      },
    },
  };
}
