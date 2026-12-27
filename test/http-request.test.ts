import { errorWithMessage } from "./errorWithMessage.ts";
import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer, type RequestListener } from "node:http";
import { networkInterfaces } from "node:os";
import { gzipSync } from "node:zlib";
import { expect, test, vi } from "vitest";
import { Service } from "../src/service.ts";
import { deferred } from "./deferred.ts";

async function localServer(handler: RequestListener, host = "127.0.0.1") {
  const server = createServer(handler);
  server.listen(0, host);
  await once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string")
    throw Error("テスト用サーバーを起動できません。");
  return {
    url: `http://${host === "::1" ? "[::1]" : host}:${address.port}`,
    [Symbol.asyncDispose]() {
      server.closeAllConnections();
      return server[Symbol.asyncDispose]();
    },
  };
}

function localHttp() {
  const service = new Service(":memory:", () => {});
  const sessions = ["注文", "カタログ"];
  for (const id of sessions)
    service.store.add({
      id,
      name: id,
      repo: "/repo",
      cwd: `/tree/${id}`,
      base: "base",
      archived: 0,
      state: "ready",
    });
  return {
    api: service.api,
    reset: () => service.resetHttpRequests(),
    [Symbol.asyncDispose]: async () => {
      await service.shutdown();
      service.store.db.close();
    },
  };
}

test("上限を超える応答は先頭256 KiBの完全な文字とステータスを残して接続を閉じる", async () => {
  const received: string[] = [];
  const displayed = "a".repeat(256 * 1024 - 1);
  const closed = deferred<void>();
  let serverEnded = false;
  await using server = await localServer((request, response) => {
    received.push(request.url ?? "");
    response.writeHead(200, { "Content-Type": "text/plain" });
    response.write(displayed);
    response.write("🌱切り捨てる本文");
    const fallback = setTimeout(() => {
      serverEnded = true;
      response.end();
    }, 1_000);
    response.once("close", () => {
      clearTimeout(fallback);
      closed.resolve();
    });
  });
  await using http = localHttp();
  const id = crypto.randomUUID();
  const { api } = http;
  expect(
    api.httpPreview("注文", "api.http", id, `GET ${server.url}/large`, 1).kind,
  ).toBe("preview");
  const result = await api.httpSend("注文", "api.http", id);
  expect(result).toMatchObject({
    kind: "response",
    status: 200,
    truncated: true,
  });
  assert(result.kind === "response");
  expect(result.body).toBe(displayed);
  await closed.promise;
  expect(serverEnded).toBe(false);
  expect(received).toEqual(["/large"]);
});

test("確認の上書き、期限切れ、アーカイブ済みファイルでは HTTP 接続を開始しない", async () => {
  const received: string[] = [];
  await using server = await localServer((request, response) => {
    received.push(request.url ?? "");
    response.end();
  });
  await using http = localHttp();
  const { api } = http;
  const session = "注文";
  const path = "orders.HTTP";
  const first = crypto.randomUUID();
  const second = crypto.randomUUID();
  const source = `GET ${server.url}/order`;

  expect(api.httpPreview(session, path, first, source, 1).kind).toBe("preview");
  expect(api.httpPreview(session, path, second, "GET /order", 1)).toEqual({
    kind: "invalid",
    problem: "destination",
  });
  expect(await api.httpSend(session, path, first)).toEqual({ kind: "expired" });

  const clock = vi.spyOn(performance, "now").mockReturnValue(1000);
  try {
    api.httpPreview(session, path, second, source, 1);
    clock.mockReturnValue(61_000);
    expect(await api.httpSend(session, path, second)).toEqual({
      kind: "expired",
    });
  } finally {
    clock.mockRestore();
  }

  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  try {
    api.httpPreview(session, path, second, source, 1);
    vi.advanceTimersByTime(60_000);
    expect(await api.httpSend(session, path, second)).toEqual({
      kind: "expired",
    });
  } finally {
    vi.useRealTimers();
  }

  api.httpPreview(session, path, second, source, 1);
  api.archive(session, true);
  await expect(api.httpSend(session, path, second)).rejects.toThrow(
    errorWithMessage(".http"),
  );
  api.archive(session, false);
  http.reset();
  expect(await api.httpSend(session, path, second)).toEqual({
    kind: "expired",
  });
  expect(() =>
    api.httpPreview(session, "orders.txt", first, source, 1),
  ).toThrow(errorWithMessage(".http"));
  expect(received).toEqual([]);
  const valid = crypto.randomUUID();
  api.httpPreview(session, path, valid, `GET ${server.url}/ready`, 1);
  expect(await api.httpSend(session, path, valid)).toMatchObject({
    kind: "response",
    status: 200,
  });
  expect(received).toEqual(["/ready"]);
});

