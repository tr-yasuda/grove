import type { Store } from "../../store.ts";
import { assertOwner } from "../git/worktrees.ts";

const MAX_ACTIVE_MARKUP_INSPECTIONS = 2;

type ResolveReferences<Result> = (
  session: string,
  cwd: string,
  path: string,
  source: string,
  signal: AbortSignal,
  verifyOwner: () => Promise<void>,
) => Promise<Result>;

export class MarkupInspections<Result> {
  private closing = false;
  private readonly active = new Map<
    string,
    {
      session: string;
      controller: AbortController;
      result: Promise<unknown>;
    }
  >();

  private readonly store: Store;
  private readonly resolveReferences: ResolveReferences<Result>;

  constructor(store: Store, resolveReferences: ResolveReferences<Result>) {
    this.store = store;
    this.resolveReferences = resolveReferences;
  }

  readonly inspect = async (
    session: string,
    path: string,
    requestId: string,
    source: string,
  ) => {
    if (this.closing) return { kind: "cancelled" } as const;
    if (
      this.active.size >= MAX_ACTIVE_MARKUP_INSPECTIONS ||
      this.active.has(requestId)
    )
      return { kind: "busy" } as const;
    const { cwd, repo } = this.store.get(session);
    const controller = new AbortController();
    const { signal } = controller;
    const result = this.resolveReferences(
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
  };

  readonly cancel = (session: string, requestId: string) => {
    const request = this.active.get(requestId);
    if (request?.session === session) request.controller.abort();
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
