import type { Store } from "../../store.ts";
import { assertOwner } from "../git/worktrees.ts";
import { searchHqlProject } from "./hqlProject.ts";
import { searchJakartaFind } from "./jakartaFindProject.ts";
import { searchJpaProject } from "./jpaProject.ts";
import type { JpaProjectRequest } from "./jpaSources.ts";
import { javaJpaDeclarations } from "./java.ts";
import { searchSpringRepository } from "./springRepositoryProject.ts";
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
    ) => this.inspectProject(session, requestId, query, searchJpaProject),
    searchJpaRepositoryProperties: (
      session: string,
      requestId: string,
      query: JpaProjectRequest & { source: string },
    ) => this.inspectProject(session, requestId, query, searchSpringRepository),
    searchHqlDeclarations: (
      session: string,
      requestId: string,
      query: { path: string; source: string },
    ) => this.inspectProject(session, requestId, query, searchHqlProject, true),
    searchJakartaFindFields: (
      session: string,
      requestId: string,
      query: { path: string; source: string },
    ) => this.inspectProject(session, requestId, query, searchJakartaFind),
    cancelJpaInspection: (requestId: string) => {
      this.pending.get(requestId)?.controller.abort();
    },
  };

  private inspectProject<Query, Result>(
    session: string,
    requestId: string,
    query: Query,
    search: (
      cwd: string,
      query: Query,
      signal: AbortSignal,
      verifyOwnership: () => Promise<void>,
      session: string,
    ) => Promise<Result>,
    activeOnly = false,
  ) {
    return this.inspect(requestId, async (signal) => {
      const { cwd, repo, archived } = this.store.get(session);
      if (activeOnly && archived) return { kind: "cancelled" } as const;
      const verifyOwnership = () =>
        assertOwner(cwd, repo, undefined, undefined, signal);
      const result = await search(cwd, query, signal, verifyOwnership, session);
      await verifyOwnership();
      if (activeOnly && this.store.get(session).archived)
        return { kind: "cancelled" } as const;
      return result;
    });
  }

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
