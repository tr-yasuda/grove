import type { Store } from "../../store.ts";
import { caCertificates, kubernetesGet, serverBase } from "./connection.ts";
import {
  KubernetesError,
  type ApproveKubernetes,
  type KubernetesLogSelection,
  type KubernetesResult,
  type KubernetesTarget,
} from "./contracts.ts";
import { publicPodStatus, readPodStatus } from "./status.ts";

const POD_RESPONSE_MAX_BYTES = 1024 * 1024;
const LOG_MAX_BYTES = 1024 * 1024;
const LOG_MAX_LINES = 500;
const REQUEST_TIMEOUT_MS = 12_000;
const APPROVAL_TIMEOUT_MS = 60_000;

type Connection = {
  address: string;
  ca: string[] | undefined;
  token: string;
  signal: AbortSignal;
};

async function podStatus(connection: Connection, target: KubernetesTarget) {
  const result = await kubernetesGet(
    connection.address,
    connection.token,
    connection.ca,
    connection.signal,
    "application/json",
    POD_RESPONSE_MAX_BYTES,
  );
  if (result.clipped) throw new KubernetesError("response");
  return readPodStatus(result.body, target);
}

async function podLogs(
  connection: Connection,
  target: KubernetesTarget,
  log: KubernetesLogSelection,
) {
  const before = await podStatus(connection, target);
  if (before.uid !== log.uid) throw new KubernetesError("changed");
  const container = before.containers.find(
    (item) => item.name === log.container,
  );
  if (!container) throw new KubernetesError("container");
  const query = new URLSearchParams({
    container: log.container,
    previous: String(log.kind === "previous"),
    tailLines: String(LOG_MAX_LINES),
    limitBytes: String(LOG_MAX_BYTES),
  });
  const body = await kubernetesGet(
    `${connection.address}/log?${query}`,
    connection.token,
    connection.ca,
    connection.signal,
    "text/plain",
    LOG_MAX_BYTES,
  );
  const after = await podStatus(connection, target);
  // The Pod log subresource has no UID precondition. An extra GET detects
  // a name reused by a different Pod while the log request was in flight.
  if (after.uid !== log.uid) throw new KubernetesError("changed");
  const afterContainer = after.containers.find(
    (item) => item.name === log.container,
  );
  if (
    !afterContainer ||
    afterContainer.restartCount !== container.restartCount ||
    afterContainer.instanceId !== container.instanceId ||
    afterContainer.previousInstanceId !== container.previousInstanceId
  )
    throw new KubernetesError("changed");

  const byteLimitReached = body.body.length >= LOG_MAX_BYTES;
  const text = new TextDecoder("utf-8").decode(body.body, {
    stream: byteLimitReached,
  });
  const lines = text.split("\n");
  const trailingNewline = Number(lines.at(-1) === "");
  const lineCount = lines.length - trailingNewline;
  return {
    text:
      lineCount > LOG_MAX_LINES
        ? lines.slice(-LOG_MAX_LINES - trailingNewline).join("\n")
        : text,
    limited: lineCount >= LOG_MAX_LINES || byteLimitReached,
  };
}

export class KubernetesPods {
  private readonly active = new Map<
    string,
    {
      id: string;
      controller: AbortController;
    }
  >();
  private stopping = false;
  private readonly store: Store;
  private readonly approve?: ApproveKubernetes;

  constructor(store: Store, approve?: ApproveKubernetes) {
    this.store = store;
    this.approve = approve;
  }

  cancelSession(session: string) {
    this.active.get(session)?.controller.abort();
  }

  cancelAll() {
    for (const { controller } of this.active.values()) controller.abort();
  }

  shutdown() {
    this.stopping = true;
    this.cancelAll();
  }

  readonly api = {
    kubernetesPodStatus: (
      session: string,
      request: string,
      target: KubernetesTarget,
    ) =>
      this.read(session, request, target, async (connection) =>
        publicPodStatus(await podStatus(connection, target)),
      ),
    kubernetesPodLogs: (
      session: string,
      request: string,
      target: KubernetesTarget,
      log: KubernetesLogSelection,
    ) =>
      this.read(
        session,
        request,
        target,
        (connection) => podLogs(connection, target, log),
        log,
      ),
    kubernetesCancel: (session: string, request: string) => {
      const active = this.active.get(session);
      if (active?.id === request) active.controller.abort();
    },
  };

  private async read<T>(
    sessionId: string,
    request: string,
    target: KubernetesTarget,
    read: (connection: Connection) => Promise<T>,
    log?: KubernetesLogSelection,
  ): Promise<KubernetesResult<T>> {
    if (this.stopping) return { kind: "inactive" };
    if (this.active.has(sessionId)) return { kind: "busy" };
    const controller = new AbortController();
    this.active.set(sessionId, { id: request, controller });
    let deadline: AbortSignal | undefined;
    try {
      const session = this.store.get(sessionId);
      if (session.archived) return { kind: "inactive" };
      const server = serverBase(target.server);
      const ca = caCertificates(target.ca);
      deadline = AbortSignal.timeout(APPROVAL_TIMEOUT_MS);
      const approvalSignal = AbortSignal.any([controller.signal, deadline]);
      const approved = await this.approve?.(
        {
          sessionName: session.name,
          worktree: session.cwd,
          server,
          namespace: target.namespace,
          pod: target.pod,
          auth: target.token ? "bearer" : "anonymous",
          trust: ca ? "custom" : "default",
          ...(log ? { log } : {}),
        },
        approvalSignal,
      );
      approvalSignal.throwIfAborted();
      if (!approved) return { kind: "denied" };
      const current = this.store.get(sessionId);
      if (
        current.archived ||
        current.cwd !== session.cwd ||
        current.name !== session.name
      )
        return { kind: "inactive" };

      deadline = AbortSignal.timeout(REQUEST_TIMEOUT_MS);
      const signal = AbortSignal.any([controller.signal, deadline]);
      const address = `${server}/api/v1/namespaces/${target.namespace}/pods/${target.pod}`;
      const value = await read({ address, ca, token: target.token, signal });
      signal.throwIfAborted();
      return { kind: "success", value };
    } catch (error) {
      if (controller.signal.aborted) return { kind: "cancelled" };
      if (deadline?.aborted) return { kind: "timeout" };
      return {
        kind: error instanceof KubernetesError ? error.code : "connection",
      };
    } finally {
      this.active.delete(sessionId);
    }
  }
}
