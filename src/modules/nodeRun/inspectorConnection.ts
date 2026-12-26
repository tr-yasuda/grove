import { Worker } from "node:worker_threads";
import { z } from "zod";

const COMMAND_TIMEOUT_MS = 5_000;
// A valid 8 MiB editor buffer can grow up to sixfold when quoted as JSON.
const MAX_MESSAGE_UNITS = 50 * 1024 * 1024;

const messageSchema = z.object({
  id: z.int().positive().optional(),
  method: z.string().optional(),
  params: z.unknown().optional(),
  result: z.unknown().optional(),
  error: z.unknown().optional(),
});

const socketEvent = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("open") }),
  z.object({ kind: z.literal("closed") }),
  z.object({ kind: z.literal("message"), data: z.string() }),
]);

type Reply = {
  finish: (result: unknown, failed?: boolean) => void;
};

export class InspectorConnection {
  private readonly socketWorker: Worker;
  private ready = false;
  private readonly replies = new Map<number, Reply>();
  private commandId = 0;
  private closed = false;
  readonly opened: Promise<void>;

  constructor(
    endpoint: string,
    receive: (method: string, params: unknown) => void,
    onDisconnect: () => void,
  ) {
    const entry = import.meta.url.endsWith(".ts")
      ? new URL("./inspectorSocket.ts", import.meta.url)
      : new URL("./inspectorSocket.js", import.meta.url);
    // Node's WebSocket uses the global dispatcher. Start a worker without
    // proxy settings or preloads so the connection stays on loopback.
    const socketWorker = new Worker(entry, {
      workerData: endpoint,
      env: {},
      execArgv: [],
    });
    this.socketWorker = socketWorker;
    this.opened = new Promise((resolve, reject) => {
      const disconnected = () => {
        const unexpected = !this.closed;
        this.close();
        reject(Error("Inspector に接続できません。"));
        if (unexpected) onDisconnect();
      };
      socketWorker.on("message", (message: unknown) => {
        const event = socketEvent.safeParse(message);
        if (!event.success || event.data.kind === "closed") {
          disconnected();
          return;
        }
        if (event.data.kind === "open") {
          this.ready = true;
          resolve();
          return;
        }
        const { data } = event.data;
        if (this.closed) return;
        if (data.length > MAX_MESSAGE_UNITS) {
          onDisconnect();
          return;
        }
        let decoded: unknown;
        try {
          decoded = JSON.parse(data);
        } catch {
          onDisconnect();
          return;
        }
        const parsed = messageSchema.safeParse(decoded);
        if (!parsed.success) {
          onDisconnect();
          return;
        }
        const { id, method, params, result, error } = parsed.data;
        if (id !== undefined)
          this.replies.get(id)?.finish(result, error !== undefined);
        else if (method) receive(method, params);
      });
      socketWorker.once("error", disconnected);
      socketWorker.once("exit", disconnected);
    });
  }

  request(method: string, params?: object): Promise<unknown> {
    if (this.closed || !this.ready)
      return Promise.reject(Error("Inspector は切断されています。"));
    return new Promise((resolve, reject) => {
      const id = ++this.commandId;
      const { socketWorker } = this;
      const finish: Reply["finish"] = (result, failed) => {
        clearTimeout(timeout);
        this.replies.delete(id);
        if (failed) reject(Error("Inspector の要求が失敗しました。"));
        else resolve(result);
      };
      const timeout = setTimeout(
        () => finish(undefined, true),
        COMMAND_TIMEOUT_MS,
      );
      this.replies.set(id, { finish });
      try {
        socketWorker.postMessage(JSON.stringify({ id, method, params }));
      } catch {
        finish(undefined, true);
      }
    });
  }

  close() {
    if (this.closed) return;
    this.closed = true;
    for (const reply of this.replies.values()) reply.finish(undefined, true);
    void this.socketWorker.terminate();
  }
}
