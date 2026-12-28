import { createServer as createHttpServer } from "node:http";
import { createServer as createTcpServer } from "node:net";
import { setImmediate } from "node:timers/promises";
import { expect, test } from "vitest";
import { listenLoopback } from "./fixtures/loopbackServer.ts";

const options = {
  host: "127.0.0.1",
  port: 0,
  timeoutMs: 4_000,
  description: "試験用ループバックサーバー",
};

test("使用中の HTTP ポートでは起動時の EADDRINUSE が返り、先に起動したサーバーに接続できる", async () => {
  await using occupied = await listenLoopback(
    createHttpServer((_, response) => response.end("最初に起動したサーバー")),
    options,
  );
  const competing = createHttpServer();

  await expect(
    listenLoopback(competing, { ...options, port: occupied.port }),
  ).rejects.toMatchObject({ code: "EADDRINUSE" });
  expect(competing.listening).toBe(false);

  const response = await fetch(`http://${options.host}:${occupied.port}`, {
    signal: AbortSignal.timeout(options.timeoutMs),
  });
  expect(await response.text()).toBe("最初に起動したサーバー");
});

test("使用中の TCP ポートへの起動を同時に取り消しても未処理のエラーを出さない", async () => {
  await using occupied = await listenLoopback(createTcpServer(), options);
  const competing = createTcpServer();
  const cancellation = new AbortController();

  const starting = listenLoopback(competing, {
    ...options,
    port: occupied.port,
    signal: cancellation.signal,
  });
  process.nextTick(() => cancellation.abort());

  await expect(starting).rejects.toMatchObject({
    code: expect.stringMatching(/^(ABORT_ERR|EADDRINUSE)$/),
  });
  await setImmediate();
  expect(cancellation.signal.aborted).toBe(true);
  expect(competing.listening).toBe(false);
  expect(competing.listenerCount("error")).toBe(0);
});
