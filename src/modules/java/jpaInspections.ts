import type { Store } from "../../store.ts";
import { assertOwner } from "../git/worktrees.ts";
import { searchJpaProject, type JpaProjectRequest } from "./jpaProject.ts";
import { javaJpaDeclarations } from "./java.ts";
import { xmlJpaDeclarations } from "./jpaXml.ts";

const MAX_CONCURRENT_JPA_INSPECTIONS = 2;

export class JpaInspections {
  private readonly store: Store;

  constructor(store: Store) {
    this.store = store;
  }
  private closing = false;
  private readonly pending = new Map<
    string,
    { controller: AbortController; settled: Promise<unknown> }
  >();

  readonly api = {
    jpaDeclarations: (requestId: string, text: string, fileName: string) =>
      this.inspect(requestId, async (signal) =>
        /\.xml$/i.test(fileName)
          ? xmlJpaDeclarations(text)
          : javaJpaDeclarations(text, fileName, signal),
      ),
    searchJpaDeclarations: (
      session: string,
      requestId: string,
      query: JpaProjectRequest,
    ) =>
      this.inspect(requestId, async (signal) => {
        const { cwd, repo } = this.store.get(session);
        const verifyOwnership = () =>
          assertOwner(cwd, repo, undefined, undefined, signal);
        const result = await searchJpaProject(
          cwd,
          query,
          signal,
          verifyOwnership,
        );
        await verifyOwnership();
        return result;
      }),
    cancelJpaInspection: (requestId: string) => {
      this.pending.get(requestId)?.controller.abort();
    },
  };

  private async inspect<Result>(
    requestId: string,
    inspect: (signal: AbortSignal) => Promise<Result>,
  ) {
    if (this.closing) return { kind: "cancelled" } as const;
    if (
      this.pending.size >= MAX_CONCURRENT_JPA_INSPECTIONS ||
      this.pending.has(requestId)
    )
      return { kind: "busy" } as const;
    const controller = new AbortController();
    const { signal } = controller;
    const settled = inspect(signal);
    this.pending.set(requestId, { controller, settled });
    try {
      const result = await settled;
      if (!signal.aborted) return result;
    } catch (error) {
      if (!signal.aborted) throw error;
    } finally {
      this.pending.delete(requestId);
    }
    return { kind: "cancelled" } as const;
  }

  cancelAll() {
    for (const { controller } of this.pending.values()) controller.abort();
  }

  async shutdown() {
    this.closing = true;
    this.cancelAll();
    await Promise.allSettled(
      [...this.pending.values()].map(({ settled }) => settled),
    );
  }
}
