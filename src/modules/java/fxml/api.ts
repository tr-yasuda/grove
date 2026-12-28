import type { Store } from "../../../store.ts";
import { assertOwner } from "../../git/worktrees.ts";
import { resolveFxmlReferences } from "./references.ts";

const MAX_ACTIVE_FXML_INSPECTIONS = 2;

export class FxmlInspections {
  private readonly store: Store;
  private closing = false;
  private readonly active = new Map<
    string,
    {
      session: string;
      controller: AbortController;
      result: Promise<unknown>;
    }
  >();

  constructor(store: Store) {
    this.store = store;
  }

  readonly api = {
    fxmlReferences: async (
      session: string,
      path: string,
      requestId: string,
      source: string,
    ) => {
      if (this.closing) return { kind: "cancelled" } as const;
      if (
        this.active.size >= MAX_ACTIVE_FXML_INSPECTIONS ||
        this.active.has(requestId)
      )
        return { kind: "busy" } as const;
      const { cwd, repo } = this.store.get(session);
      const controller = new AbortController();
      const { signal } = controller;
      const result = resolveFxmlReferences(
        session,
        cwd,
        path,
        source,
        signal,
        () => assertOwner(cwd, repo, undefined, undefined, signal),
      );
      this.active.set(requestId, { session, controller, result });
      try {
        const references = await result;
        signal.throwIfAborted();
        return references;
      } catch (error) {
        if (!signal.aborted) throw error;
        return { kind: "cancelled" } as const;
      } finally {
        this.active.delete(requestId);
      }
    },
    cancelFxmlReferences: (session: string, requestId: string) => {
      const request = this.active.get(requestId);
      if (request?.session === session) request.controller.abort();
    },
  };

  cancelAll() {
    for (const { controller } of this.active.values()) controller.abort();
  }

  async shutdown() {
    this.closing = true;
    this.cancelAll();
    await Promise.allSettled(
      [...this.active.values()].map(({ result }) => result),
    );
  }
}
