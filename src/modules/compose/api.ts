import { inspectComposeConfig } from "./config.ts";
import type { ComposeConfigSelection } from "./configContract.ts";
import type { Store } from "../../store.ts";
import { assertOwner } from "../git/worktrees.ts";
import {
  activeDockerContext,
  composeContainers,
  containerLogTail,
  type ComposeContainer,
  type ComposeLogTarget,
  type DockerContext,
} from "./docker.ts";

const COMPOSE_INSPECTION_TIMEOUT_MS = 8000;

export type ComposeFailure = {
  kind:
    | "worktree"
    | "remote"
    | "dockerMissing"
    | "changed"
    | "cancelled"
    | "timeout"
    | "busy"
    | "failed";
};
export type ComposeConfig =
  | ComposeFailure
  | Awaited<ReturnType<typeof inspectComposeConfig>>;
export type ComposeStatus =
  | ComposeFailure
  | {
      kind: "status";
      context: DockerContext;
      containers: ComposeContainer[];
    };
export type ComposeLogs =
  | ComposeFailure
  | {
      kind: "logs";
      text: string;
      truncated: boolean;
    };

export function dockerComposeServices(store: Store) {
  const configurations = new Set<Promise<ComposeConfig>>();
  let closing = false;
  let pending:
    | { session: string; request: string; controller: AbortController }
    | undefined;

  async function ownedWorktree(id: string, signal: AbortSignal) {
    try {
      signal.throwIfAborted();
      const { cwd, repo, archived } = store.get(id);
      if (archived) return undefined;
      await assertOwner(cwd, repo, id.slice(0, 8), "session", signal);
      return cwd;
    } catch {
      return undefined;
    }
  }

  async function inspectOwnedWorktree<TResult>(
    session: string,
    request: string,
    read: (
      worktree: string,
      signal: AbortSignal,
    ) => Promise<TResult | ComposeFailure>,
  ): Promise<TResult | ComposeFailure> {
    if (closing) return { kind: "cancelled" };
    if (pending && !pending.controller.signal.aborted) return { kind: "busy" };
    const controller = new AbortController();
    pending = { session, request, controller };
    const deadline = AbortSignal.timeout(COMPOSE_INSPECTION_TIMEOUT_MS);
    const signal = AbortSignal.any([controller.signal, deadline]);
    try {
      const worktree = await ownedWorktree(session, signal);
      signal.throwIfAborted();
      if (!worktree) return { kind: "worktree" };
      const result = await read(worktree, signal);
      const currentWorktree = await ownedWorktree(session, signal);
      signal.throwIfAborted();
      return currentWorktree === worktree ? result : { kind: "worktree" };
    } catch (error) {
      if (controller.signal.aborted) return { kind: "cancelled" };
      if (deadline.aborted) return { kind: "timeout" };
      if (error instanceof Error && "code" in error && error.code === "ENOENT")
        return { kind: "dockerMissing" };
      return { kind: "failed" };
    } finally {
      if (pending?.controller === controller) pending = undefined;
    }
  }

  return {
    async shutdown() {
      closing = true;
      pending?.controller.abort();
      await Promise.allSettled(configurations);
    },
    cancelAll: () => pending?.controller.abort(),
    api: {
      composeCancel(session: string, request: string) {
        if (pending?.session === session && pending.request === request)
          pending.controller.abort();
      },
      async composeConfig(
        id: string,
        request: string,
        selection: ComposeConfigSelection,
      ): Promise<ComposeConfig> {
        const reading = inspectOwnedWorktree(id, request, (worktree, signal) =>
          inspectComposeConfig(worktree, selection, signal),
        );
        configurations.add(reading);
        try {
          return await reading;
        } finally {
          configurations.delete(reading);
        }
      },
      async composeStatus(id: string, request: string): Promise<ComposeStatus> {
        return inspectOwnedWorktree(id, request, async (worktree, signal) => {
          const context = await activeDockerContext(signal);
          if (!context) return { kind: "remote" };
          const containers = await composeContainers(context, worktree, signal);
          return { kind: "status", context, containers };
        });
      },
      async composeLogs(
        id: string,
        request: string,
        target: ComposeLogTarget,
      ): Promise<ComposeLogs> {
        return inspectOwnedWorktree(id, request, async (worktree, signal) => {
          const context = await activeDockerContext(signal);
          if (
            !context ||
            context.name !== target.context.name ||
            context.host !== target.context.host
          )
            return { kind: "changed" };
          const { id: containerId, project, service, name } = target.container;
          const isCurrentContainer = async () =>
            (
              await composeContainers(context, worktree, signal, containerId)
            ).some(
              (container) =>
                container.id === containerId &&
                container.project === project &&
                container.service === service &&
                container.name === name,
            );
          if (!(await isCurrentContainer())) return { kind: "changed" };
          if ((await ownedWorktree(id, signal)) !== worktree)
            return { kind: "worktree" };
          let tail: Awaited<ReturnType<typeof containerLogTail>>;
          try {
            tail = await containerLogTail(context, containerId, signal);
          } catch (error) {
            signal.throwIfAborted();
            if (!(await isCurrentContainer())) return { kind: "changed" };
            throw error;
          }
          // Docker can resolve the old ID as a different container's name.
          if (!(await isCurrentContainer())) return { kind: "changed" };
          return { kind: "logs", ...tail };
        });
      },
    },
  };
}
