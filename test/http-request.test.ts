import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer, type RequestListener } from "node:http";
import { expect, test } from "vitest";
import { Service } from "../src/service.ts";
import { deferred } from "./deferred.ts";

async function localServer(handler: RequestListener) {
  const server = createServer(handler);
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string")
    throw Error("テスト用サーバーを起動できません。");
  return {
    url: `http://127.0.0.1:${address.port}`,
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
    [Symbol.asyncDispose]: async () => {
      await service.shutdown();
      service.store.db.close();
    },
  };
}

test("上限を超える応答は先頭256 KiBとステータスを残して接続を閉じる", async () => {
  const received: string[] = [];
  const closed = deferred<void>();
  let serverEnded = false;
  await using server = await localServer((request, response) => {
    received.push(request.url ?? "");
    response.writeHead(200, { "Content-Type": "text/plain" });
    response.write("a".repeat(256 * 1024));
    response.write("切り捨てる本文");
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
  expect(result.body).toBe("a".repeat(256 * 1024));
  await closed.promise;
  expect(serverEnded).toBe(false);
  expect(received).toEqual(["/large"]);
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
  const received: { body: string; type: string | undefined }[] = [];
  await using server = await localServer(async (request, response) => {
    request.setEncoding("utf8");
    let body = "";
    for await (const chunk of request) body += chunk;
    received.push({ body, type: request.headers["content-type"] });
    response.writeHead(204).end();
  });
  await using http = localHttp();
  const id = crypto.randomUUID();
  const { api } = http;
  const source = `POST ${server.url}/orders\nContent-Type: application/xml\n\n<order/>`;
  expect(api.httpPreview("注文", "api.http", id, source, 4)).toMatchObject({
    kind: "preview",
    request: { body: "<order/>" },
  });
  expect(await api.httpSend("注文", "api.http", id)).toMatchObject({
    kind: "response",
    status: 204,
  });
  expect(received).toEqual([{ body: "<order/>", type: "application/xml" }]);
});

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
