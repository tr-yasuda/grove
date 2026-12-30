import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { setTimeout as pause } from "node:timers/promises";
import { languageServerEnvironment } from "./environment.ts";
import { z } from "zod";
import {
  encodeLspFrame,
  LspFrames,
  LspFrameTooLarge,
  MAX_LSP_FRAME_BYTES,
} from "./frames.ts";
import type { LanguageServerConfig } from "./contracts.ts";

const REQUEST_TIMEOUT_MS = 12_000;
const EXIT_TIMEOUT_MS = 500;
const PENDING_REQUEST_LIMIT = 8;
const LSP_WRITE_QUEUE_BYTES = MAX_LSP_FRAME_BYTES + 64 * 1024;
const serverMessage = z.object({
  jsonrpc: z.literal("2.0"),
  id: z.union([z.int(), z.string().max(256), z.null()]).optional(),
  method: z.string().min(1).max(256).optional(),
  params: z.unknown().optional(),
  result: z.unknown().optional(),
  error: z.object({ code: z.int(), message: z.string() }).optional(),
});

export class RpcFailure extends Error {
  readonly reason: "protocol" | "ended" | "timeout" | "request";

  readonly code?: number;

  constructor(reason: RpcFailure["reason"], code?: number) {
    super(reason);
    this.reason = reason;
    this.code = code;
  }
}

type FinishRequest = (error: RpcFailure | undefined, result?: unknown) => void;

export class StdioLanguageServer {
  private readonly process: ChildProcessWithoutNullStreams;
  private readonly pending = new Map<number, FinishRequest>();
  private readonly group = process.platform !== "win32";
  private readonly closed: Promise<void>;
  private nextRequest = 0;
  private error?: RpcFailure;
  private stopping?: Promise<void>;
  private signalled = false;

  constructor(
    cwd: string,
    config: LanguageServerConfig,
    notification: (method: string, params: unknown) => void,
    ended: (reason: "protocol" | "ended", frameTooLarge?: boolean) => void,
    clientRequest?: (
      method: string,
      params: unknown,
    ) => { result: unknown } | undefined,
  ) {
    const { env, dispose } = languageServerEnvironment(cwd, config.language);
    let child: ChildProcessWithoutNullStreams;
    try {
      child = spawn(config.executable, config.args, {
        cwd,
        env,
        detached: this.group,
        windowsHide: true,
        stdio: ["pipe", "pipe", "pipe"],
      });
    } catch (error) {
      dispose();
      throw error;
    }
    this.process = child;
    this.closed = new Promise((resolve) =>
      child.once("close", () => {
        try {
          dispose();
        } catch {
          // Temporary telemetry cleanup must not prevent the process from closing.
        }
        resolve();
      }),
    );
    const fail = (reason: "protocol" | "ended", frameTooLarge?: boolean) => {
      if (this.error) return;
      this.error = new RpcFailure(reason);
      this.kill();
      for (const finish of this.pending.values()) finish(this.error);
      if (frameTooLarge) ended(reason, true);
      else ended(reason);
    };
    const frames = new LspFrames();
    child.stdout.on("data", (chunk: Buffer) => {
      if (this.error) return;
      try {
        frames.push(chunk, (value) => {
          const message = serverMessage.parse(value);
          if (message.method !== undefined) {
            if (message.id === undefined) {
              notification(message.method, message.params);
            } else {
              this.send({
                id: message.id,
                ...(message.method === "workspace/applyEdit"
                  ? {
                      result: {
                        applied: false,
                        failureReason: "Client workspace edits are disabled",
                      },
                    }
                  : (clientRequest?.(message.method, message.params) ?? {
                      error: {
                        code: -32601,
                        message: "Method not supported by Grove",
                      },
                    })),
              });
            }
          } else {
            const hasResult = Object.hasOwn(message, "result");
            const hasError = Object.hasOwn(message, "error");
            if (message.id === undefined || hasResult === hasError)
              throw new RpcFailure("protocol");
            if (typeof message.id !== "number") return;
            this.pending.get(message.id)?.(
              message.error
                ? new RpcFailure("request", message.error.code)
                : undefined,
              message.result,
            );
          }
        });
      } catch (error) {
        fail("protocol", error instanceof LspFrameTooLarge);
      }
    });
    child.stderr.resume();
    child.once("error", () => fail("ended"));
    child.once("exit", () => fail("ended"));
    child.stdin.on("error", () => fail("ended"));
    child.stdout.on("error", () => fail("ended"));
    child.stderr.on("error", () => fail("ended"));
  }

  notify(method: string, params?: object) {
    this.send({ method, params });
  }

  private send(message: object) {
    if (this.error) throw this.error;
    const frame = encodeLspFrame(message);
    if (
      this.process.stdin.writableLength + frame.length >
      LSP_WRITE_QUEUE_BYTES
    )
      throw new RpcFailure("protocol");
    this.process.stdin.write(frame);
  }

  request(
    method: string,
    params?: object,
    signal?: AbortSignal,
    timeout = REQUEST_TIMEOUT_MS,
  ) {
    if (signal?.aborted) return Promise.reject(new RpcFailure("request"));
    if (this.error) return Promise.reject(this.error);
    if (this.pending.size >= PENDING_REQUEST_LIMIT)
      return Promise.reject(new RpcFailure("request"));
    const id = ++this.nextRequest;
    return new Promise<unknown>((resolve, reject) => {
      const finish: FinishRequest = (error, value) => {
        clearTimeout(timer);
        signal?.removeEventListener("abort", onAbort);
        this.pending.delete(id);
        if (error) reject(error);
        else resolve(value);
      };
      const cancel = (reason: "request" | "timeout") => {
        finish(new RpcFailure(reason));
        try {
          this.notify("$/cancelRequest", { id });
        } catch {
          // An exited or blocked peer can no longer receive cancellation.
        }
      };
      const onAbort = () => cancel("request");
      const timer = setTimeout(() => cancel("timeout"), timeout);
      this.pending.set(id, finish);
      signal?.addEventListener("abort", onAbort, { once: true });
      try {
        this.send({ id, method, params });
      } catch (error) {
        finish(
          error instanceof RpcFailure ? error : new RpcFailure("protocol"),
        );
      }
    });
  }

  stop(graceful: boolean) {
    this.stopping ??= (async () => {
      if (graceful && !this.error) {
        try {
          await this.request("shutdown", undefined, undefined, EXIT_TIMEOUT_MS);
          this.notify("exit");
          this.process.stdin.end();
          await Promise.race([this.closed, pause(EXIT_TIMEOUT_MS)]);
        } catch {
          // A server that does not complete shutdown must still be stopped.
        }
      }
      this.kill();
      await Promise.race([this.closed, pause(EXIT_TIMEOUT_MS)]);
    })();
    return this.stopping;
  }

  private kill() {
    const child = this.process;
    if (!child.pid || child.pid <= 1 || this.signalled) return;
    this.signalled = true;
    try {
      if (this.group) process.kill(-child.pid, "SIGKILL");
      else child.kill("SIGKILL");
    } catch {
      // The process group may have already exited.
    }
    child.stdin.destroy();
    child.stdout.destroy();
    child.stderr.destroy();
  }
}
