import { once } from "node:events";
import {
  createServer,
  type IncomingMessage,
  type Server,
  type ServerResponse,
} from "node:http";
import type { Store } from "../../store.ts";
import type { HttpRequest } from "./request.ts";
import { loopbackEndpoint, sendHttp, type HttpResult } from "./transport.ts";
import {
  rejectedMockHeader,
  validateMockResponse,
  validateMockRoute,
  type HttpMock,
  type HttpMockResponse,
  type HttpMockRoute,
  type HttpMockStatus,
} from "./mockDefinition.ts";

const LOOPBACK = "127.0.0.1";
const IDLE_CONNECTION_TIMEOUT_MS = 10_000;
const MAX_CONNECTIONS_PER_MOCK = 32;

function sendMockJson(response: ServerResponse, status: number, body: string) {
  response
    .writeHead(status, {
      "Content-Type": "application/json; charset=utf-8",
      "Content-Length": Buffer.byteLength(body),
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
      Connection: "close",
    })
    .end(body);
}

type MockAddress = { hostname: string; port: number; origin: string };

type RunningHttpMock = {
  id: string;
  server: Server;
  route: HttpMockRoute;
  starting: Promise<MockAddress>;
  address?: MockAddress;
  stopSending: AbortController;
  pendingSends: Set<Promise<HttpResult>>;
  closing?: Promise<void>;
};

function mockAddress(server: Server): MockAddress | undefined {
  const address = server.address();
  if (address && typeof address !== "string")
    return {
      hostname: address.address,
      port: address.port,
      origin: `http://${LOOPBACK}:${address.port}`,
    };
}

async function listen(server: Server) {
  const listening = once(server, "listening");
  server.listen(0, LOOPBACK);
  await listening;
  const address = mockAddress(server);
  if (!address) throw Error("モックを起動できませんでした。");
  return address;
}

export class HttpMocks {
  private readonly mocks = new Map<string, RunningHttpMock>();
  private closing = false;
  private readonly store: Store;

  constructor(store: Store) {
    this.store = store;
  }

  shutdown() {
    this.closing = true;
    return this.stopAll();
  }

  async stopAll() {
    await Promise.all([...this.mocks.keys()].map((id) => this.stopSession(id)));
  }

  async stopSession(session: string) {
    const mock = this.mocks.get(session);
    if (!mock) return;
    mock.closing ??= mock.starting
      .then(
        async () => {
          // Releasing the port before cancellation could deliver a pending request to its next owner.
          mock.stopSending.abort();
          await Promise.all(mock.pendingSends);
          await new Promise<void>((resolve) => {
            mock.server.close(() => resolve());
            mock.server.closeAllConnections();
          });
        },
        () => {},
      )
      .finally(() => this.mocks.delete(session));
    await mock.closing;
  }

  previewDestination(session: string) {
    const mock = this.mocks.get(session);
    if (!mock) return;
    // A direct URL preview taken during shutdown must stay bound to this mock.
    const address = mock.address ?? mockAddress(mock.server);
    if (address)
      return {
        id: mock.id,
        ...address,
        available: !mock.closing && mock.server.listening,
      };
  }

  hasListeningEndpoint(url: URL) {
    const endpoint = loopbackEndpoint(url);
    for (const mock of this.mocks.values()) {
      const address = mockAddress(mock.server);
      if (
        address?.hostname === endpoint.hostname &&
        address.port === endpoint.port
      )
        return true;
    }
    return false;
  }

  async send(
    session: string,
    mockId: string,
    request: HttpRequest,
    signal: AbortSignal,
  ): Promise<HttpResult> {
    const mock = this.mocks.get(session);
    const address = mock && mockAddress(mock.server);
    const endpoint = loopbackEndpoint(new URL(request.url));
    if (
      !mock ||
      mock.id !== mockId ||
      mock.closing ||
      address?.hostname !== endpoint.hostname ||
      address.port !== endpoint.port
    )
      return { kind: "mockChanged" };

    const sending = sendHttp(
      request,
      AbortSignal.any([signal, mock.stopSending.signal]),
    );
    mock.pendingSends.add(sending);
    try {
      return await sending;
    } finally {
      mock.pendingSends.delete(sending);
    }
  }

  private current(session: string, id: string) {
    const mock = this.mocks.get(session);
    if (!mock || mock.id !== id || mock.closing || !mock.server.listening)
      throw Error("実行中のモックが見つかりません。");
    return mock;
  }

  readonly api = {
    httpMockStart: async (
      session: string,
      route: HttpMockRoute,
    ): Promise<HttpMock> => {
      if (this.closing) throw Error("Grove を終了しています。");
      if (this.store.get(session).archived)
        throw Error("アーカイブ済みのセッションでは起動できません。");
      if (this.mocks.has(session))
        throw Error("このセッションでモックを実行中です。");
      validateMockRoute(route);
      function serve(request: IncomingMessage, response: ServerResponse) {
        const host = `${LOOPBACK}:${request.socket.localPort}`;
        if (
          request.headers.host !== host ||
          rejectedMockHeader(
            `http://${host}`,
            request.headers.origin,
            request.headers["sec-fetch-site"],
          )
        ) {
          sendMockJson(response, 403, '{"error":"Request rejected"}');
          return;
        }
        const { route } = mock;
        const path = request.url?.split("?", 1)[0];
        if (request.method !== route.method || path !== route.path) {
          sendMockJson(response, 404, '{"error":"No matching route"}');
          return;
        }
        sendMockJson(response, route.status, route.body);
      }
      const server = createServer(serve);
      server.setTimeout(IDLE_CONNECTION_TIMEOUT_MS);
      server.maxConnections = MAX_CONNECTIONS_PER_MOCK;
      server.on("error", () => {
        if (server.listening) void this.stopSession(session);
      });
      server.on("checkContinue", serve);
      server.on("connect", (_, socket) => socket.destroy());
      server.on("upgrade", (_, socket) => socket.destroy());
      const mock: RunningHttpMock = {
        id: crypto.randomUUID(),
        server,
        starting: listen(server).then((address) => {
          mock.address = address;
          return address;
        }),
        route: { ...route },
        stopSending: new AbortController(),
        pendingSends: new Set(),
      };
      this.mocks.set(session, mock);
      try {
        const { origin } = await mock.starting;
        if (mock.closing) throw Error("モックの起動を取り消しました。");
        return { id: mock.id, origin, route: { ...mock.route } };
      } catch (error) {
        if (!mock.closing) this.mocks.delete(session);
        throw error;
      }
    },
    httpMockStatus: async (session: string): Promise<HttpMockStatus> => {
      if (this.store.get(session).archived) return { kind: "archived" };
      const mock = this.mocks.get(session);
      if (!mock) return { kind: "stopped" };
      const address = await mock.starting.catch(() => undefined);
      if (mock.closing) await mock.closing;
      if (this.store.get(session).archived) return { kind: "archived" };
      if (!address || mock.closing) return { kind: "stopped" };
      return {
        kind: "running",
        mock: { id: mock.id, origin: address.origin, route: { ...mock.route } },
      };
    },
    httpMockUpdate: async (
      session: string,
      id: string,
      response: HttpMockResponse,
    ) => {
      const mock = this.current(session, id);
      validateMockResponse(response);
      mock.route = {
        ...mock.route,
        status: response.status,
        body: response.body,
      };
    },
    httpMockStop: async (session: string, id: string) => {
      this.current(session, id);
      await this.stopSession(session);
    },
  };
}
