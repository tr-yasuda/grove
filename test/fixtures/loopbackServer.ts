import { once } from "node:events";
import { Server as HttpServer } from "node:http";
import type { Server } from "node:net";
import { waitWithin } from "./waitWithin.ts";

export async function listenLoopback(
  server: Server,
  options: {
    host: string;
    port: number;
    timeoutMs: number;
    description: string;
    signal?: AbortSignal;
  },
) {
  const { host, port, timeoutMs, description, signal } = options;
  const detachListen = new AbortController();

  async function close() {
    const closed = new Promise<void>((resolve, reject) => {
      server.close((error) => {
        if (
          !error ||
          ("code" in error && error.code === "ERR_SERVER_NOT_RUNNING")
        ) {
          resolve();
        } else {
          reject(error);
        }
      });
    });
    if (server instanceof HttpServer) server.closeAllConnections();
    await waitWithin(
      closed,
      timeoutMs,
      `${description}を閉じられませんでした。`,
    );
  }

  try {
    server.listen({ host, port, signal });
    // Node.js は取消後も待ち受けエラーを通知するため、close の完了まで受け取る。
    await waitWithin(
      once(server, "listening", { signal: detachListen.signal }),
      timeoutMs,
      `${description}の待ち受けを開始できませんでした。`,
      signal,
    );
    const address = server.address();
    if (!address || typeof address === "string")
      throw new Error(`${description}の待ち受けポートを取得できませんでした。`);
    return { port: address.port, [Symbol.asyncDispose]: close };
  } catch (error) {
    try {
      await close();
    } catch (closeError) {
      throw new AggregateError(
        [error, closeError],
        `${description}の起動と後片付けに失敗しました。`,
      );
    }
    throw error;
  } finally {
    detachListen.abort();
  }
}