test("送信中は別の確認で接続せず、一致した中断操作の後は新しい確認で送信できる", async () => {
  const received: string[] = [];
  const firstConnection = deferred<void>();
  const closed = deferred<void>();
  await using server = await localServer((request, response) => {
    received.push(request.url ?? "");
    if (request.url === "/slow") {
      response.once("close", () => closed.resolve());
      firstConnection.resolve();
    } else response.end("注文を受け付けました");
  });
  await using http = localHttp();
  const { api } = http;
  const path = "orders.http";
  const first = crypto.randomUUID();
  const second = crypto.randomUUID();

  api.httpPreview("注文", path, first, `GET ${server.url}/slow`, 1);
  const sending = api.httpSend("注文", path, first);
  await firstConnection.promise;
  api.httpCancel("注文", "catalog.http", first);
  api.httpPreview("カタログ", path, second, `GET ${server.url}/catalog`, 1);
  expect(await api.httpSend("カタログ", path, second)).toEqual({
    kind: "busy",
  });
  expect(received).toEqual(["/slow"]);
  api.httpCancel("注文", path, first);
  expect(await sending).toEqual({ kind: "cancelled" });
  await closed.promise;
  expect(await api.httpSend("カタログ", path, second)).toEqual({
    kind: "expired",
  });

  const confirmed = crypto.randomUUID();
  api.httpPreview("注文", path, confirmed, `GET ${server.url}/order`, 1);
  expect(await api.httpSend("注文", path, confirmed)).toMatchObject({
    kind: "response",
    body: "注文を受け付けました",
  });
  expect(received).toEqual(["/slow", "/order"]);
  expect(api.detail("注文").events).toEqual([]);
  expect(api.detail("カタログ").events).toEqual([]);
});

test("送信前にプレビューを取り消したら確認を使い直せない", async () => {
  const received: string[] = [];
  await using server = await localServer((request, response) => {
    received.push(request.url ?? "");
    response.end();
  });
  await using http = localHttp();
  const { api } = http;
  const confirmation = crypto.randomUUID();
  api.httpPreview("注文", "api.http", confirmation, `GET ${server.url}`, 1);
  api.httpCancel("注文", "api.http", confirmation);
  expect(await api.httpSend("注文", "api.http", confirmation)).toEqual({
    kind: "expired",
  });
  expect(received).toEqual([]);
});

test.each([
  ["制御文字入り", "identity", Buffer.from([0, 45])],
  ["不正な UTF-8", "identity", Buffer.from([0xc3, 0x28])],
  ["エンコード済み", "gzip", gzipSync("Encoded payload")],
])(
  "%sの応答はステータスとヘッダーを受け取り、本文を表示しない",
  async (_, encoding, body) => {
    await using server = await localServer((request, response) => {
      response.writeHead(201, { "Content-Encoding": encoding });
      response.end(body);
    });
    await using http = localHttp();
    const { api } = http;
    const confirmation = crypto.randomUUID();
    api.httpPreview("注文", "api.http", confirmation, `GET ${server.url}`, 1);
    expect(await api.httpSend("注文", "api.http", confirmation)).toMatchObject({
      kind: "response",
      status: 201,
      headers: expect.arrayContaining([["Content-Encoding", encoding]]),
      body: null,
      truncated: false,
    });
  },
);

test("HTTP のプロトコル切り替え応答を受けたら接続を閉じて失敗を表示する", async () => {
  const closed = deferred<void>();
  await using server = await localServer((request, response) => {
    request.socket.once("close", () => closed.resolve());
    response.writeHead(101, { Connection: "Upgrade", Upgrade: "fixture" });
    response.end();
  });
  await using http = localHttp();
  const { api } = http;
  const confirmation = crypto.randomUUID();
  api.httpPreview("注文", "api.http", confirmation, `GET ${server.url}`, 1);
  expect(await api.httpSend("注文", "api.http", confirmation)).toEqual({
    kind: "failed",
  });
  await closed.promise;
});

test("確認したセッション・ファイル・空のクエリが一致した1件だけを送信する", async () => {
  const received: string[] = [];
  await using server = await localServer((request, response) => {
    received.push(request.url ?? "");
    response.end();
  });
  await using http = localHttp();
  const id = crypto.randomUUID();
  const { api } = http;
  const url = `${server.url}/orders?`;
  expect(
    api.httpPreview("注文", "api.http", id, `GET ${url}`, 1),
  ).toMatchObject({
    kind: "preview",
    request: { url },
  });
  expect(await api.httpSend("カタログ", "api.http", id)).toEqual({
    kind: "expired",
  });
  expect(await api.httpSend("注文", "other.http", id)).toEqual({
    kind: "expired",
  });
  api.httpCancel("カタログ", "api.http", id);
  expect(received).toEqual([]);
  expect(await api.httpSend("注文", "api.http", id)).toMatchObject({
    kind: "response",
  });
  expect(await api.httpSend("注文", "api.http", id)).toEqual({
    kind: "expired",
  });
  expect(received).toEqual(["/orders?"]);
});

test("別のループバックサーバーへのリダイレクトは元の応答を表示する", async () => {
  const redirects: string[] = [];
  await using destination = await localServer((request, response) => {
    redirects.push(request.url ?? "");
    response.end("Unexpected second request");
  });
  const location = `${destination.url}/after`;
  await using server = await localServer((_, response) => {
    response.writeHead(302, { Location: location });
    response.end("Move response");
  });
  await using http = localHttp();
  const id = crypto.randomUUID();
  const { api } = http;
  api.httpPreview("注文", "api.http", id, `GET ${server.url}/before`, 1);
  expect(await api.httpSend("注文", "api.http", id)).toMatchObject({
    kind: "response",
    status: 302,
    headers: expect.arrayContaining([["Location", location]]),
    body: "Move response",
  });
  expect(redirects).toEqual([]);
});

test("サーバーが処理後に応答を閉じた場合は失敗を返し、同じ確認で再送しない", async () => {
  const received: string[] = [];
  await using server = await localServer((request, response) => {
    received.push(request.url ?? "");
    response.destroy();
  });
  await using http = localHttp();
  const id = crypto.randomUUID();
  const { api } = http;
  api.httpPreview("注文", "api.http", id, `POST ${server.url}/created`, 1);
  expect(await api.httpSend("注文", "api.http", id)).toEqual({
    kind: "failed",
  });
  expect(await api.httpSend("注文", "api.http", id)).toEqual({
    kind: "expired",
  });
  expect(received).toEqual(["/created"]);
});

test("XML リテラルの本文はファイル取り込みにせず、そのまま送信する", async () => {
  const received: {
    body: string;
    type: string | undefined;
    length: string | undefined;
  }[] = [];
  await using server = await localServer(async (request, response) => {
    request.setEncoding("utf8");
    let body = "";
    for await (const chunk of request) body += chunk;
    received.push({
      body,
      type: request.headers["content-type"],
      length: request.headers["content-length"],
    });
    response.writeHead(204).end();
  });
  await using http = localHttp();
  const id = crypto.randomUUID();
  const { api } = http;
  const source = `POST ${server.url}/orders\nContent-Type: application/xml\n\n<order>鉛筆🌱</order>`;
  expect(api.httpPreview("注文", "api.http", id, source, 4)).toMatchObject({
    kind: "preview",
    request: { body: "<order>鉛筆🌱</order>" },
  });
  expect(await api.httpSend("注文", "api.http", id)).toMatchObject({
    kind: "response",
    status: 204,
  });
  expect(received).toEqual([
    { body: "<order>鉛筆🌱</order>", type: "application/xml", length: "25" },
  ]);
});

test(
  "IPv6 ループバックのプレビューから指定した開発サーバーに一度だけ接続する",
  {
    skip: !Object.values(networkInterfaces())
      .flat()
      .some((address) => address?.internal && address.address === "::1"),
  },
  async () => {
    const received: string[] = [];
    await using server = await localServer((request, response) => {
      received.push(request.url ?? "");
      response.end("IPv6 の応答");
    }, "::1");
    await using http = localHttp();
    const { api } = http;
    const confirmation = crypto.randomUUID();
    const url = `${server.url}/orders`;
    expect(
      api.httpPreview("注文", "api.http", confirmation, `GET ${url}`, 1),
    ).toMatchObject({ kind: "preview", request: { url } });
    expect(await api.httpSend("注文", "api.http", confirmation)).toMatchObject({
      kind: "response",
      status: 200,
      body: "IPv6 の応答",
    });
    expect(await api.httpSend("注文", "api.http", confirmation)).toEqual({
      kind: "expired",
    });
    expect(received).toEqual(["/orders"]);
  },
);

test("応答が届かない接続を期限で閉じ、同じ確認で再送しない", async () => {
  const received: string[] = [];
  const closed = deferred<void>();
  await using server = await localServer((request, response) => {
    received.push(request.url ?? "");
    response.once("close", () => closed.resolve());
  });
  await using http = localHttp();
  const id = crypto.randomUUID();
  const { api } = http;
  api.httpPreview("注文", "api.http", id, `GET ${server.url}/stuck`, 1);
  expect(await api.httpSend("注文", "api.http", id)).toEqual({
    kind: "timedOut",
  });
  await closed.promise;
  expect(await api.httpSend("注文", "api.http", id)).toEqual({
    kind: "expired",
  });
  expect(received).toEqual(["/stuck"]);
}, 14_000);
